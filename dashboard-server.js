'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

function startDashboard({ dbPath, log = () => {}, host = '127.0.0.1', port = 8787 }) {
  const htmlPath = path.join(__dirname, 'dashboard', 'index.html');
  const db = new DatabaseSync(dbPath, { readOnly: true });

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
  const processes = db.prepare(`
    SELECT process name, SUM(upload) upload, SUM(download) download
    FROM usage_daily WHERE day BETWEEN ? AND ? GROUP BY process
    ORDER BY SUM(upload)+SUM(download) DESC LIMIT 12
  `);
  const hosts = db.prepare(`
    SELECT host name, SUM(upload) upload, SUM(download) download
    FROM usage_daily WHERE day BETWEEN ? AND ? GROUP BY host
    ORDER BY SUM(upload)+SUM(download) DESC LIMIT 15
  `);
  const dailyTrend = db.prepare(`
    SELECT day bucket, core_upload upload, core_download download
    FROM totals_daily WHERE day BETWEEN ? AND ? ORDER BY day
  `);
  const intervalTrend = db.prepare(`
    SELECT bucket, core_upload upload, core_download download
    FROM totals_intervals WHERE bucket BETWEEN ? AND ? ORDER BY bucket
  `);
  const intervalCoverage = db.prepare('SELECT MIN(bucket) first_bucket FROM totals_intervals');
  const days = db.prepare(`
    SELECT day FROM usage_daily UNION SELECT day FROM totals_daily ORDER BY day DESC LIMIT 90
  `);
  const state = db.prepare('SELECT key,value FROM state');

  function rangeStart(day, count) {
    const date = new Date(`${day}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() - count + 1);
    return date.toISOString().slice(0, 10);
  }

  function daysBetween(startDay, endDay) {
    return Math.floor((Date.parse(`${endDay}T00:00:00Z`) - Date.parse(`${startDay}T00:00:00Z`)) / 86400000) + 1;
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
      processes: processes.all(startDay, endDay),
      hosts: hosts.all(startDay, endDay),
      trend: trendRows,
      trendGranularity: intervalRows.length ? '15m' : 'day',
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
        const requestedDay = url.searchParams.get('end') || url.searchParams.get('day');
        const requestedStart = url.searchParams.get('start');
        const today = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(new Date());
        const day = requestedDay && /^\d{4}-\d{2}-\d{2}$/.test(requestedDay) ? requestedDay : today;
        const requestedDays = Number(url.searchParams.get('days'));
        const dayCount = [1, 3, 7, 14, 30].includes(requestedDays) ? requestedDays : 1;
        const customDays = requestedStart && /^\d{4}-\d{2}-\d{2}$/.test(requestedStart)
          ? daysBetween(requestedStart, day)
          : 0;
        const startDay = customDays >= 1 && customDays <= 366 ? requestedStart : rangeStart(day, dayCount);
        return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(payload(startDay, day)));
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
