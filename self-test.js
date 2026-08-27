'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');

const root = __dirname;
const dbPath = path.join(root, 'data', 'traffic.sqlite');
const socketPath = process.env.MIHOMO_SOCKET || (process.platform === 'win32'
  ? '\\\\.\\pipe\\verge-mihomo'
  : '/tmp/verge/verge-mihomo.sock');
const dashboardPort = Number(process.env.DASHBOARD_PORT) || 8787;
let failures = 0;

function check(ok, label, detail = '') {
  const mark = ok ? '通过' : '失败';
  console.log(`[${mark}] ${label}${detail ? `：${detail}` : ''}`);
  if (!ok) failures += 1;
}

function getConnections() {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath, path: '/connections', timeout: 3000 }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(body) }); }
        catch { reject(new Error('返回内容不是 JSON')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('读取超时')));
    req.on('error', reject);
    req.end();
  });
}

function getDashboardHealth() {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port: dashboardPort, path: '/healthz', timeout: 3000 }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(body) }); }
        catch { reject(new Error('仪表盘返回内容不是 JSON')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('仪表盘读取超时')));
    req.on('error', reject);
  });
}

async function main() {
  check(process.versions.node.split('.')[0] >= 22, 'Node.js 版本', process.version);
  check(fs.existsSync(dbPath), 'SQLite 数据库存在', dbPath);
  if (fs.existsSync(dbPath)) {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const integrity = db.prepare('PRAGMA integrity_check').get();
    check(integrity.integrity_check === 'ok', 'SQLite 完整性', integrity.integrity_check);
    const negative = db.prepare('SELECT COUNT(*) count FROM usage_daily WHERE upload < 0 OR download < 0').get().count;
    check(negative === 0, '不存在负流量', String(negative));
    const state = db.prepare("SELECT value FROM state WHERE key='last_flush'").get();
    const age = state ? Date.now() - Date.parse(state.value) : Infinity;
    check(age < 15000, '采集程序持续落盘', Number.isFinite(age) ? `${Math.round(age / 1000)} 秒前` : '没有记录');
    const badRoutes = db.prepare("SELECT COUNT(*) count FROM usage_daily WHERE route IS NULL OR route='' ").get().count;
    check(badRoutes === 0, '线路字段完整', String(badRoutes));
    db.close();
  }

  try {
    const result = await getConnections();
    check(result.status === 200, 'Mihomo 本地接口', `HTTP ${result.status}`);
    check(Array.isArray(result.body.connections), '连接数据结构');
    check(Number.isFinite(result.body.uploadTotal) && Number.isFinite(result.body.downloadTotal), '总流量字段');
  } catch (error) {
    check(false, 'Mihomo 本地接口', error.code || error.message);
  }

  try {
    const result = await getDashboardHealth();
    check(result.status === 200 && result.body.ok === true, '本地动态看板', `HTTP ${result.status}`);
  } catch (error) {
    check(false, '本地动态看板', error.code || error.message);
  }

  process.exitCode = failures ? 1 : 0;
}

main();
