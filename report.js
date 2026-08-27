'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const dbPath = path.join(__dirname, 'data', 'traffic.sqlite');
if (!fs.existsSync(dbPath)) {
  console.error('尚无统计数据，请先启动流量统计程序。');
  process.exit(1);
}

function localDay(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function bytes(value) {
  let n = Number(value) || 0;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i += 1; }
  return `${n.toFixed(i < 2 ? 2 : 1)} ${units[i]}`;
}

function show(title, rows, labelKey) {
  console.log(`\n${title}`);
  if (!rows.length) return console.log('  暂无数据');
  for (const row of rows) {
    console.log(`  ${String(row[labelKey]).padEnd(32)} ${bytes(row.upload + row.download).padStart(12)}  ↑${bytes(row.upload)}  ↓${bytes(row.download)}`);
  }
}

const dayArg = process.argv.find((arg) => /^\d{4}-\d{2}-\d{2}$/.test(arg));
const day = dayArg || localDay();
const db = new DatabaseSync(dbPath, { readOnly: true });

const total = db.prepare('SELECT COALESCE(SUM(upload),0) upload, COALESCE(SUM(download),0) download FROM usage_daily WHERE day=?').get(day);
const core = db.prepare('SELECT COALESCE(core_upload,0) core_upload, COALESCE(core_download,0) core_download FROM totals_daily WHERE day=?').get(day) || { core_upload: 0, core_download: 0 };
const routes = db.prepare(`
  SELECT CASE WHEN route='DIRECT' THEN 'DIRECT' WHEN route='REJECT' THEN 'REJECT' ELSE 'MESL' END route,
         SUM(upload) upload, SUM(download) download
  FROM usage_daily WHERE day=? GROUP BY 1 ORDER BY SUM(upload)+SUM(download) DESC
`).all(day);
const processes = db.prepare('SELECT process, SUM(upload) upload, SUM(download) download FROM usage_daily WHERE day=? GROUP BY process ORDER BY SUM(upload)+SUM(download) DESC LIMIT 15').all(day);
const hosts = db.prepare('SELECT host, SUM(upload) upload, SUM(download) download FROM usage_daily WHERE day=? GROUP BY host ORDER BY SUM(upload)+SUM(download) DESC LIMIT 20').all(day);
const stateRows = db.prepare('SELECT key,value FROM state').all();
const state = Object.fromEntries(stateRows.map((row) => [row.key, row.value]));

console.log(`Clash 每日流量报告：${day}`);
console.log(`已分类连接流量：${bytes(total.upload + total.download)}  ↑${bytes(total.upload)}  ↓${bytes(total.download)}`);
console.log(`Mihomo 总流量增量：${bytes(core.core_upload + core.core_download)}  ↑${bytes(core.core_upload)}  ↓${bytes(core.core_download)}`);
console.log(`未分类/采样差额：${bytes(Math.max(0, core.core_upload + core.core_download - total.upload - total.download))}`);
console.log(`最近落盘：${state.last_flush || '未知'}，活动连接：${state.active_connections || '0'}`);

show('按线路', routes, 'route');
show('流量最多的软件（前 15）', processes, 'process');
show('流量最多的域名（前 20）', hosts, 'host');
db.close();
