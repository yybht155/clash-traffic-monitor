'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');
const { startDashboard } = require('./dashboard-server');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const DB_PATH = path.join(DATA_DIR, 'traffic.sqlite');
const LOG_PATH = path.join(DATA_DIR, 'monitor.log');
const LOCK_PATH = path.join(DATA_DIR, 'monitor.lock');
const PIPE_PATH = process.env.MIHOMO_SOCKET || (process.platform === 'win32'
  ? '\\\\.\\pipe\\verge-mihomo'
  : '/tmp/verge/verge-mihomo.sock');
const POLL_MS = 50;
const FLUSH_MS = 5000;
const DASHBOARD_PORT = Number(process.env.DASHBOARD_PORT) || 8787;

fs.mkdirSync(DATA_DIR, { recursive: true });

function log(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  fs.appendFileSync(LOG_PATH, line, 'utf8');
}

function acquireLock() {
  if (fs.existsSync(LOCK_PATH)) {
    try {
      const oldPid = Number(fs.readFileSync(LOCK_PATH, 'utf8').trim());
      if (oldPid) {
        process.kill(oldPid, 0);
        throw new Error(`统计程序已在运行，PID=${oldPid}`);
      }
    } catch (error) {
      if (error.code !== 'ESRCH' && !String(error.message).includes('统计程序已在运行')) throw error;
      if (String(error.message).includes('统计程序已在运行')) throw error;
    }
  }
  fs.writeFileSync(LOCK_PATH, String(process.pid), { flag: 'w' });
}

acquireLock();

