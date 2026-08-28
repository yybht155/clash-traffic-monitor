'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

function startDashboard({ dbPath, log = () => {}, host = '127.0.0.1', port = 8787 }) {
  const htmlPath = path.join(__dirname, 'dashboard', 'index.html');
  const db = new DatabaseSync(dbPath);

  const summary = db.prepare(`
    SELECT COALESCE(SUM(upload),0) upload, COALESCE(SUM(download),0) download
    FROM usage_daily WHERE day BETWEEN ? AND ?
  `);
  const core = db.prepare(`
    SELECT COALESCE(SUM(core_upload),0) upload, COALESCE(SUM(core_download),0) download
    FROM totals_daily WHERE day BETWEEN ? AND ?
  `);
  const routes = db.prepare(`
    SELECT CASE WHEN route='DIRECT' THEN 'DIRECT' WHEN route='REJECT' THEN 'REJECT' ELSE 'MESL' END name,
           SUM(upload) upload, SUM(download) download
    FROM usage_daily WHERE day BETWEEN ? AND ? GROUP BY 1 ORDER BY SUM(upload)+SUM(download) DESC
  `);
  const proxyProcesses = db.prepare(`
    SELECT process name, SUM(upload) upload, SUM(download) download
    FROM usage_daily WHERE day BETWEEN ? AND ? AND route NOT IN ('DIRECT','REJECT') GROUP BY process
    ORDER BY SUM(upload)+SUM(download) DESC LIMIT 10
  `);
  const directProcesses = db.prepare(`
    SELECT process name, SUM(upload) upload, SUM(download) download
    FROM usage_daily WHERE day BETWEEN ? AND ? AND route='DIRECT' GROUP BY process
    ORDER BY SUM(upload)+SUM(download) DESC LIMIT 10
  `);
  const proxyHosts = db.prepare(`
    SELECT host name, SUM(upload) upload, SUM(download) download
    FROM usage_daily WHERE day BETWEEN ? AND ? AND route NOT IN ('DIRECT','REJECT') GROUP BY host
    ORDER BY SUM(upload)+SUM(download) DESC LIMIT 10
  `);
  const directHosts = db.prepare(`
    SELECT host name, SUM(upload) upload, SUM(download) download
    FROM usage_daily WHERE day BETWEEN ? AND ? AND route='DIRECT' GROUP BY host
    ORDER BY SUM(upload)+SUM(download) DESC LIMIT 10
  `);
  const dailyTrend = db.prepare(`
    SELECT day bucket,
           SUM(CASE WHEN route NOT IN ('DIRECT','REJECT') THEN upload+download ELSE 0 END) proxy,
           SUM(CASE WHEN route='DIRECT' THEN upload+download ELSE 0 END) direct
    FROM usage_daily WHERE day BETWEEN ? AND ? GROUP BY day ORDER BY day
  `);
  const intervalTrend = db.prepare(`
    SELECT bucket,
           SUM(CASE WHEN route NOT IN ('DIRECT','REJECT') THEN upload+download ELSE 0 END) proxy,
           SUM(CASE WHEN route='DIRECT' THEN upload+download ELSE 0 END) direct
    FROM usage_intervals WHERE bucket BETWEEN ? AND ? GROUP BY bucket ORDER BY bucket
  `);
  const intervalCoverage = db.prepare('SELECT MIN(bucket) first_bucket FROM totals_intervals');
  const detailsByProcess = db.prepare(`
    SELECT host name,
           CASE WHEN route='DIRECT' THEN 'DIRECT' WHEN route='REJECT' THEN 'REJECT' ELSE 'MESL' END route,
           SUM(upload) upload, SUM(download) download
    FROM usage_daily WHERE process=? AND day BETWEEN ? AND ?
    GROUP BY host, 2 ORDER BY SUM(upload)+SUM(download) DESC LIMIT 30
  `);
  const detailsByHost = db.prepare(`
    SELECT process name,
           CASE WHEN route='DIRECT' THEN 'DIRECT' WHEN route='REJECT' THEN 'REJECT' ELSE 'MESL' END route,
           SUM(upload) upload, SUM(download) download
    FROM usage_daily WHERE host=? AND day BETWEEN ? AND ?
    GROUP BY process, 2 ORDER BY SUM(upload)+SUM(download) DESC LIMIT 30
  `);
  const anomalyDomains = db.prepare(`
    SELECT host,
           SUM(CASE WHEN day=? THEN upload+download ELSE 0 END) current,
           SUM(CASE WHEN day=? THEN upload+download ELSE 0 END) previous
    FROM usage_daily
    WHERE day BETWEEN ? AND ? AND route NOT IN ('DIRECT','REJECT')
    GROUP BY host HAVING current > 0 ORDER BY current DESC
  `);
  const days = db.prepare(`
    SELECT day FROM usage_daily UNION SELECT day FROM totals_daily ORDER BY day DESC LIMIT 90
  `);
  const state = db.prepare('SELECT key,value FROM state');
  const stateValue = db.prepare('SELECT value FROM state WHERE key=?');
  const upsertState = db.prepare(`
    INSERT INTO state(key,value) VALUES (?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value
  `);
  const proxyLifetime = db.prepare(`
    SELECT COALESCE(SUM(upload+download),0) bytes
    FROM usage_daily WHERE route NOT IN ('DIRECT','REJECT')
  `);
  const firstProxyDay = db.prepare(`
    SELECT MIN(day) day FROM usage_daily WHERE route NOT IN ('DIRECT','REJECT')
  `);

  function initializeQuota() {
    if (!stateValue.get('quota_baseline_proxy')) upsertState.run('quota_baseline_proxy', '0');
    if (!stateValue.get('quota_reset_at')) {
      const firstDay = firstProxyDay.get()?.day;
      const startedAt = firstDay ? `${firstDay}T00:00:00+08:00` : new Date().toISOString();
      upsertState.run('quota_reset_at', startedAt);
    }
  }

  initializeQuota();

  function rangeStart(day, count) {
    const date = new Date(`${day}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() - count + 1);
    return date.toISOString().slice(0, 10);
  }

  function daysBetween(startDay, endDay) {
    return Math.floor((Date.parse(`${endDay}T00:00:00Z`) - Date.parse(`${startDay}T00:00:00Z`)) / 86400000) + 1;
  }

  function previousDay(day) {
    const date = new Date(`${day}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() - 1);
    return date.toISOString().slice(0, 10);
  }

  function selectedRange(url) {
    const requestedDay = url.searchParams.get('end') || url.searchParams.get('day');
    const requestedStart = url.searchParams.get('start');
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date());
    const endDay = requestedDay && /^\d{4}-\d{2}-\d{2}$/.test(requestedDay) ? requestedDay : today;
    const requestedDays = Number(url.searchParams.get('days'));
    const dayCount = [1, 3, 7, 14, 30].includes(requestedDays) ? requestedDays : 1;
    const customDays = requestedStart && /^\d{4}-\d{2}-\d{2}$/.test(requestedStart)
      ? daysBetween(requestedStart, endDay)
      : 0;
    const startDay = customDays >= 1 && customDays <= 366 ? requestedStart : rangeStart(endDay, dayCount);
    return { startDay, endDay };
  }

  function anomalyPayload(endDay) {
    const priorDay = previousDay(endDay);
    return anomalyDomains.all(endDay, priorDay, priorDay, endDay).map((row) => {
      const current = Number(row.current) || 0;
      const previous = Number(row.previous) || 0;
      const tags = [];
      if (current >= 100 * 1024 ** 2) tags.push('high');
      if (previous === 0 && current >= 1024 ** 2) tags.push('new');
      if (previous > 0 && current >= 10 * 1024 ** 2 && current >= previous * 2) tags.push('surge');
      return { host: row.host, current, previous, tags };
    }).filter((row) => row.tags.length).slice(0, 8);
  }

  function quotaPayload() {
    const limit = 50 * 1024 ** 3;
    const lifetime = Number(proxyLifetime.get()?.bytes) || 0;
    const baseline = Math.min(lifetime, Math.max(0, Number(stateValue.get('quota_baseline_proxy')?.value) || 0));
    const used = Math.max(0, lifetime - baseline);
    const remaining = Math.max(0, limit - used);
    const resetAt = stateValue.get('quota_reset_at')?.value || new Date().toISOString();
    const elapsedDays = Math.max(1, (Date.now() - Date.parse(resetAt)) / 86400000);
    const dailyAverage = used / elapsedDays;
    return {
      limit,
      used,
      remaining,
      percent: Math.min(100, used / limit * 100),
      dailyAverage,
      estimatedDays: dailyAverage > 0 ? remaining / dailyAverage : null,
      resetAt,
    };
  }

  function payload(startDay, endDay) {
    const dayCount = daysBetween(startDay, endDay);
    const total = summary.get(startDay, endDay);
    const coreTotal = core.get(startDay, endDay) || { upload: 0, download: 0 };
    const routeRows = routes.all(startDay, endDay);
    const stateObject = Object.fromEntries(state.all().map((row) => [row.key, row.value]));
    const firstIntervalDay = intervalCoverage.get()?.first_bucket?.slice(0, 10) || '';
    const intervalRows = dayCount <= 3 && firstIntervalDay && startDay >= firstIntervalDay
      ? intervalTrend.all(`${startDay} 00:00`, `${endDay} 23:59`)
      : [];
    const trendRows = intervalRows.length ? intervalRows : dailyTrend.all(startDay, endDay);
    return {
      day: endDay,
      startDay,
      days: dayCount,
      total,
      core: coreTotal,
      routes: routeRows,
      proxyProcesses: proxyProcesses.all(startDay, endDay),
      directProcesses: directProcesses.all(startDay, endDay),
      proxyHosts: proxyHosts.all(startDay, endDay),
      directHosts: directHosts.all(startDay, endDay),
      trend: trendRows,
      trendGranularity: intervalRows.length ? '15m' : 'day',
      anomalies: anomalyPayload(endDay),
      quota: quotaPayload(),
      availableDays: days.all().map((row) => row.day),
      state: stateObject,
      generatedAt: new Date().toISOString(),
    };
  }

  function send(res, status, contentType, body, cache = 'no-store') {
    res.writeHead(status, {
      'Content-Type': contentType,
      'Cache-Control': cache,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
    });
    res.end(body);
  }

  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url, `http://${host}:${port}`);
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        return send(res, 200, 'text/html; charset=utf-8', fs.readFileSync(htmlPath), 'no-cache');
      }
      if (req.method === 'GET' && url.pathname === '/api/summary') {
        const { startDay, endDay } = selectedRange(url);
        return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(payload(startDay, endDay)));
      }
      if (req.method === 'GET' && url.pathname === '/api/details') {
        const { startDay, endDay } = selectedRange(url);
        const type = url.searchParams.get('type');
        const name = String(url.searchParams.get('name') || '').trim();
        if (!['process', 'host'].includes(type) || !name || name.length > 500) {
          return send(res, 400, 'application/json; charset=utf-8', JSON.stringify({ error: 'invalid_details_request' }));
        }
        const rows = type === 'process'
          ? detailsByProcess.all(name, startDay, endDay)
          : detailsByHost.all(name, startDay, endDay);
        return send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ type, name, startDay, endDay, rows }));
      }
      if (req.method === 'POST' && url.pathname === '/api/quota/reset') {
        const expectedOrigin = `http://${host}:${port}`;
        if (req.headers.origin !== expectedOrigin) {
          return send(res, 403, 'application/json; charset=utf-8', JSON.stringify({ error: 'forbidden_origin' }));
        }
        const lifetime = Number(proxyLifetime.get()?.bytes) || 0;
        upsertState.run('quota_baseline_proxy', String(lifetime));
        upsertState.run('quota_reset_at', new Date().toISOString());
        return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(quotaPayload()));
      }
      if (req.method === 'GET' && url.pathname === '/healthz') {
        return send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: true }));
      }
      send(res, 404, 'application/json; charset=utf-8', JSON.stringify({ error: 'not_found' }));
    } catch (error) {
      log(`仪表盘请求失败: ${error.message}`);
      send(res, 500, 'application/json; charset=utf-8', JSON.stringify({ error: 'internal_error' }));
    }
  });

  server.on('error', (error) => log(`仪表盘启动失败: ${error.code || error.message}`));
  server.listen(port, host, () => log(`仪表盘已启动: http://${host}:${port}`));
  return {
    close() {
      server.close();
      db.close();
    },
  };
}

module.exports = { startDashboard };