const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  CREATE TABLE IF NOT EXISTS usage_daily (
    day TEXT NOT NULL,
    route TEXT NOT NULL,
    process TEXT NOT NULL,
    host TEXT NOT NULL,
    upload INTEGER NOT NULL DEFAULT 0,
    download INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, route, process, host)
  );
  CREATE TABLE IF NOT EXISTS totals_daily (
    day TEXT PRIMARY KEY,
    core_upload INTEGER NOT NULL DEFAULT 0,
    core_download INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS usage_intervals (
    bucket TEXT NOT NULL,
    route TEXT NOT NULL,
    upload INTEGER NOT NULL DEFAULT 0,
    download INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (bucket, route)
  );
  CREATE TABLE IF NOT EXISTS totals_intervals (
    bucket TEXT PRIMARY KEY,
    core_upload INTEGER NOT NULL DEFAULT 0,
    core_download INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS active_connections (
    id TEXT PRIMARY KEY,
    upload INTEGER NOT NULL,
    download INTEGER NOT NULL,
    route TEXT NOT NULL,
    process TEXT NOT NULL,
    host TEXT NOT NULL,
    seen_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_usage_daily_process_day ON usage_daily(process, day);
  CREATE INDEX IF NOT EXISTS idx_usage_daily_host_day ON usage_daily(host, day);
  PRAGMA optimize;
`);

const upsertUsage = db.prepare(`
  INSERT INTO usage_daily(day, route, process, host, upload, download)
  VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(day, route, process, host) DO UPDATE SET
    upload = upload + excluded.upload,
    download = download + excluded.download
`);
const upsertTotals = db.prepare(`
  INSERT INTO totals_daily(day, core_upload, core_download)
  VALUES (?, ?, ?)
  ON CONFLICT(day) DO UPDATE SET
    core_upload = core_upload + excluded.core_upload,
    core_download = core_download + excluded.core_download
`);
const upsertUsageInterval = db.prepare(`
  INSERT INTO usage_intervals(bucket, route, upload, download)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(bucket, route) DO UPDATE SET
    upload = upload + excluded.upload,
    download = download + excluded.download
`);
const upsertTotalsInterval = db.prepare(`
  INSERT INTO totals_intervals(bucket, core_upload, core_download)
  VALUES (?, ?, ?)
  ON CONFLICT(bucket) DO UPDATE SET
    core_upload = core_upload + excluded.core_upload,
    core_download = core_download + excluded.core_download
`);
const upsertActive = db.prepare(`
  INSERT INTO active_connections(id, upload, download, route, process, host, seen_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    upload=excluded.upload, download=excluded.download, route=excluded.route,
    process=excluded.process, host=excluded.host, seen_at=excluded.seen_at
`);
const deleteOldActive = db.prepare('DELETE FROM active_connections WHERE seen_at < ?');
const upsertState = db.prepare(`
  INSERT INTO state(key, value) VALUES (?, ?)
  ON CONFLICT(key) DO UPDATE SET value=excluded.value
`);

const active = new Map();
for (const row of db.prepare('SELECT * FROM active_connections').all()) {
  active.set(row.id, row);
}

let pendingUsage = new Map();
let pendingIntervals = new Map();
let pendingCoreIntervals = new Map();
let pendingCoreUpload = 0;
let pendingCoreDownload = 0;
let lastCoreUpload = null;
let lastCoreDownload = null;
let firstPoll = active.size === 0;
let latestSeenIds = new Set();
let latestSeenAt = Date.now();
let polling = false;
let stopping = false;
let lastError = '';
let dashboard = null;

function localDay(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function intervalBucket(date = new Date()) {
  const minutes = Math.floor(date.getMinutes() / 15) * 15;
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
  return `${localDay(date)} ${time}`;
}

function safeText(value, fallback) {
  const text = String(value || '').trim();
  return text || fallback;
}

function processName(metadata = {}) {
  if (metadata.process) return safeText(metadata.process, 'unknown');
  if (metadata.processPath) return path.win32.basename(metadata.processPath);
  return 'unknown';
}

function hostName(metadata = {}) {
  return safeText(metadata.host || metadata.destinationIP || metadata.remoteDestination, 'unknown');
}

function routeName(connection = {}) {
  const chains = Array.isArray(connection.chains) ? connection.chains.map(String) : [];
  if (chains.some((item) => item.toUpperCase() === 'DIRECT')) return 'DIRECT';
  if (chains.some((item) => item.toUpperCase().includes('REJECT'))) return 'REJECT';
  // This installation has one proxy provider (MESL). Policy groups such as
  // "AI" may omit the provider name from chains, but still select a MESL node.
  if (chains.length) return 'MESL';
  return safeText(connection.rule, 'UNKNOWN');
}

function addUsage(day, bucket, route, proc, host, upload, download) {
  if (upload <= 0 && download <= 0) return;
  const key = JSON.stringify([day, route, proc, host]);
  const item = pendingUsage.get(key) || { day, route, process: proc, host, upload: 0, download: 0 };
  item.upload += upload;
  item.download += download;
  pendingUsage.set(key, item);
  const intervalKey = JSON.stringify([bucket, route]);
  const interval = pendingIntervals.get(intervalKey) || { bucket, route, upload: 0, download: 0 };
  interval.upload += upload;
  interval.download += download;
  pendingIntervals.set(intervalKey, interval);
}

function requestConnections() {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath: PIPE_PATH, path: '/connections', method: 'GET', timeout: 3000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
        try { resolve(JSON.parse(body)); } catch { reject(new Error('Clash 返回了无效 JSON')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Clash 管道读取超时')));
    req.on('error', reject);
    req.end();
  });
}

async function poll() {
  if (polling || stopping) return;
  polling = true;
  try {
    const snapshot = await requestConnections();
    const now = Date.now();
    const nowDate = new Date(now);
    const day = localDay(nowDate);
    const bucket = intervalBucket(nowDate);
    const seen = new Set();
    const connections = Array.isArray(snapshot.connections) ? snapshot.connections : [];

    for (const connection of connections) {
      const id = safeText(connection.id, '');
      if (!id) continue;
      seen.add(id);
      const upload = Math.max(0, Number(connection.upload) || 0);
      const download = Math.max(0, Number(connection.download) || 0);
      const route = routeName(connection);
      const proc = processName(connection.metadata);
      const host = hostName(connection.metadata);
      const previous = active.get(id);
      const deltaUpload = firstPoll && !previous ? 0 : Math.max(0, upload - (previous?.upload || 0));
      const deltaDownload = firstPoll && !previous ? 0 : Math.max(0, download - (previous?.download || 0));
      addUsage(day, bucket, route, proc, host, deltaUpload, deltaDownload);
      active.set(id, { id, upload, download, route, process: proc, host, seen_at: now });
    }

    for (const id of active.keys()) {
      if (!seen.has(id)) active.delete(id);
    }

    const coreUpload = Math.max(0, Number(snapshot.uploadTotal) || 0);
    const coreDownload = Math.max(0, Number(snapshot.downloadTotal) || 0);
    const coreDeltaUpload = lastCoreUpload !== null && coreUpload >= lastCoreUpload ? coreUpload - lastCoreUpload : 0;
    const coreDeltaDownload = lastCoreDownload !== null && coreDownload >= lastCoreDownload ? coreDownload - lastCoreDownload : 0;
    pendingCoreUpload += coreDeltaUpload;
    pendingCoreDownload += coreDeltaDownload;
    if (coreDeltaUpload || coreDeltaDownload) {
      const interval = pendingCoreIntervals.get(bucket) || { bucket, upload: 0, download: 0 };
      interval.upload += coreDeltaUpload;
      interval.download += coreDeltaDownload;
      pendingCoreIntervals.set(bucket, interval);
    }
    lastCoreUpload = coreUpload;
    lastCoreDownload = coreDownload;
    latestSeenIds = seen;
    latestSeenAt = now;
    firstPoll = false;
    if (lastError) log('Clash 管道连接已恢复');
    lastError = '';
  } catch (error) {
    const message = error.code || error.message;
    if (message !== lastError) log(`读取 Clash 失败: ${message}`);
    lastError = message;
  } finally {
    polling = false;
  }
}

function flush() {
  const usage = pendingUsage;
  const intervals = pendingIntervals;
  const coreIntervals = pendingCoreIntervals;
  const coreUpload = pendingCoreUpload;
  const coreDownload = pendingCoreDownload;
  pendingUsage = new Map();
  pendingIntervals = new Map();
  pendingCoreIntervals = new Map();
  pendingCoreUpload = 0;
  pendingCoreDownload = 0;

  let stage = 'begin';
  try {
    db.exec('BEGIN IMMEDIATE');
    for (const item of usage.values()) {
      stage = `usage:${item.route}:${item.process}:${item.host}`;
      upsertUsage.run(item.day, item.route, item.process, item.host, item.upload, item.download);
    }
    for (const item of intervals.values()) {
      stage = `interval:${item.bucket}:${item.route}`;
      upsertUsageInterval.run(item.bucket, item.route, item.upload, item.download);
    }
    for (const item of coreIntervals.values()) {
      stage = `core-interval:${item.bucket}`;
      upsertTotalsInterval.run(item.bucket, item.upload, item.download);
    }
    if (coreUpload || coreDownload) {
      stage = 'totals';
      upsertTotals.run(localDay(), coreUpload, coreDownload);
    }
    for (const row of active.values()) {
      stage = `active:${row.id}`;
      upsertActive.run(row.id, row.upload, row.download, row.route, row.process, row.host, row.seen_at);
    }
    stage = 'cleanup';
    deleteOldActive.run(latestSeenAt - FLUSH_MS * 2);
    stage = 'state';
    upsertState.run('last_flush', new Date().toISOString());
    upsertState.run('collector_pid', String(process.pid));
    upsertState.run('active_connections', String(latestSeenIds.size));
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    for (const [key, item] of usage) {
      const current = pendingUsage.get(key) || { ...item, upload: 0, download: 0 };
      current.upload += item.upload;
      current.download += item.download;
      pendingUsage.set(key, current);
    }
    for (const [key, item] of intervals) {
      const current = pendingIntervals.get(key) || { ...item, upload: 0, download: 0 };
      current.upload += item.upload;
      current.download += item.download;
      pendingIntervals.set(key, current);
    }
    for (const [key, item] of coreIntervals) {
      const current = pendingCoreIntervals.get(key) || { ...item, upload: 0, download: 0 };
      current.upload += item.upload;
      current.download += item.download;
      pendingCoreIntervals.set(key, current);
    }
    pendingCoreUpload += coreUpload;
    pendingCoreDownload += coreDownload;
    log(`写入数据库失败[${stage}]: ${error.message}`);
  }
}

function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  clearInterval(pollTimer);
  clearInterval(flushTimer);
  flush();
  if (dashboard) dashboard.close();
  db.close();
  try { fs.unlinkSync(LOCK_PATH); } catch {}
  log(`统计程序停止: ${signal}`);
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (error) => {
  log(`未捕获异常: ${error.stack || error.message}`);
  shutdown('uncaughtException');
});

log(`统计程序启动: PID=${process.pid}`);
dashboard = startDashboard({ dbPath: DB_PATH, log, port: DASHBOARD_PORT });
poll();
const pollTimer = setInterval(poll, POLL_MS);
const flushTimer = setInterval(flush, FLUSH_MS);
