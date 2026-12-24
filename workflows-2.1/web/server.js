// Smartboss Ads web (workflows 2.1) — หน้าเว็บ + API แบบ Smartboss สำหรับ workflow n8n
// ทำตาม docs/smartboss-ads-api.md · เก็บข้อมูลลง PostgreSQL (DATABASE_URL) · dependency เดียวคือ pg
// แยกมาจาก smartboss-mock/ (รุ่น SQLite) เมื่อ 2026-12-15
'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { check } = require('./schemas');
const ga4 = require('./ga4');
const meta = require('./meta');
const gHistory = require('./google-history');
const { weeklyReview } = require('./weekly-review');
const { chatReply } = require('./chat-reply');
const fs = require('node:fs');
const path = require('node:path');
const { AsyncLocalStorage } = require('node:async_hooks');
const { Pool, types } = require('pg');

const PORT = Number(process.env.PORT || 8080);
const DATABASE_URL = process.env.DATABASE_URL || 'postgres://smartboss:smartboss@127.0.0.1:5432/smartboss';
const DB_LABEL = DATABASE_URL.replace(/\/\/[^@]*@/, '//***@'); // ไม่โชว์รหัสผ่านบนหน้าเว็บ
const PUBLIC_DIR = path.join(__dirname, 'public');
const PREFIX = '/api/agent/ads';
const OFFLINE_MS = 15 * 60 * 1000;
const API_LOG_KEEP = 5000;

// ---------- database ----------
types.setTypeParser(20, v => Number(v));   // bigint (COUNT, BIGSERIAL) → number
types.setTypeParser(1700, v => Number(v)); // numeric → number
// DATABASE_SSL=true เมื่อต่อ Postgres ภายนอกที่บังคับ SSL (เช่น External URL ของ Render) · Internal URL ใน Render ไม่ต้องใช้
const pool = new Pool({ connectionString: DATABASE_URL, max: 10, ssl: /^(1|true|require)$/i.test(process.env.DATABASE_SSL || '') ? { rejectUnauthorized: false } : undefined });
const txStore = new AsyncLocalStorage();   // ใน tx() ทุก query ใช้ client เดียวกัน
const toPg = sql => { let i = 0; return sql.replace(/\?/g, () => '$' + (++i)); }; // SQL ในไฟล์นี้ใช้ ? แทนค่า และไม่มี ? ในสตริง
const query = (sql, args = []) => (txStore.getStore() || pool).query(toPg(sql), args);
const S = sql => ({
  all: async (...a) => (await query(sql, a)).rows,
  get: async (...a) => (await query(sql, a)).rows[0],
  run: async (...a) => ({ changes: (await query(sql, a)).rowCount })
});
async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const r = await txStore.run(client, fn);
    await client.query('COMMIT');
    return r;
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
  finally { client.release(); }
}

const METRICS = ['impressions', 'clicks', 'cost', 'conversions', 'conversions_value'];
const REAL_COLS = new Set(['daily_budget', 'search_impr_share', 'search_budget_lost_is', 'search_rank_lost_is', 'top_impr_pct', 'abs_top_impr_pct', 'cost', 'conversions', 'conversions_value']);
const INT_COLS = new Set(['impressions', 'clicks']);
// ตารางข้อมูลโฆษณารายวัน: pk = คีย์ upsert · cols = ฟิลด์ที่เก็บเป็นคอลัมน์ · ฟิลด์อื่นเก็บใน extra (JSON)
const INGEST = {
  'campaigns': { table: 'campaign_daily', pk: ['customer_id', 'campaign_id', 'date'], cols: ['name', 'status', 'channel_type', 'daily_budget', 'search_impr_share', 'search_budget_lost_is', 'search_rank_lost_is', 'top_impr_pct', 'abs_top_impr_pct'], need: ['campaign_id', 'date'] },
  'ad-groups': { table: 'ad_group_daily', pk: ['customer_id', 'ad_group_id', 'date'], cols: ['campaign_id', 'name', 'status', 'top_impr_pct', 'abs_top_impr_pct'], need: ['ad_group_id', 'date'] },
  'keywords': { table: 'keyword_daily', pk: ['customer_id', 'criterion_id', 'ad_group_id', 'date'], cols: ['campaign_id', 'text', 'match_type', 'status'], need: ['criterion_id', 'ad_group_id', 'date'] },
  // โฆษณาแต่ละชิ้น (ad_group_ad) · name = หัวข้อโฆษณาที่ W1 ประกอบให้ (Responsive Search Ad ไม่มีชื่อในตัว)
  'ads': { table: 'ad_daily', pk: ['customer_id', 'ad_id', 'ad_group_id', 'date'], cols: ['campaign_id', 'name', 'ad_type', 'status', 'final_url'], need: ['ad_id', 'ad_group_id', 'date'] },
  'search-terms': { table: 'search_term_daily', pk: ['customer_id', 'search_term', 'ad_group_id', 'date'], cols: ['campaign_id'], need: ['search_term', 'date'], merge: true },
  'meta/adsets': { table: 'social_daily', platform: 'meta', idFrom: ['adset_id', 'campaign_id'], nameFrom: ['adset_name', 'campaign_name'], pk: ['platform', 'customer_id', 'entity_id', 'date'], cols: ['campaign_id', 'campaign_name', 'name', 'status', 'daily_budget'], need: ['date'] },
  'tiktok/adgroups': { table: 'social_daily', platform: 'tiktok', idFrom: ['adgroup_id', 'campaign_id'], nameFrom: ['adgroup_name', 'campaign_name'], pk: ['platform', 'customer_id', 'entity_id', 'date'], cols: ['campaign_id', 'campaign_name', 'name', 'status', 'daily_budget'], need: ['date'] }
};
const AD_TABLES = [...new Set(Object.values(INGEST).map(s => s.table))];

// date เก็บเป็น TEXT YYYY-MM-DD (เทียบช่วงด้วย BETWEEN แบบสตริงได้ เหมือนรุ่น SQLite)
function colType(c) { return REAL_COLS.has(c) ? 'DOUBLE PRECISION' : INT_COLS.has(c) ? 'BIGINT' : 'TEXT'; }
function schemaSql() {
  const ads = Object.values(INGEST).filter((s, i, a) => a.findIndex(x => x.table === s.table) === i).map(spec => {
    const all = [...spec.pk.map(c => `${c} TEXT NOT NULL`), ...spec.cols.filter(c => !spec.pk.includes(c)).map(c => `${c} ${colType(c)}`), ...METRICS.map(c => `${c} ${colType(c)} NOT NULL DEFAULT 0`), 'extra TEXT', 'updated_at TEXT NOT NULL'];
    return `CREATE TABLE IF NOT EXISTS ${spec.table} (${all.join(', ')}, PRIMARY KEY (${spec.pk.join(', ')}));
    CREATE INDEX IF NOT EXISTS ${spec.table}_date ON ${spec.table}(date, customer_id);`;
  }).join('\n');
  return ads + ga4.SCHEMA + meta.SCHEMA + gHistory.SCHEMA + `
  CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS accounts (customer_id TEXT PRIMARY KEY, name TEXT, currency_code TEXT, time_zone TEXT, extra TEXT, updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS ingest_runs (id TEXT PRIMARY KEY, platform TEXT, customer_id TEXT, date_from TEXT, date_to TEXT, status TEXT, error TEXT, rows_upserted BIGINT, duration_ms BIGINT, received_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS summaries (id TEXT PRIMARY KEY, customer_id TEXT, period_from TEXT, period_to TEXT, title TEXT, body TEXT, highlights TEXT, notify INTEGER, chat_message_id TEXT, data TEXT, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS proposals (id TEXT PRIMARY KEY, code TEXT UNIQUE, status TEXT NOT NULL, type TEXT, platform TEXT, customer_id TEXT, target_key TEXT, created_at TEXT, updated_at TEXT, expires_at TEXT, data TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS proposals_status ON proposals(status, updated_at);
  CREATE TABLE IF NOT EXISTS messages (seq BIGSERIAL PRIMARY KEY, message_id TEXT UNIQUE, from_role TEXT, user_id TEXT, user_name TEXT, kind TEXT, text TEXT, proposal_id TEXT, reply_to_message_id TEXT, mention_user_ids TEXT, sent_at TEXT);
  CREATE TABLE IF NOT EXISTS webhooks (id TEXT PRIMARY KEY, event TEXT, url TEXT, at TEXT, status INTEGER, ms INTEGER, response TEXT, error TEXT, signed INTEGER, data TEXT);
  CREATE TABLE IF NOT EXISTS analyses (id TEXT PRIMARY KEY, customer_id TEXT, platforms TEXT, skill TEXT, skill_version TEXT, status TEXT, primary_kpi TEXT, period_from TEXT, period_to TEXT, compare_from TEXT, compare_to TEXT, data TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS analyses_created ON analyses(customer_id, created_at);
  CREATE TABLE IF NOT EXISTS api_log (id BIGSERIAL PRIMARY KEY, at TEXT, method TEXT, path TEXT, status INTEGER, ms INTEGER, ip TEXT, request TEXT, response TEXT);`;
}

// kv (config, settings, group, connection, seq) อ่านบ่อยมาก จึงเก็บไว้ในหน่วยความจำ แล้วเขียนลง Postgres ตามลำดับ
// (web รันตัวเดียว · ถ้าจะรันหลายตัวต้องเปลี่ยนเป็นอ่านจากฐานข้อมูลทุกครั้ง)
const kvCache = new Map();
let kvWrites = Promise.resolve();
const kvGet = (k, def) => (kvCache.has(k) ? JSON.parse(kvCache.get(k)) : def);
const kvSet = (k, v) => {
  const val = JSON.stringify(v);
  kvCache.set(k, val);
  kvWrites = kvWrites.then(() => query('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [k, val])).catch(e => console.error('kv write', k, e.message));
};
const flushKv = () => kvWrites;

function defaultSettings() {
  return {
    compare: defaultCompare(),
    kpi: { ctr_min: 0.03, cpa_warn_ratio: 1.3, budget_lost_is_max: 0.10, rank_lost_is_max: 0.20, wasted_min_clicks: 10, wasted_min_cost: 300 },
    goal: { target_cpa: 50, target_roas: 0, business_context: '' }, // CPA เป้าหมาย ฿50 (ตกลง 2026-12-18) แก้ได้ที่หน้าตั้งค่า
    rules: [
      { id: 'budget_lost', label: 'เสีย impression share เพราะงบเกินเกณฑ์', enabled: true },
      { id: 'cpa_over_target', label: 'CPA สูงกว่าเป้า (ต้องตั้ง goal.target_cpa)', enabled: true },
      { id: 'keyword_no_conv', label: 'คีย์เวิร์ดใช้เงินแต่ไม่มี conversion', enabled: true },
      { id: 'wasted_search_terms', label: 'คำค้นหาใช้เงินแต่ไม่มี conversion', enabled: true },
      { id: 'low_ctr', label: 'CTR ต่ำกว่าเกณฑ์', enabled: true }
    ],
    policy: {
      allowed_types: ['add_negative_keywords', 'pause_keyword', 'enable_keyword', 'pause_ad_group', 'enable_ad_group', 'pause_ad', 'pause_campaign', 'add_keywords', 'set_campaign_budget', 'set_keyword_bid'],
      allow_meta: true, allow_tiktok: true,
      max_change_pct: 30, proposal_expiry_hours: 24, self_approve: true
    }
  };
}
let config = null;
// สร้างตาราง (ถ้ายังไม่มี) แล้วโหลด kv ขึ้นหน่วยความจำ · รอ Postgres พร้อมสูงสุด ~60 วิ (ตอน compose เพิ่งเปิด)
async function init() {
  for (let i = 0; ; i++) {
    try { await pool.query('SELECT 1'); break; } catch (e) { if (i >= 30) throw e; console.log('waiting for postgres…', e.code || e.message); await new Promise(r => setTimeout(r, 2000)); }
  }
  await pool.query(schemaSql());
  for (const r of (await pool.query('SELECT key, value FROM kv')).rows) kvCache.set(r.key, r.value);
  config = kvGet('config', null);
  if (!config) {
    config = { api_token: 'sbads_mock_' + crypto.randomBytes(12).toString('hex'), webhook_url: process.env.N8N_WEBHOOK_URL || 'http://n8n:5678/webhook/smartboss-ads', org_id: 'org-local' };
    kvSet('config', config);
  }
  if (process.env.SMARTBOSS_API_TOKEN) config.api_token = process.env.SMARTBOSS_API_TOKEN;
  await flushKv();
}
const settings = () => kvGet('settings', null) || defaultSettings();
const group = () => kvGet('group', { channel_id: 'adsbot-' + config.org_id, members: [] });
const connection = () => kvGet('connection', { last_seen: null, last_heartbeat: null, heartbeat_body: null, ip: null });
let typingUntil = 0;
function nextSeq(name) { const s = kvGet('seq', {}); s[name] = (s[name] || 0) + 1; kvSet('seq', s); return s[name]; }

// ---------- helpers ----------
const nowIso = () => new Date().toISOString();
const bkkDate = (d = new Date()) => new Date(d.getTime() + 7 * 3600e3).toISOString().slice(0, 10);
const addDays = (ymd, n) => { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 864e5) + 1;
const num = v => (v === null || v === undefined || v === '' ? 0 : Number(v) || 0);
const numOrNull = v => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const round = (v, d = 2) => (v === null || !isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);
const cleanId = v => String(v ?? '').replace(/-/g, '');
const fail = (status, error, extra = {}) => ({ status, body: { ok: false, error, ...extra } });
const ok = (body = {}) => ({ status: 200, body: { ok: true, ...body } });
const pj = v => { try { return v ? JSON.parse(v) : null; } catch { return null; } };

function money(row, key) {
  if (row[key] !== undefined && row[key] !== null && row[key] !== '') return num(row[key]);
  if (row[key + '_micros'] !== undefined && row[key + '_micros'] !== null) return num(row[key + '_micros']) / 1e6;
  return null;
}
function sumMetrics(rows) {
  const t = { impressions: 0, clicks: 0, cost: 0, conversions: 0, conversions_value: 0 };
  for (const r of rows) for (const f of METRICS) t[f] += num(r[f]);
  return derive(t);
}
function derive(t) {
  t.cost = round(t.cost); t.conversions = round(t.conversions); t.conversions_value = round(t.conversions_value);
  t.ctr = t.impressions ? round(t.clicks / t.impressions, 4) : null;
  t.cpc = t.clicks ? round(t.cost / t.clicks) : null;
  t.cpa = t.conversions ? round(t.cost / t.conversions) : null;
  t.cvr = t.clicks ? round(t.conversions / t.clicks, 4) : null;
  t.roas = t.cost ? round(t.conversions_value / t.cost) : null;
  return t;
}
function groupBy(rows, keyFn) { const m = new Map(); for (const r of rows) { const k = keyFn(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); } return m; }
const pctChange = (a, b) => (b ? round((a - b) / b * 100, 1) : null);

// ---------- ingest ----------
function normalizeRow(r, spec, customerId) {
  const o = { customer_id: customerId, date: String(r.date) };
  const social = !!spec.platform;
  if (social) {
    o.platform = spec.platform;
    o.entity_id = String(spec.idFrom.map(k => r[k]).find(v => v !== undefined && v !== null && v !== '') ?? '');
    o.name = spec.nameFrom.map(k => r[k]).find(Boolean) ?? null;
  }
  for (const c of spec.pk) if (o[c] === undefined) o[c] = String(r[c] ?? '');
  for (const c of spec.cols) if (o[c] === undefined) o[c] = REAL_COLS.has(c) ? numOrNull(r[c]) : (r[c] ?? null) === null ? null : String(r[c]);
  if (spec.cols.includes('daily_budget')) o.daily_budget = money(r, 'daily_budget');
  o.impressions = Math.round(num(r.impressions)); o.clicks = Math.round(num(r.clicks));
  o.cost = social ? num(r.spend ?? r.cost) : num(money(r, 'cost'));
  o.conversions = num(social ? r.results ?? r.conversions : r.conversions);
  o.conversions_value = num(social ? r.results_value ?? r.conversions_value : r.conversions_value);
  const known = new Set([...spec.pk, ...spec.cols, ...METRICS, 'cost_micros', 'daily_budget_micros', 'spend', 'results', 'results_value', ...(spec.idFrom || []), ...(spec.nameFrom || [])]);
  const extra = Object.fromEntries(Object.entries(r).filter(([k]) => !known.has(k)));
  o.extra = Object.keys(extra).length ? JSON.stringify(extra) : null;
  return o;
}

async function ingest(kind, body) {
  const spec = INGEST[kind];
  const rows = Array.isArray(body.rows) ? body.rows : null;
  if (!rows) return fail(400, 'ต้องส่ง rows เป็น array');
  if (rows.length > 5000) return fail(400, 'ส่งได้ครั้งละไม่เกิน 5,000 แถว');
  const customerId = cleanId(body.customer_id || body.account_id || '');
  if (!customerId) return fail(400, 'ต้องส่ง customer_id' + (spec.platform ? ' หรือ account_id' : ''));
  const byKey = new Map();
  let merged = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i] || {};
    const missing = spec.need.filter(f => r[f] === undefined || r[f] === null || r[f] === '');
    if (missing.length) return fail(400, `แถวที่ ${i + 1} ขาด ${missing.join(', ')}`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r.date))) return fail(400, `แถวที่ ${i + 1} date ต้องเป็น YYYY-MM-DD`);
    const row = normalizeRow(r, spec, customerId);
    const key = spec.pk.map(c => row[c]).join('|');
    if (spec.merge && byKey.has(key)) { const p = byKey.get(key); for (const f of METRICS) p[f] = round(p[f] + row[f], 6); merged++; }
    else byKey.set(key, row);
  }
  const cols = [...spec.pk, ...spec.cols.filter(c => !spec.pk.includes(c)), ...METRICS, 'extra', 'updated_at'];
  // งบ: Google ส่งค่างบ "ปัจจุบัน" มากับทุกวัน จึงไม่เขียนทับงบของวันเก่าที่เคยบันทึกไว้ (เก็บเป็นประวัติงบตั้งแต่เริ่มใช้ระบบ)
  const keepFrom = addDays(bkkDate(), -1);
  const upd = cols.filter(c => !spec.pk.includes(c)).map(c => spec.table === 'campaign_daily' && c === 'daily_budget'
    ? `daily_budget = CASE WHEN excluded.date >= '${keepFrom}' THEN excluded.daily_budget ELSE COALESCE(campaign_daily.daily_budget, excluded.daily_budget) END`
    : `${c} = excluded.${c}`).join(', ');
  const at = nowIso();
  const list = [...byKey.values()];
  for (const row of list) row.updated_at = at;
  // ใส่ทีละ 500 แถวต่อคำสั่ง (แถวซ้ำคีย์ในคำขอเดียวถูกรวม/ทับไปแล้วใน byKey)
  await tx(async () => {
    for (let i = 0; i < list.length; i += 500) {
      const chunk = list.slice(i, i + 500);
      await S(`INSERT INTO ${spec.table} (${cols.join(', ')}) VALUES ${chunk.map(() => `(${cols.map(() => '?').join(', ')})`).join(', ')} ON CONFLICT (${spec.pk.join(', ')}) DO UPDATE SET ${upd}`).run(...chunk.flatMap(row => cols.map(c => row[c] ?? null)));
    }
  });
  return ok({ rows_upserted: byKey.size, rows_merged: merged, table: spec.table });
}

async function ingestComplete(body) {
  const status = body.status || 'success';
  if (!['success', 'retried', 'failed'].includes(status)) return fail(400, 'status ต้องเป็น success | retried | failed');
  const id = 'RUN-' + Date.now() + '-' + crypto.randomBytes(2).toString('hex');
  await S('INSERT INTO ingest_runs (id, platform, customer_id, date_from, date_to, status, error, rows_upserted, duration_ms, received_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(id, body.platform || 'google', cleanId(body.customer_id || body.account_id || ''), body.from || null, body.to || null, status, body.error ? String(body.error) : null, numOrNull(body.rows_upserted), numOrNull(body.duration_ms), nowIso());
  // ได้ข้อมูลใหม่ → เปรียบเทียบกับ 7/14/30 วันแล้วแจ้งเข้าแชท (แจ้งไม่ได้ก็ไม่ทำให้ ingest ล้ม)
  let chatId = null;
  if (status !== 'failed') try { await measureApplied(body); } catch (e) { console.error('measure', e); }
  try { chatId = await notifyAfterIngest(body, status); } catch (e) { console.error('notify', e); }
  return ok({ run_id: id, status, chat_message_id: chatId });
}
const runRow = r => ({ id: r.id, platform: r.platform, customer_id: r.customer_id, from: r.date_from, to: r.date_to, status: r.status, error: r.error, rows_upserted: r.rows_upserted, duration_ms: r.duration_ms, received_at: r.received_at });

// ---------- report / rule engine ----------
async function rowsIn(table, customerId, from, to) {
  return customerId
    ? S(`SELECT * FROM ${table} WHERE date BETWEEN ? AND ? AND customer_id = ? ORDER BY date`).all(from, to, customerId)
    : S(`SELECT * FROM ${table} WHERE date BETWEEN ? AND ? ORDER BY date`).all(from, to);
}
function defaultPeriod(q) {
  const to = q.to || addDays(bkkDate(), -1);
  return { from: q.from || addDays(to, -6), to };
}
function kpiStatus(m, s) {
  const target = num(s.goal.target_cpa);
  return {
    cpa_status: !target ? 'none' : m.cpa === null ? (m.cost > 0 ? 'bad' : 'none') : m.cpa <= target ? 'good' : m.cpa <= target * s.kpi.cpa_warn_ratio ? 'warn' : 'bad',
    ctr_status: m.ctr === null ? 'none' : m.ctr >= s.kpi.ctr_min ? 'good' : 'warn'
  };
}

// ตัวกรองของหน้าเว็บ (ใช้กับ /report ได้ด้วย ไม่ส่ง = เหมือนเดิม)
//   ขอบเขต: campaign_id, ad_group_id → มีผลกับยอดรวม กราฟ และทุกตาราง
//   กรองแถวในตาราง: status, q (ค้นชื่อ/id), conv (with | without), match_type
function reportFilters(q) {
  return { campaign_id: String(q.campaign_id || ''), ad_group_id: String(q.ad_group_id || ''), status: String(q.status || '').toUpperCase(), text: String(q.q || '').trim().toLowerCase(), conv: ['with', 'without'].includes(q.conv) ? q.conv : '', match_type: String(q.match_type || '').toUpperCase() };
}
const lastBy = (rows, key) => { const m = new Map(); for (const r of rows) m.set(r[key], r); return [...m.values()]; };
function rowFilter(F, fields) {
  return x => (!F.status || String(x.status || '').toUpperCase() === F.status)
    && (!F.text || fields.some(f => String(x[f] ?? '').toLowerCase().includes(F.text)))
    && (!F.conv || (F.conv === 'with' ? x.conversions > 0 : !(x.conversions > 0)));
}

// ช่วงที่เลือกมีข้อมูลกี่วัน (ทั้งบัญชี ไม่ขึ้นกับตัวกรอง) เพื่อเตือนเมื่อเลือกช่วงยาวกว่าข้อมูลที่ดึงมา
async function coverage(table, from, to, where = '', args = []) {
  const dates = (await S(`SELECT DISTINCT date FROM ${table} WHERE date BETWEEN ? AND ? ${where} ORDER BY date`).all(from, to, ...args)).map(r => r.date);
  return { days: daysBetween(from, to), days_with_data: dates.length, first: dates[0] || null, last: dates.at(-1) || null, dates };
}
async function buildReport(q) {
  const s = settings();
  const customerId = cleanId(q.customer_id || '');
  const { from, to } = defaultPeriod(q);
  const days = daysBetween(from, to);
  let compare = null;
  const cmp = q.compare || 'previous';
  if (cmp === 'previous') compare = { from: addDays(from, -days), to: addDays(from, -1) };
  else if (/^\d{4}-\d{2}-\d{2},\d{4}-\d{2}-\d{2}$/.test(cmp)) { const [a, b] = cmp.split(','); compare = { from: a, to: b }; }

  const F = reportFilters(q);
  const agCampAll = Object.fromEntries((await S('SELECT DISTINCT ad_group_id, campaign_id FROM ad_group_daily').all()).map(r => [r.ad_group_id, r.campaign_id]));
  if (F.ad_group_id && !F.campaign_id) F.campaign_id = String(agCampAll[F.ad_group_id] || '');
  const campAll = await rowsIn('campaign_daily', customerId, from, to);
  const agAll = await rowsIn('ad_group_daily', customerId, from, to);
  // ตัวเลือกในเมนูกรอง มาจากข้อมูลทั้งหมดในช่วงนี้ (ไม่ถูกกรอง)
  const options = {
    campaigns: lastBy(campAll, 'campaign_id').map(r => ({ id: r.campaign_id, name: r.name || r.campaign_id, status: r.status || null })).sort((a, b) => String(a.name).localeCompare(String(b.name), 'th')),
    ad_groups: lastBy(agAll, 'ad_group_id').map(r => ({ id: r.ad_group_id, name: r.name || r.ad_group_id, campaign_id: r.campaign_id, status: r.status || null })).sort((a, b) => String(a.name).localeCompare(String(b.name), 'th')),
    statuses: [...new Set([...campAll, ...agAll].map(r => r.status).filter(Boolean))].sort(),
    match_types: [...new Set((await S('SELECT DISTINCT match_type FROM keyword_daily WHERE match_type IS NOT NULL').all()).map(r => r.match_type))].sort()
  };
  // ยอดรวม/กราฟตามขอบเขต: ทั้งบัญชี → campaign_daily · แคมเปญเดียว → campaign_daily ของแคมเปญนั้น · กลุ่มเดียว → ad_group_daily ของกลุ่มนั้น
  const scope = F.ad_group_id ? 'ad_group' : F.campaign_id ? 'campaign' : 'account';
  const scopeRows = async (a, b) => F.ad_group_id ? (await rowsIn('ad_group_daily', customerId, a, b)).filter(r => r.ad_group_id === F.ad_group_id)
    : (await rowsIn('campaign_daily', customerId, a, b)).filter(r => !F.campaign_id || r.campaign_id === F.campaign_id);
  const inScope = await scopeRows(from, to);
  const camp = campAll.filter(r => !F.campaign_id || r.campaign_id === F.campaign_id);
  const totals = sumMetrics(inScope);
  if (compare) {
    const prev = sumMetrics(await scopeRows(compare.from, compare.to));
    totals.previous = prev;
    totals.change_pct = {};
    for (const f of ['impressions', 'clicks', 'cost', 'conversions', 'conversions_value', 'ctr', 'cpa', 'roas']) totals.change_pct[f] = prev[f] === null ? null : pctChange(totals[f] ?? 0, prev[f]);
  }
  const daily = [...groupBy(inScope, r => r.date)].sort(([a], [b]) => a.localeCompare(b)).map(([date, rs]) => ({ date, ...sumMetrics(rs) }));

  const campaignsAll = [...groupBy(camp, r => r.customer_id + '|' + r.campaign_id)].map(([, rs]) => {
    const last = rs[rs.length - 1];
    const m = sumMetrics(rs);
    const avg = f => { const v = rs.filter(r => r[f] !== null && r[f] !== undefined); return v.length ? round(v.reduce((a, r) => a + num(r[f]), 0) / v.length, 4) : null; };
    const ex = pj(last.extra) || {};
    return { customer_id: last.customer_id, campaign_id: last.campaign_id, name: last.name, status: last.status, channel_type: last.channel_type, primary_status: ex.primary_status ?? null, bidding_strategy_type: ex.bidding_strategy_type ?? null, budget_resource: ex.budget_resource ?? null, budget_shared: Number(ex.budget_reference_count ?? 1) > 1 || ex.budget_explicitly_shared === true, daily_budget: last.daily_budget ?? null, days_with_data: rs.length, ...m,
      search_impr_share: avg('search_impr_share'), search_budget_lost_is: avg('search_budget_lost_is'), search_rank_lost_is: avg('search_rank_lost_is'), top_impr_pct: avg('top_impr_pct'), abs_top_impr_pct: avg('abs_top_impr_pct'), ...kpiStatus(m, s) };
  }).sort((a, b) => b.cost - a.cost);
  const campaigns = campaignsAll.filter(rowFilter(F, ['name', 'campaign_id']));
  const campName = Object.fromEntries(options.campaigns.map(c => [c.id, c.name]));

  const ag = agAll.filter(r => (!F.campaign_id || r.campaign_id === F.campaign_id) && (!F.ad_group_id || r.ad_group_id === F.ad_group_id));
  const adGroupsAll = [...groupBy(ag, r => r.customer_id + '|' + r.ad_group_id)].map(([, rs]) => {
    const last = rs[rs.length - 1]; const m = sumMetrics(rs);
    const avg = f => { const v = rs.filter(r => r[f] !== null && r[f] !== undefined); return v.length ? round(v.reduce((a, r) => a + num(r[f]), 0) / v.length, 4) : null; };
    return { ad_group_id: last.ad_group_id, campaign_id: last.campaign_id, campaign_name: campName[last.campaign_id] || null, name: last.name, status: last.status, ...m, top_impr_pct: avg('top_impr_pct'), abs_top_impr_pct: avg('abs_top_impr_pct'), ...kpiStatus(m, s) };
  }).sort((a, b) => b.cost - a.cost);
  const adGroups = adGroupsAll.filter(rowFilter(F, ['name', 'ad_group_id', 'campaign_name']));
  const agInfo = Object.fromEntries(options.ad_groups.map(a => [a.id, a]));

  const kw = (await rowsIn('keyword_daily', customerId, from, to)).filter(r => (!F.ad_group_id || r.ad_group_id === F.ad_group_id) && (!F.campaign_id || (r.campaign_id || agCampAll[r.ad_group_id]) === F.campaign_id));
  const keywordsAll = [...groupBy(kw, r => r.criterion_id + '|' + r.ad_group_id)].map(([, rs]) => {
    const last = rs[rs.length - 1]; const m = sumMetrics(rs);
    const ex = pj(last.extra) || {};
    return { criterion_id: last.criterion_id, ad_group_id: last.ad_group_id, ad_group_name: agInfo[last.ad_group_id]?.name || null, campaign_id: last.campaign_id || agCampAll[last.ad_group_id] || null, text: last.text, match_type: last.match_type, status: last.status || null, cpc_bid: ex.cpc_bid_micros !== undefined && ex.cpc_bid_micros !== null ? round(num(ex.cpc_bid_micros) / 1e6) : null, ...m, ...kpiStatus(m, s) };
  }).sort((a, b) => b.cost - a.cost);
  const keywords = keywordsAll.filter(x => rowFilter(F, ['text', 'criterion_id', 'ad_group_name'])(x) && (!F.match_type || String(x.match_type || '').toUpperCase() === F.match_type));

  const adRows = (await rowsIn('ad_daily', customerId, from, to)).filter(r => (!F.ad_group_id || r.ad_group_id === F.ad_group_id) && (!F.campaign_id || (r.campaign_id || agCampAll[r.ad_group_id]) === F.campaign_id));
  const adsAll = [...groupBy(adRows, r => r.ad_id + '|' + r.ad_group_id)].map(([, rs]) => {
    const last = rs[rs.length - 1]; const m = sumMetrics(rs);
    const ex = pj(last.extra) || {};
    return { ad_id: last.ad_id, ad_group_id: last.ad_group_id, ad_group_name: agInfo[last.ad_group_id]?.name || null, campaign_id: last.campaign_id || agCampAll[last.ad_group_id] || null, name: last.name, ad_type: last.ad_type, status: last.status || null, final_url: last.final_url || null,
      headlines: Array.isArray(ex.headlines) ? ex.headlines : null, descriptions: Array.isArray(ex.descriptions) ? ex.descriptions : null, ad_strength: ex.ad_strength || null, ...m, ...kpiStatus(m, s) };
  }).sort((a, b) => b.cost - a.cost);
  const ads = adsAll.filter(rowFilter(F, ['name', 'ad_id', 'ad_group_name']));

  // คำค้นทั้งหมด (คำที่คนพิมพ์จริง) เรียงตามค่าใช้จ่าย · ไม่มีสถานะในตัว จึงกรองแค่ข้อความและมี/ไม่มี conversion
  const st = await searchTerms({ customer_id: customerId, from, to, campaign_id: F.campaign_id, ad_group_id: F.ad_group_id, contains: F.text, sort: 'cost', limit: 500 });
  const stAll = st.search_terms.filter(x => !F.conv || (F.conv === 'with' ? x.conversions > 0 : !(x.conversions > 0))).map(x => ({ ...x, ad_group_name: agInfo[x.ad_group_id]?.name || null, campaign_name: campName[x.campaign_id] || null }));
  const wasted = (await searchTerms({ customer_id: customerId, from, to, campaign_id: F.campaign_id, ad_group_id: F.ad_group_id, contains: F.text, min_clicks: s.kpi.wasted_min_clicks, max_conversions: 0, sort: 'cost', limit: 50 })).search_terms;

  const findings = [];
  const on = id => (s.rules.find(r => r.id === id) || {}).enabled !== false;
  for (const c of campaigns) {
    if (on('budget_lost') && c.search_budget_lost_is !== null && c.search_budget_lost_is > s.kpi.budget_lost_is_max)
      findings.push({ rule: 'budget_lost', level: c.cpa_status === 'good' ? 'opportunity' : 'warn', entity: 'campaign', campaign_id: c.campaign_id, name: c.name, value: c.search_budget_lost_is, threshold: s.kpi.budget_lost_is_max, message: `${c.name} เสีย impression share เพราะงบ ${round(c.search_budget_lost_is * 100, 1)}% (เกณฑ์ ${s.kpi.budget_lost_is_max * 100}%)` });
    if (on('cpa_over_target') && (c.cpa_status === 'bad' || c.cpa_status === 'warn') && c.cost > 0)
      findings.push({ rule: 'cpa_over_target', level: c.cpa_status === 'bad' ? 'bad' : 'warn', entity: 'campaign', campaign_id: c.campaign_id, name: c.name, value: c.cpa, threshold: s.goal.target_cpa, message: c.cpa === null ? `${c.name} ใช้ ฿${c.cost} แต่ไม่มี conversion` : `${c.name} CPA ฿${c.cpa} สูงกว่าเป้า ฿${s.goal.target_cpa}` });
    if (on('low_ctr') && c.ctr_status === 'warn')
      findings.push({ rule: 'low_ctr', level: 'warn', entity: 'campaign', campaign_id: c.campaign_id, name: c.name, value: c.ctr, threshold: s.kpi.ctr_min, message: `${c.name} CTR ${round(c.ctr * 100, 2)}% ต่ำกว่าเกณฑ์ ${s.kpi.ctr_min * 100}%` });
  }
  if (on('keyword_no_conv')) for (const k of keywords.filter(k => k.conversions === 0 && k.cost >= s.kpi.wasted_min_cost).slice(0, 20))
    findings.push({ rule: 'keyword_no_conv', level: 'bad', entity: 'keyword', criterion_id: k.criterion_id, ad_group_id: k.ad_group_id, name: k.text, value: k.cost, threshold: s.kpi.wasted_min_cost, message: `คีย์เวิร์ด "${k.text}" ใช้ ฿${k.cost} คลิก ${k.clicks} ไม่มี conversion` });
  if (on('wasted_search_terms') && wasted.length) {
    const cost = round(wasted.reduce((a, w) => a + w.cost, 0));
    findings.push({ rule: 'wasted_search_terms', level: 'warn', entity: 'search_term', value: cost, count: wasted.length, message: `คำค้นหา ${wasted.length} คำ คลิก ≥ ${s.kpi.wasted_min_clicks} ไม่มี conversion รวม ฿${cost}` });
  }

  const accounts = await listAccounts();
  const account = accounts.find(a => cleanId(a.customer_id) === customerId) || (customerId ? null : accounts[0] || null);
  const fresh = await S("SELECT received_at FROM ingest_runs WHERE status = 'success' ORDER BY received_at DESC LIMIT 1").get();
  return { ok: true, account, period: { from, to, days }, compare, coverage: await coverage('campaign_daily', from, to, customerId ? 'AND customer_id = ?' : '', customerId ? [customerId] : []), goal: s.goal, benchmarks: s.kpi, rules: s.rules, totals, daily, campaigns, ad_groups: adGroups, keywords: keywords.slice(0, 200), ads: ads.slice(0, 200), search_terms: stAll.slice(0, 200), wasted_search_terms: wasted, rule_findings: findings, data_freshness: fresh?.received_at || null,
    scope, filters: F, options, row_counts: { campaigns: [campaigns.length, campaignsAll.length], ad_groups: [adGroups.length, adGroupsAll.length], keywords: [keywords.length, keywordsAll.length], ads: [ads.length, adsAll.length], search_terms: [F.conv ? stAll.length : st.total, st.total] } };
}

// มีข้อมูลตั้งแต่วันไหน · ดึงสำเร็จถึงวันไหน · ใช้เงินล่าสุดวันไหน (ใช้แยก "฿0" กับ "ยังไม่ได้ดึง")
async function spanOf(platform) {
  const [table, where] = platform === 'google' ? ['campaign_daily', '1 = 1'] : ['social_daily', 'platform = ?'], args = platform === 'google' ? [] : [platform];
  const r = await S(`SELECT MIN(date) AS first, MAX(CASE WHEN cost > 0 THEN date END) AS last_spend FROM ${table} WHERE ${where}`).get(...args);
  const run = await S("SELECT MAX(date_to) AS d FROM ingest_runs WHERE platform = ? AND status = 'success'").get(platform);
  return { first: r?.first || null, lastSpend: r?.last_spend || null, synced: run?.d || null };
}
async function searchTerms(q) {
  const customerId = cleanId(q.customer_id || '');
  const { from, to } = defaultPeriod(q);
  const agCamp = Object.fromEntries((await S('SELECT DISTINCT ad_group_id, campaign_id FROM ad_group_daily').all()).map(r => [r.ad_group_id, r.campaign_id]));
  const contains = q.contains ? String(q.contains).toLowerCase() : null;
  const rows = (await rowsIn('search_term_daily', customerId, from, to)).filter(r =>
    (!q.ad_group_id || r.ad_group_id === String(q.ad_group_id)) &&
    (!q.campaign_id || (r.campaign_id || agCamp[r.ad_group_id]) === String(q.campaign_id)) &&
    (!contains || String(r.search_term).toLowerCase().includes(contains)));
  let list = [...groupBy(rows, r => r.search_term + '|' + r.ad_group_id)].map(([, rs]) => {
    const f = rs[0];
    return { search_term: f.search_term, ad_group_id: f.ad_group_id || null, campaign_id: f.campaign_id || agCamp[f.ad_group_id] || null, ...sumMetrics(rs) };
  });
  if (q.min_clicks !== undefined && q.min_clicks !== '') list = list.filter(r => r.clicks >= num(q.min_clicks));
  if (q.max_conversions !== undefined && q.max_conversions !== '') list = list.filter(r => r.conversions <= num(q.max_conversions));
  const sort = ['cost', 'clicks', 'impressions', 'conversions'].includes(q.sort) ? q.sort : 'cost';
  list.sort((a, b) => b[sort] - a[sort]);
  const limit = Math.min(500, Math.max(1, num(q.limit) || 100));
  return { ok: true, period: { from, to }, total: list.length, search_terms: list.slice(0, limit) };
}

// Meta / TikTok: รูปแบบเดียวกับ buildReport · ขอบเขต = campaign_id, ad_group_id (= entity_id ของชุดโฆษณา) · กรองแถว = status, q, conv
const isActive = s => ['ACTIVE', 'ENABLE'].includes(String(s || '').toUpperCase());
const byName = (a, b) => String(a.name).localeCompare(String(b.name), 'th');
// สถานะแคมเปญ: มีชุดโฆษณาไหนเปิดอยู่ = ACTIVE ไม่งั้นใช้สถานะล่าสุดของชุดที่ใช้เงินมากสุด · sets = แถวรายวันแยกตามชุด
function socialStatus(sets) {
  if (sets.some(rs => isActive(rs.at(-1).status))) return 'ACTIVE';
  const cost = rs => rs.reduce((n, r) => n + num(r.cost), 0);
  return [...sets].sort((a, b) => cost(b) - cost(a))[0].at(-1).status || null;
}
// งบ/วันของแคมเปญ: งบระดับแคมเปญมาซ้ำในทุกชุด จึงนับครั้งเดียว (ค่าล่าสุด) · งบระดับชุด = รวมชุดที่เปิดอยู่ (ไม่มีชุดเปิด = รวมทุกชุด)
function socialBudget(sets) {
  const latest = sets.map(rs => rs.at(-1)).map(r => ({ ...r, level: pj(r.extra)?.budget_level }));
  const has = r => r.daily_budget !== null && r.daily_budget !== undefined;
  const camp = latest.filter(r => r.level === 'campaign' && has(r)).sort((a, b) => b.date.localeCompare(a.date))[0];
  if (camp) return camp.daily_budget;
  const adset = latest.filter(r => r.level === 'adset');
  const active = adset.filter(r => isActive(r.status));
  const use = (active.length ? active : adset).filter(has);
  return use.length ? round(use.reduce((n, r) => n + num(r.daily_budget), 0)) : null;
}
async function socialReport(platform, q) {
  const s = settings();
  const { from, to } = defaultPeriod(q);
  const days = daysBetween(from, to);
  const F = reportFilters(q);
  // ชุดโฆษณาที่เลือก (ชื่อ/แคมเปญล่าสุด) ใช้หาแคมเปญให้ และจับคู่โฆษณาของ Meta ด้วยชื่อชุด
  const entity = F.ad_group_id ? await S('SELECT name, campaign_id FROM social_daily WHERE platform = ? AND entity_id = ? ORDER BY date DESC LIMIT 1').get(platform, F.ad_group_id) : null;
  if (F.ad_group_id && !F.campaign_id) F.campaign_id = String(entity?.campaign_id || '');
  const inScope = r => (!F.campaign_id || r.campaign_id === F.campaign_id) && (!F.ad_group_id || r.entity_id === F.ad_group_id);
  const period = async (a, b) => S('SELECT * FROM social_daily WHERE platform = ? AND date BETWEEN ? AND ? ORDER BY date').all(platform, a, b);
  const all = await period(from, to);
  const setsOf = rs => [...groupBy(rs, r => r.customer_id + '|' + r.entity_id).values()];
  const campGroups = rs => [...groupBy(rs.filter(r => r.campaign_id), r => r.customer_id + '|' + r.campaign_id).values()];
  const campStatus = Object.fromEntries(campGroups(all).map(rs => [rs[0].campaign_id, socialStatus(setsOf(rs))]));
  const options = {
    campaigns: lastBy(all.filter(r => r.campaign_id), 'campaign_id').map(r => ({ id: r.campaign_id, name: r.campaign_name || r.campaign_id, status: campStatus[r.campaign_id] })).sort(byName),
    ad_groups: lastBy(all, 'entity_id').map(r => ({ id: r.entity_id, name: r.name || r.campaign_name || r.entity_id, campaign_id: r.campaign_id, status: r.status || null })).sort(byName),
    statuses: [...new Set(all.map(r => r.status).filter(Boolean))].sort()
  };
  const rows = all.filter(inScope);
  const compare = { from: addDays(from, -days), to: addDays(from, -1) };
  // คลิกลิงก์ (Meta) อยู่ใน extra · ไม่มีเลย = null ไม่ใช่ 0
  const withLinks = rs => { const x = sumMetrics(rs), l = rs.map(r => pj(r.extra)?.link_clicks).filter(v => v !== undefined && v !== null); return { ...x, ...meta.linkRates({ ...x, link_clicks: l.length ? l.reduce((a, v) => a + num(v), 0) : null }) }; };
  const reachOf = platform === 'meta' ? await meta.reachFor(S, from, to) : () => ({});
  const totals = withLinks(rows);
  const prev = withLinks((await period(compare.from, compare.to)).filter(inScope));
  // ช่วงก่อนหน้าเริ่มก่อนวันแรกที่มีข้อมูล = เทียบไม่ได้ (ไม่งั้นยอดจะดูพุ่งเกินจริง)
  const firstDate = (await S('SELECT MIN(date) AS d FROM social_daily WHERE platform = ?').get(platform))?.d;
  const prevFull = !!firstDate && firstDate <= compare.from;
  totals.previous = prev;
  totals.change_pct = {};
  for (const f of ['impressions', 'clicks', 'cost', 'conversions', 'conversions_value', 'ctr', 'cpc', 'cpa', 'cvr', 'roas', 'link_clicks', 'link_ctr', 'link_cpc', 'link_cvr']) totals.change_pct[f] = !prevFull || prev[f] === null ? null : pctChange(totals[f] ?? 0, prev[f]);
  const daily = [...groupBy(rows, r => r.date)].sort(([a], [b]) => a.localeCompare(b)).map(([date, rs]) => ({ date, ...sumMetrics(rs) }));

  // เป้า CPA แยกตามแพลตฟอร์ม ห้ามใช้เป้าของ Google เพราะ conversion คนละแบบ
  const goal = { target_cpa: num(s.goal?.[platform + '_target_cpa']) || null };
  const status = m => kpiStatus(m, { ...s, goal });
  const itemsAll = setsOf(rows).map(rs => {
    const last = rs[rs.length - 1]; const m = withLinks(rs), ex = pj(last.extra) || {};
    return { id: last.entity_id, account_id: last.customer_id, campaign_id: last.campaign_id, campaign_name: last.campaign_name, account_name: pj(last.extra)?.account_name || null, name: last.name || last.campaign_name, status: last.status, daily_budget: last.daily_budget ?? null, budget_level: ex.budget_level || null, optimization_goal: ex.optimization_goal || null, bid_strategy: ex.bid_strategy || null, destination_type: ex.destination_type || null, learning: ex.learning || null, audience: ex.audience || null, ...reachOf('adset', last.entity_id), ...m, ...status(m) };
  }).sort((a, b) => b.cost - a.cost);
  const items = itemsAll.filter(rowFilter(F, ['name', 'id', 'campaign_name', 'account_name', 'account_id']));
  const campaignsAll = campGroups(rows).map(rs => {
    const last = rs[rs.length - 1]; const m = withLinks(rs), ex = pj(last.extra) || {}; const sets = setsOf(rs);
    return { campaign_id: last.campaign_id, account_id: last.customer_id, account_name: pj(last.extra)?.account_name || null, name: last.campaign_name || last.campaign_id, status: socialStatus(sets), daily_budget: socialBudget(sets), budget_level: ex.budget_level || null, ad_sets: sets.length, objective: ex.objective || null, bid_strategy: ex.campaign_bid_strategy || ex.bid_strategy || null, ...reachOf('campaign', last.campaign_id), ...m, ...status(m) };
  }).sort((a, b) => b.cost - a.cost);
  const campaigns = campaignsAll.filter(rowFilter(F, ['name', 'campaign_id', 'account_name']));
  const accounts = [...groupBy(rows, r => r.customer_id)].map(([id, rs]) => ({ id, name: pj(rs[rs.length - 1].extra)?.account_name || id, synced_at: rs.reduce((m, r) => (r.updated_at > m ? r.updated_at : m), ''), ...withLinks(rs) })).sort((a, b) => b.cost - a.cost);
  const acts = {};
  for (const r of rows) for (const [t, v] of Object.entries(pj(r.extra)?.actions || {})) acts[t] = (acts[t] || 0) + num(v);
  const actions = Object.entries(acts).map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count).slice(0, 30);
  const last_sync = await S('SELECT status, error, rows_upserted, date_from, date_to, received_at FROM ingest_runs WHERE platform = ? ORDER BY received_at DESC LIMIT 1').get(platform) || null;
  let details = null, adCounts = null;
  if (platform === 'meta') {
    const { shown, total, ...d } = await meta.report(S, from, to, F, F.ad_group_id ? entity?.name ?? null : undefined);
    details = { ...d, coverage: kvGet('meta_coverage', null) }; adCounts = [shown, total];
  }

  const findings = [];
  const on = id => (s.rules.find(r => r.id === id) || {}).enabled !== false;
  const minCost = s.kpi.wasted_min_cost;
  if (on('social_no_result')) for (const i of items.filter(i => i.conversions === 0 && i.cost >= minCost).slice(0, 10))
    findings.push({ rule: 'social_no_result', level: 'bad', entity: 'ad_group', ad_group_id: i.id, campaign_id: i.campaign_id, name: i.name, value: i.cost, threshold: minCost, message: `ชุดโฆษณา "${i.name}" ใช้ ฿${i.cost} คลิก ${i.clicks} ไม่มีผลลัพธ์` });
  for (const c of campaigns) {
    if (on('social_cpa_high') && c.conversions >= 3 && totals.cpa !== null && c.cpa > 1.5 * totals.cpa)
      findings.push({ rule: 'social_cpa_high', level: 'warn', entity: 'campaign', campaign_id: c.campaign_id, name: c.name, value: c.cpa, threshold: round(1.5 * totals.cpa), message: `${c.name} ต้นทุนต่อผลลัพธ์ ฿${c.cpa} สูงกว่าค่าเฉลี่ย ฿${totals.cpa} เกิน 1.5 เท่า` });
    if (on('cpa_over_target') && (c.cpa_status === 'bad' || c.cpa_status === 'warn') && c.cost > 0)
      findings.push({ rule: 'cpa_over_target', level: c.cpa_status === 'bad' ? 'bad' : 'warn', entity: 'campaign', campaign_id: c.campaign_id, name: c.name, value: c.cpa, threshold: goal.target_cpa, message: c.cpa === null ? `${c.name} ใช้ ฿${c.cost} แต่ไม่มี conversion` : `${c.name} CPA ฿${c.cpa} สูงกว่าเป้า ฿${goal.target_cpa}` });
  }
  if (details && on('social_quality')) for (const ad of details.ads.filter(a => a.cost >= minCost && String(a.quality_ranking || '').startsWith('BELOW_AVERAGE')).slice(0, 5))
    findings.push({ rule: 'social_quality', level: 'warn', entity: 'ad', ad_id: ad.ad_id, campaign_id: ad.campaign_id, name: ad.name || ad.ad_id, value: ad.cost, threshold: minCost, message: `โฆษณา "${ad.name || ad.ad_id}" ใช้ ฿${round(ad.cost)} คุณภาพแย่สุด ${ad.quality_ranking.split('_').pop()}% เมื่อเทียบกับโฆษณาที่แย่งคนกลุ่มเดียวกัน` });
  // กลุ่มที่ไม่ได้ตั้งให้หาคนทักแชท: ราคาต่อแชทแพงเป็นปกติ อย่าเอาไปตัดสินว่าโฆษณาแย่
  const other = items.filter(i => i.optimization_goal && !/CONVERSATION|MESSAGING/.test(i.optimization_goal));
  if (platform === 'meta' && on('social_goal') && other.length) {
    const cost = round(other.reduce((a, i) => a + i.cost, 0));
    findings.push({ rule: 'social_goal', level: 'warn', entity: 'ad_group', value: 0, count: other.length, message: `${other.length} จาก ${items.length} กลุ่ม (฿${cost}) ไม่ได้ตั้งให้ Meta หาคนทักแชท ราคาต่อแชทจึงแพงเป็นปกติ ดูช่อง "หาคนแบบไหน" ในแท็บกลุ่มโฆษณา` });
  }
  const rank = f => ({ bad: 0, warn: 1 })[f.level] ?? 2;
  findings.sort((a, b) => rank(a) - rank(b) || num(b.value) - num(a.value));

  const scope = F.ad_group_id ? 'ad_group' : F.campaign_id ? 'campaign' : 'account';
  return { platform, details, period: { from, to }, last_sync, coverage: await coverage('social_daily', from, to, 'AND platform = ?', [platform]), scope, filters: F, options, goal, benchmarks: s.kpi, totals, daily, campaigns, accounts, actions, items, rule_findings: findings,
    row_counts: { items: [items.length, itemsAll.length], campaigns: [campaigns.length, campaignsAll.length], ...(adCounts ? { ads: adCounts } : {}) } };
}

// ---------- เปรียบเทียบ (แทนการวิเคราะห์) ----------
// วันฐาน (วันล่าสุดที่มีข้อมูล หรือ ?date=) เทียบกับค่าเฉลี่ยต่อวันของ 7 / 14 / 30 วันก่อนหน้า (ไม่รวมวันฐาน)
// ค่าเฉลี่ยหารด้วยจำนวนวันที่มีข้อมูลจริง ไม่ใช่จำนวนวันในช่วง (วันที่ยังไม่ได้ดึงจะไม่ดึงค่าเฉลี่ยลง)
// อัตราส่วน (CTR, CPC, CPA, ROAS) คิดจากผลรวมของช่วง ไม่ใช่เฉลี่ยของอัตราส่วนรายวัน
const CMP_METRICS = ['cost', 'impressions', 'clicks', 'conversions', 'conversions_value', 'ctr', 'cpc', 'cpa', 'roas'];
const COUNT_METRICS = ['cost', 'impressions', 'clicks', 'conversions', 'conversions_value'];
function defaultCompare() {
  return {
    windows: [7, 14, 30],
    alert_window: 7,                // ใช้ช่วงไหนตัดสินว่าผิดปกติ
    notify: 'important',                // every = แจ้งทุกครั้งที่มีข้อมูลใหม่ (mock) · important = แจ้งเฉพาะเมื่อมีเรื่องสำคัญ (Smartboss จริง) · off
    min_cost: 100,                  // ยอดต่ำกว่านี้ไม่เตือน (กันเตือนจากตัวเลขเล็ก)
    cost_up_pct: 50, cost_down_pct: 50, conv_drop_pct: 50, cpa_up_pct: 40, ctr_down_pct: 30,
    min_baseline_conv: 1, min_impressions: 200
  };
}
const compareSettings = () => ({ ...defaultCompare(), ...(settings().compare || {}) });
async function cmpSource(platform, customerId) {
  const social = platform === 'meta' || platform === 'tiktok';
  const table = social ? 'social_daily' : 'campaign_daily';
  const where = [social ? 'platform = ?' : '1 = 1', customerId ? 'customer_id = ?' : '1 = 1'].join(' AND ');
  const args = [...(social ? [platform] : []), ...(customerId ? [customerId] : [])];
  const rows = async (a, b) => (await S(`SELECT * FROM ${table} WHERE ${where} AND date BETWEEN ? AND ? ORDER BY date`).all(...args, a, b))
    .map(r => ({ ...r, _id: social ? r.campaign_id || r.entity_id : r.campaign_id, _name: social ? r.campaign_name || r.name : r.name }));
  const dates = (await S(`SELECT DISTINCT date FROM ${table} WHERE ${where} ORDER BY date DESC LIMIT 120`).all(...args)).map(r => r.date);
  return { rows, dates };
}
// ค่าเฉลี่ยต่อวันของช่วง baseline (ผลรวม ÷ วันที่มีข้อมูล) แล้วคิดอัตราส่วนจากผลรวม
function dailyAvg(rows) {
  const n = new Set(rows.map(r => r.date)).size;
  const t = sumMetrics(rows);
  if (!n) return { days_with_data: 0 };
  const avg = Object.fromEntries(COUNT_METRICS.map(f => [f, round(t[f] / n, 2)]));
  return { ...avg, ctr: t.ctr, cpc: t.cpc, cpa: t.cpa, cvr: t.cvr, roas: t.roas, days_with_data: n };
}
function changes(today, base) {
  return Object.fromEntries(CMP_METRICS.map(f => [f, base.days_with_data && base[f] !== null && base[f] !== undefined && today[f] !== null ? pctChange(today[f] ?? 0, base[f]) : null]));
}
function cmpAlerts(scopeName, today, base, cs, entity) {
  const out = [];
  if (!base.days_with_data) return out;
  const w = cs.alert_window, ch = changes(today, base);
  const add = (level, rule, message, metric) => out.push({ level, rule, entity, name: scopeName, metric, today: today[metric], baseline: base[metric], change_pct: ch[metric], window: w, message });
  const who = entity === 'account' ? 'ทั้งบัญชี' : `"${scopeName}"`;
  if (base.cost >= cs.min_cost && today.cost === 0) add('bad', 'spend_stopped', `${who} ไม่มีค่าใช้จ่ายเลย (เฉลี่ย ${w} วัน ${fmtMoney(base.cost)}/วัน) อาจถูกหยุดหรืองบหมด`, 'cost');
  else if (today.cost >= cs.min_cost && ch.cost !== null && ch.cost >= cs.cost_up_pct) add(ch.cost >= cs.cost_up_pct * 2 ? 'bad' : 'warn', 'cost_spike', `${who} ใช้เงิน ${fmtMoney(today.cost)} สูงกว่าเฉลี่ย ${w} วัน ${ch.cost}% (${fmtMoney(base.cost)}/วัน)`, 'cost');
  else if (base.cost >= cs.min_cost && ch.cost !== null && ch.cost <= -cs.cost_down_pct) add('warn', 'cost_drop', `${who} ใช้เงิน ${fmtMoney(today.cost)} ต่ำกว่าเฉลี่ย ${w} วัน ${Math.abs(ch.cost)}%`, 'cost');
  if (base.conversions >= cs.min_baseline_conv && today.cost > 0 && ch.conversions !== null && ch.conversions <= -cs.conv_drop_pct)
    add(today.conversions === 0 ? 'bad' : 'warn', 'conv_drop', `${who} ได้ ${round(today.conversions, 1)} conversion ลดลง ${Math.abs(ch.conversions)}% จากเฉลี่ย ${w} วัน (${round(base.conversions, 1)}/วัน)`, 'conversions');
  if (today.cost >= cs.min_cost && today.cpa !== null && base.cpa !== null && ch.cpa >= cs.cpa_up_pct)
    add('warn', 'cpa_up', `${who} CPA ${fmtMoney(today.cpa)} สูงกว่าเฉลี่ย ${w} วัน ${ch.cpa}% (${fmtMoney(base.cpa)})`, 'cpa');
  if (today.impressions >= cs.min_impressions && base.ctr && ch.ctr !== null && ch.ctr <= -cs.ctr_down_pct)
    add('warn', 'ctr_down', `${who} CTR ${round(today.ctr * 100, 2)}% ลดลง ${Math.abs(ch.ctr)}% จากเฉลี่ย ${w} วัน`, 'ctr');
  return out;
}
async function buildCompare(q) {
  const cs = compareSettings();
  const platform = ['google', 'meta', 'tiktok'].includes(q.platform) ? q.platform : 'google';
  const customerId = cleanId(q.customer_id || '');
  const src = await cmpSource(platform, customerId);
  const latest = src.dates[0] || null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(q.date || '') ? q.date : latest;
  const empty = { ok: true, platform, customer_id: customerId || null, date: null, latest_date: latest, available_dates: src.dates, windows: [], totals: null, campaigns: [], alerts: [], daily: [], settings: cs };
  if (!date) return empty;
  const maxW = Math.max(...cs.windows);
  const all = await src.rows(addDays(date, -maxW), date);
  const todayRows = all.filter(r => r.date === date);
  const today = sumMetrics(todayRows);
  const windows = cs.windows.map(n => {
    const from = addDays(date, -n), to = addDays(date, -1);
    const base = dailyAvg(all.filter(r => r.date >= from && r.date <= to));
    return { days: n, from, to, days_with_data: base.days_with_data, avg: base, change_pct: changes(today, base) };
  });
  const wantW = Number(q.window);
  const alertW = windows.find(w => w.days === (cs.windows.includes(wantW) ? wantW : cs.alert_window)) || windows[0];
  const csA = { ...cs, alert_window: alertW.days };
  const alerts = cmpAlerts('ทั้งบัญชี', today, alertW.avg, csA, 'account');
  // แคมเปญ: ทุกแคมเปญที่มียอดในวันฐานหรือในช่วง baseline ยาวสุด
  const byCamp = groupBy(all, r => r._id);
  const campaigns = [...byCamp].map(([id, rs]) => {
    const last = rs[rs.length - 1];
    const t = sumMetrics(rs.filter(r => r.date === date));
    const ws = windows.map(w => { const b = dailyAvg(rs.filter(r => r.date >= w.from && r.date <= w.to)); return { days: w.days, avg: b, change_pct: changes(t, b) }; });
    const aw = ws.find(w => w.days === alertW.days);
    const al = cmpAlerts(last._name || id, t, aw.avg, csA, 'campaign').map(a => ({ ...a, campaign_id: id }));
    alerts.push(...al);
    return { campaign_id: id, name: last._name || id, status: last.status || null, today: t, windows: ws, alert_level: al.some(a => a.level === 'bad') ? 'bad' : al.length ? 'warn' : null };
  }).sort((a, b) => b.today.cost - a.today.cost || b.windows.at(-1).avg.cost - a.windows.at(-1).avg.cost);
  alerts.sort((a, b) => (a.level === 'bad' ? 0 : 1) - (b.level === 'bad' ? 0 : 1));
  const daily = [...groupBy(all, r => r.date)].sort(([a], [b]) => a.localeCompare(b)).map(([d, rs]) => ({ date: d, ...sumMetrics(rs) }));
  return { ...empty, date, totals: today, windows, campaigns, alerts, daily, alert_window: alertW.days };
}

// ข้อความแจ้งเตือนในแชทหลังได้ข้อมูลใหม่ · important = มีอย่างน้อย 1 เรื่องระดับ bad/warn
const signedPct = v => v === null || v === undefined ? '-' : (v > 0 ? '+' : '') + v + '%';
const PLATFORM_TH = { google: 'Google Ads', meta: 'Meta', tiktok: 'TikTok' };
function compareMessage(c) {
  const t = c.totals, w = c.windows;
  const line = (label, f, val) => `${label} ${val} (${w.map(x => `${x.days}ว ${signedPct(x.change_pct[f])}`).join(' · ')})`;
  const head = `📊 ข้อมูล ${PLATFORM_TH[c.platform]} ใหม่ · ${c.date}${c.customer_id ? ' · บัญชี ' + c.customer_id : ''}`;
  const body = [
    line('ค่าใช้จ่าย', 'cost', fmtMoney(t.cost)),
    line('Conversions', 'conversions', round(t.conversions, 1)),
    line('CPA', 'cpa', fmtMoney(t.cpa)),
    line('คลิก', 'clicks', t.clicks.toLocaleString('en-US'))
  ];
  const tail = c.alerts.length
    ? [`⚠️ เรื่องที่ควรดู ${c.alerts.length} ข้อ (เทียบเฉลี่ย ${c.alert_window} วัน)`, ...c.alerts.slice(0, 5).map(a => `${a.level === 'bad' ? '🔴' : '🟡'} ${a.message}`), ...(c.alerts.length > 5 ? [`…และอีก ${c.alerts.length - 5} ข้อ`] : [])]
    : ['✅ ไม่มีอะไรผิดปกติ'];
  return [head, 'เทียบค่าเฉลี่ยต่อวันของ 7 / 14 / 30 วันก่อนหน้า', ...body, '', ...tail, 'ดูรายละเอียดที่หน้า "ภาพรวม"'].join('\n');
}
async function notifyAfterIngest(body, status) {
  const cs = compareSettings();
  if (cs.notify === 'off') return null;
  const platform = body.platform || 'google';
  if (status === 'failed') return (await postMessage({ from: 'bot', kind: 'alert', text: `⚠️ ดึงข้อมูล ${PLATFORM_TH[platform] || platform} ไม่สำเร็จ${body.error ? ': ' + String(body.error).slice(0, 300) : ''}` })).message_id;
  const c = await buildCompare({ platform, customer_id: body.customer_id || body.account_id || '' });
  if (!c.date) return null;
  // ดึงถึงวันใหม่กว่าวันที่ใช้เงินล่าสุด = โฆษณาหยุดอยู่ (ไม่ใช่ "ข้อมูลใหม่" ของวันเก่า) · เรื่องเดิม / วันเดิม บอกครั้งเดียว
  const spent = c.daily.filter(d => d.cost > 0).at(-1), to = /^\d{4}-\d{2}-\d{2}$/.test(body.to || '') && body.to > c.date ? body.to : c.date;
  const stopped = !!spent && to > spent.date;
  // หยุดมานานจนช่วงเทียบไม่มียอดเลย = เคยบอกไปแล้ว
  if (!spent && c.daily.length) return null;
  if (!stopped && cs.notify === 'important' && !c.alerts.length) return null;
  const key = `notified:${platform}:${c.customer_id || ''}`, mark = stopped ? 'stopped:' + spent.date : 'day:' + c.date;
  if (kvGet(key, null) === mark) return null;
  const text = stopped ? `⏸️ ${PLATFORM_TH[platform]} ไม่มีการใช้เงินตั้งแต่ ${addDays(spent.date, 1)} (ดึงข้อมูลถึง ${to} แล้ว) · วันล่าสุดที่ใช้เงินคือ ${spent.date} ใช้ไป ${fmtMoney(spent.cost)}\nถ้าไม่ได้ตั้งใจหยุด ให้เช็กสถานะแคมเปญ งบ และการชำระเงิน` : compareMessage(c);
  const id = (await postMessage({ from: 'bot', kind: stopped ? 'alert' : 'compare', text })).message_id;
  kvSet(key, mark);
  return id;
}

// ผลหลังปรับ: 7 วันก่อน เทียบ 7 วันหลังวันที่ปรับ (ไม่นับวันที่ปรับ) คิดเองเมื่อดึงข้อมูลครบแล้ว ครั้งเดียวต่อคำขอ
const MEASURE_DAYS = 7;
async function measureApplied(body) {
  const platform = body.platform || 'google', cid = cleanId(body.customer_id || body.account_id || ''), to = body.to || '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(to)) return;
  for (const row of await S("SELECT data FROM proposals WHERE status = 'applied' AND platform = ?").all(platform)) {
    const p = loadProposal(row);
    if ((cid && p.customer_id !== cid) || !p.executed_at || (p.measurement || []).some(m => m.days === MEASURE_DAYS)) continue;
    const day = bkkDate(new Date(p.executed_at));
    if (addDays(day, MEASURE_DAYS) > to) continue;
    // Meta ระดับชุดวัดที่ชุด นอกนั้นวัดที่แคมเปญ
    const social = platform !== 'google', set = social && ['adset', 'adgroup'].includes(p.target_level);
    const table = social ? 'social_daily' : 'campaign_daily', id = String(set ? p.target_id : p.campaign_id || '');
    if (!id) continue;
    const where = `customer_id = ? AND ${set ? 'entity_id' : 'campaign_id'} = ?${social ? ' AND platform = ?' : ''}`, args = [p.customer_id, id, ...(social ? [platform] : [])];
    const sum = async (a, b) => sumMetrics(await S(`SELECT * FROM ${table} WHERE ${where} AND date BETWEEN ? AND ?`).all(...args, a, b));
    const before = await sum(addDays(day, -MEASURE_DAYS), addDays(day, -1)), after = await sum(addDays(day, 1), addDays(day, MEASURE_DAYS));
    const first = (await spanOf(platform)).first, unit = platform === 'meta' ? 'คนทักแชท' : 'conversion';
    const summary = [`ใช้เงิน ${fmtMoney(before.cost)} → ${fmtMoney(after.cost)}`, `${unit} ${round(before.conversions, 1)} → ${round(after.conversions, 1)}`, `ต้นทุนต่อ ${unit} ${fmtMoney(before.cpa)} → ${fmtMoney(after.cpa)}`].join(' · ')
      + (first && first > addDays(day, -MEASURE_DAYS) ? ` (ข้อมูลก่อนปรับไม่ครบ ${MEASURE_DAYS} วัน เริ่มมี ${first})` : '');
    const seen = p.updated_at;
    (p.measurement = p.measurement || []).push({ days: MEASURE_DAYS, date: bkkDate(), summary, metrics: { before, after }, at: nowIso() });
    p.updated_at = nowIso(); history(p, 'measured', 'ระบบ', `${MEASURE_DAYS} วัน`);
    if ((await S('UPDATE proposals SET updated_at = ?, data = ? WHERE id = ? AND updated_at = ?').run(p.updated_at, JSON.stringify(p), p.id, seen)).changes !== 1) continue;
    if (compareSettings().notify !== 'off') await postMessage({ from: 'bot', reply_to_message_id: p.chat_message_id, text: `📏 ผลหลังปรับ ${MEASURE_DAYS} วัน ${p.code} · ${p.campaign_name || id}\n${summary}\nเทียบ ${MEASURE_DAYS} วันก่อนกับหลังวันที่ปรับ (ระดับ${set ? 'ชุดโฆษณา' : 'แคมเปญ'}) อาจมีเรื่องอื่นมีผลด้วย` });
  }
}

async function listAccounts() {
  return (await S('SELECT * FROM accounts ORDER BY customer_id').all()).map(r => ({ ...(pj(r.extra) || {}), customer_id: r.customer_id, name: r.name, currency_code: r.currency_code, time_zone: r.time_zone }));
}

// ---------- analyses (ผลวิเคราะห์จาก n8n · ข้อเสนอเพิ่มจากเอกสาร Smartboss) ----------
const analysisRow = r => ({ ...JSON.parse(r.data), id: r.id, created_at: r.created_at });
async function saveAnalysis(b) {
  if (!b || typeof b !== 'object') return fail(400, 'body ต้องเป็น object');
  if (!b.skill) return fail(400, 'ต้องส่ง skill (ชื่อวิธีวิเคราะห์)');
  if (!b.customer_id) return fail(400, 'ต้องส่ง customer_id');
  if (!b.period || !/^\d{4}-\d{2}-\d{2}$/.test(b.period.from || '') || !/^\d{4}-\d{2}-\d{2}$/.test(b.period.to || '')) return fail(400, 'ต้องส่ง period.from และ period.to (YYYY-MM-DD)');
  if (!Array.isArray(b.platforms) || !b.platforms.length) return fail(400, 'ต้องส่ง platforms อย่างน้อย 1 ตัว');
  const raw = JSON.stringify(b);
  if (raw.length > 5 * 1024 * 1024) return fail(400, 'ผลวิเคราะห์ใหญ่เกิน 5 MB');
  const id = 'ana_' + nextSeq('analysis');
  const at = nowIso();
  await S('INSERT INTO analyses (id, customer_id, platforms, skill, skill_version, status, primary_kpi, period_from, period_to, compare_from, compare_to, data, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, cleanId(b.customer_id), b.platforms.join(','), String(b.skill), b.skill_version ? String(b.skill_version) : null, b.status ? String(b.status) : null, b.primary_kpi ? String(b.primary_kpi) : null, b.period.from, b.period.to, b.compare?.from || null, b.compare?.to || null, raw, at);
  return ok({ id, created_at: at });
}
async function listAnalyses(q) {
  const where = [], args = [];
  if (q.customer_id) { where.push('customer_id = ?'); args.push(cleanId(q.customer_id)); }
  if (q.skill) { where.push('skill = ?'); args.push(q.skill); }
  const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const limit = Math.min(100, Math.max(1, num(q.limit) || 20));
  const rows = await S('SELECT id, customer_id, platforms, skill, skill_version, status, primary_kpi, period_from, period_to, compare_from, compare_to, created_at' + (q.full ? ', data' : '') + ' FROM analyses' + w + ' ORDER BY created_at DESC LIMIT ?').all(...args, limit);
  return ok({ analyses: rows.map(r => q.full ? analysisRow(r) : { ...r, platforms: r.platforms ? r.platforms.split(',') : [] }) });
}

// ---------- proposals ----------
const loadProposal = row => (row ? JSON.parse(row.data) : null);
async function saveProposal(p) {
  await S(`INSERT INTO proposals (id, code, status, type, platform, customer_id, target_key, created_at, updated_at, expires_at, data) VALUES (?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at, data = excluded.data`)
    .run(p.id, p.code, p.status, p.type, p.platform, p.customer_id, p.target_key, p.created_at, p.updated_at, p.expires_at, JSON.stringify(p));
}
function history(p, action, by, note) { (p.history = p.history || []).push({ at: nowIso(), action, by, note: note || null }); }
async function findProposal(id) { return loadProposal(await S('SELECT data FROM proposals WHERE id = ? OR code = ?').get(id, id)); }
// เปลี่ยนสถานะเฉพาะเมื่อยังเป็นสถานะเดิม (มีคนกด / n8n จองไปพอดี = ไม่ทับ)
async function moveProposal(p, from) {
  return (await S('UPDATE proposals SET status = ?, updated_at = ?, data = ? WHERE id = ? AND status = ?').run(p.status, p.updated_at, JSON.stringify(p), p.id, from)).changes === 1;
}
const EXECUTE_TIMEOUT_MIN = 30;
const RESEND_MIN = [5, 30, 120, 360, 720]; // นาทีหลังกดอนุมัติ
// คำขอที่ไม่มีใครทำต่อต้องจบเอง ไม่งั้นค้างและกันไม่ให้สร้างคำขอแบบเดียวกันอีก
//   pending เกินเวลา → expired · approved แต่ n8n ไม่มารับ → expired · executing แล้วเงียบ → failed (ไม่รู้ผล)
async function expireOld() {
  for (const row of await S("SELECT data FROM proposals WHERE status = 'pending' AND expires_at < ?").all(nowIso())) {
    const p = loadProposal(row);
    p.status = 'expired'; p.updated_at = nowIso(); history(p, 'expired', 'ระบบ');
    await moveProposal(p, 'pending');
  }
  const ago = min => new Date(Date.now() - min * 6e4).toISOString();
  const hours = num(settings().policy.proposal_expiry_hours) || 24;
  for (const row of await S("SELECT data FROM proposals WHERE status = 'approved' AND updated_at < ?").all(ago(hours * 60))) {
    const p = loadProposal(row);
    p.status = 'expired'; p.updated_at = nowIso(); p.error = `อนุมัติแล้วแต่ n8n ไม่มารับไปทำภายใน ${hours} ชม. ไม่มีอะไรเปลี่ยน`; history(p, 'expired', 'ระบบ', p.error);
    if (await moveProposal(p, 'approved')) await postMessage({ from: 'bot', reply_to_message_id: p.chat_message_id, text: `⚠️ หมดอายุ ${p.code}\n${p.error}` });
  }
  for (const row of await S("SELECT data FROM proposals WHERE status = 'executing' AND updated_at < ?").all(ago(EXECUTE_TIMEOUT_MIN))) {
    const p = loadProposal(row), where = PLATFORM_TH[p.platform] || p.platform;
    p.status = 'failed'; p.timed_out = true; p.updated_at = nowIso(); p.error = `n8n ไม่ส่งผลกลับใน ${EXECUTE_TIMEOUT_MIN} นาที จึงไม่รู้ว่าแก้ไปแล้วหรือยัง ให้เช็กใน ${where} ก่อนทำอะไรต่อ`; history(p, 'failed', 'ระบบ', p.error);
    if (await moveProposal(p, 'executing')) await postMessage({ from: 'bot', reply_to_message_id: p.chat_message_id, mention_user_ids: p.decided_by ? [p.decided_by] : [], text: `⚠️ ไม่ได้ผลกลับ ${p.code}\n${p.error}` });
  }
}
const approvedEvent = p => ({ id: p.id, code: p.code, type: p.type, customer_id: p.customer_id });
// n8n ล่มหรือเปิด kill_switch ตอนกดอนุมัติ → ส่งซ้ำตามรอบ · ส่งซ้ำได้ปลอดภัยเพราะ /claim ให้จองได้ครั้งเดียว
let resending = false;
async function resendApproved() {
  if (resending) return;
  resending = true;
  try {
    await expireOld();
    for (const row of await S("SELECT data FROM proposals WHERE status = 'approved'").all()) {
      const p = loadProposal(row), min = (Date.now() - Date.parse(p.decided_at)) / 6e4;
      const due = RESEND_MIN.filter(m => m <= min).length;
      if (!(due > (p.resends || 0))) continue;
      p.resends = due; // ข้ามรอบที่เลยมาแล้ว (เช่นเว็บเพิ่งตื่น) ส่งครั้งเดียว
      if (await moveProposal(p, 'approved')) await sendWebhook('proposal.approved', approvedEvent(p));
    }
  } finally { resending = false; }
}
function targetKey(b) {
  return [b.type, cleanId(b.customer_id || b.account_id), b.campaign_id || '', b.ad_group_id || '', b.target_id || '', b.adset_id || '', b.adgroup_id || ''].join('|');
}

// ชนิดคำขอของ Meta / TikTok ตาม docs/meta-ads-api-contract.md และ docs/tiktok-ads-api-contract.md ข้อ 3
const SOCIAL_TYPES = {
  meta_set_adset_budget: { level: 'adset' },
  meta_set_campaign_budget: { level: 'campaign' },
  meta_pause_adset: { level: 'adset', status: ['ACTIVE', 'PAUSED'] },
  meta_pause_ad: { level: 'ad', status: ['ACTIVE', 'PAUSED'] },
  tiktok_set_adgroup_budget: { level: 'adgroup' },
  tiktok_set_campaign_budget: { level: 'campaign' },
  tiktok_pause_adgroup: { level: 'adgroup', status: ['ENABLE', 'DISABLE'] }
};
const isId = v => /^\d+$/.test(String(v ?? ''));
const posNum = v => typeof v === 'number' && Number.isFinite(v) && v > 0;
function validateSocial(b, platform) {
  const spec = SOCIAL_TYPES[b.type];
  if (!spec) return `ไม่รู้จักชนิด ${b.type} (${platform} รองรับ ${Object.keys(SOCIAL_TYPES).filter(t => t.startsWith(platform + '_')).join(', ')})`;
  if (b.platform !== undefined && b.platform !== platform) return `platform ต้องเป็น ${platform} สำหรับชนิด ${b.type}`;
  if (b.customer_id && b.account_id && cleanId(b.customer_id) !== cleanId(b.account_id)) return 'customer_id กับ account_id ต้องเป็นบัญชีเดียวกัน';
  if (b.target_level !== spec.level) return `target_level ต้องเป็น ${spec.level}`;
  if (!isId(b.target_id)) return 'target_id ต้องเป็นตัวเลข id ของ ' + spec.level;
  if (!isId(b.campaign_id)) return 'campaign_id ต้องเป็นตัวเลข';
  if (spec.level === 'campaign' && String(b.target_id) !== String(b.campaign_id)) return 'คำขอระดับแคมเปญ target_id ต้องเท่ากับ campaign_id';
  const keys = o => Object.keys(o && typeof o === 'object' ? o : {}).sort().join(',');
  if (spec.status) {
    if (keys(b.before) !== 'status' || b.before.status !== spec.status[0]) return `before ต้องเป็น { status: "${spec.status[0]}" }`;
    if (keys(b.proposed) !== 'status' || b.proposed.status !== spec.status[1]) return `proposed ต้องเป็น { status: "${spec.status[1]}" }`;
  } else {
    if (keys(b.before) !== 'amount' || !posNum(b.before.amount)) return 'before ต้องเป็น { amount: ตัวเลข > 0 } (หน่วยเงิน)';
    if (keys(b.proposed) !== 'amount' || !posNum(b.proposed.amount)) return 'proposed ต้องเป็น { amount: ตัวเลข > 0 } (หน่วยเงิน)';
  }
  return null;
}

function validateProposal(b) {
  const bad = check('proposal', b);
  if (bad) return bad;
  const pol = settings().policy;
  if (!b.type) return 'ต้องส่ง type';
  if (!b.customer_id && !b.account_id) return 'ต้องส่ง customer_id';
  const social = /^meta_/.test(b.type) ? 'meta' : /^tiktok_/.test(b.type) ? 'tiktok' : null;
  if (social) { if (!pol['allow_' + social]) return `ยังไม่เปิดคำขอปรับของ ${social}`; }
  else if (!pol.allowed_types.includes(b.type)) return `ชนิด ${b.type} ไม่ได้เปิดในนโยบาย (allowed_types)`;
  if (!b.reason) return 'ต้องส่ง reason';
  if (social) { const e = validateSocial(b, social); if (e) return e; }
  switch (b.type) {
    case 'add_keywords': {
      const kws = b.proposed?.keywords;
      if (!b.ad_group_id) return 'ต้องส่ง ad_group_id (กลุ่มที่จะเพิ่มคีย์เวิร์ด)';
      if (!Array.isArray(kws) || kws.length < 1 || kws.length > 20) return 'proposed.keywords ต้องมี 1–20 คำ';
      break;
    }
    case 'add_negative_keywords': {
      const kws = b.proposed?.keywords;
      if (!b.ad_group_id && !b.campaign_id) return 'ต้องส่ง ad_group_id หรือ campaign_id';
      if (!Array.isArray(kws) || kws.length < 1 || kws.length > 200) return 'proposed.keywords ต้องมี 1–200 คำ';
      break;
    }
    case 'pause_keyword': case 'enable_keyword':
      if (!b.target_id || !b.ad_group_id) return 'ต้องส่ง target_id และ ad_group_id'; break;
    case 'pause_ad_group': case 'enable_ad_group':
      if (!b.ad_group_id) return 'ต้องส่ง ad_group_id'; break;
    case 'pause_campaign':
      if (!b.campaign_id) return 'ต้องส่ง campaign_id'; break;
    case 'pause_ad':
      if (!b.target_id || !b.ad_group_id) return 'ต้องส่ง target_id (ad id) และ ad_group_id'; break;
    case 'set_campaign_budget':
      if (!b.campaign_id) return 'ต้องส่ง campaign_id';
      if (b.before?.amount === undefined || b.proposed?.amount === undefined) return 'ต้องส่ง before.amount และ proposed.amount (หน่วยเงิน)';
      break;
    case 'set_keyword_bid':
      if (!b.target_id || !b.ad_group_id) return 'ต้องส่ง target_id และ ad_group_id';
      if (b.before?.cpc_bid === undefined || b.proposed?.cpc_bid === undefined) return 'ต้องส่ง before.cpc_bid และ proposed.cpc_bid';
      break;
  }
  return changeCheck(b.before, b.proposed);
}
function changeCheck(before, proposed) {
  const max = num(settings().policy.max_change_pct);
  for (const k of ['amount', 'cpc_bid', 'daily_budget', 'budget', 'target_cpa', 'target_roas']) {
    if (before && proposed && before[k] !== undefined && proposed[k] !== undefined) {
      const b = num(before[k]), p = num(proposed[k]);
      if (b <= 0 && p > 0) return `${k} เดิมเป็น 0 คิดเปอร์เซ็นต์ไม่ได้`;
      if (p <= 0) return `${k} ต้องมากกว่า 0`;
      const pct = Math.abs(p - b) / b * 100;
      if (pct > max + 1e-9) return `เปลี่ยน ${k} ${round(pct, 1)}% เกินเพดาน ${max}% ของบริษัท`;
    }
  }
  return null;
}

async function createProposal(b) {
  await expireOld();
  const err = validateProposal(b);
  if (err) return fail(400, err);
  const key = targetKey(b);
  // เพิ่มคำ: ที่เดียวกันมีหลายใบได้ถ้าคนละคำ · ชนิดอื่น: ที่เดียวกันได้ใบเดียว
  const words = x => (x.proposed?.keywords || []).map(k => (typeof k === 'string' ? k : k.text || '').trim().toLowerCase());
  const mine = /^add_(negative_)?keywords$/.test(b.type) ? new Set(words(b)) : null;
  const dup = (await S("SELECT data FROM proposals WHERE target_key = ? AND status IN ('pending','approved','executing')").all(key)).map(loadProposal).find(p => !mine || words(p).some(w => mine.has(w)));
  if (dup) return fail(409, `มีคำขอแบบเดียวกันค้างอยู่ (${dup.code})`, { existing_id: dup.id });
  const n = nextSeq('proposal');
  const p = {
    ...b,
    id: 'prop_' + crypto.randomBytes(6).toString('hex'),
    code: `ADS-${new Date().getFullYear() + 543}-${String(n).padStart(4, '0')}`,
    platform: b.platform || (/^meta_/.test(b.type) ? 'meta' : /^tiktok_/.test(b.type) ? 'tiktok' : 'google'),
    customer_id: cleanId(b.customer_id || b.account_id),
    source: b.source || 'ai',
    target_key: key,
    approved: null, decided_by: null, decided_by_name: null, decided_at: null, decision_note: null, edited_by_approver: false,
    result: null, error: null, measurement: [],
    created_at: nowIso(), updated_at: nowIso(),
    expires_at: new Date(Date.now() + num(settings().policy.proposal_expiry_hours) * 3600e3).toISOString()
  };
  p.status = 'pending';
  history(p, 'created', p.source === 'command' ? (memberName(b.requested_by_user_id) || 'คนสั่งบอท') : 'AI (n8n)');
  const msg = await postMessage({ from: 'bot', kind: 'card', proposal_id: p.id, text: cardText(p), mention_user_ids: b.requested_by_user_id ? [b.requested_by_user_id] : [] });
  p.chat_message_id = msg.message_id;
  await saveProposal(p);
  return ok({ id: p.id, code: p.code, status: p.status, expires_at: p.expires_at, group_members: group().members.length });
}

// หน้ารายละเอียดของคำขอ Meta: รูปแบบเดียวกับของ Google (ชุดโฆษณา = ad_group) เพื่อใช้หน้าเดียวกัน
// conversions = คนเริ่มแชท · clicks = คลิกลิงก์ (ไม่รวมกดไลก์) ให้ตรงกับตัวเลขที่ AI ใช้
async function metaContext(prop) {
  const m = (prop.evidence || []).map(e => String(e.value).match(/(\d{4}-\d{2}-\d{2}) ถึง (\d{4}-\d{2}-\d{2})/)).find(Boolean);
  const to = m ? m[2] : addDays(String(prop.created_at).slice(0, 10), -1), from = m ? m[1] : addDays(to, -29);
  const rep = await socialReport('meta', { from, to });
  const latest = (await S("SELECT MAX(date) AS d FROM social_daily WHERE platform = 'meta' AND customer_id = ?").get(prop.customer_id))?.d || to, chartTo = latest > to ? latest : to;
  const view = x => ({ ...x, clicks: x.link_clicks ?? null, ctr: x.link_ctr ?? null, cpc: x.link_cpc ?? null, cvr: x.link_cvr ?? null });
  const setId = String(prop.ad_group_id || (prop.target_level === 'adset' ? prop.target_id : '') || ''), cid = String(prop.campaign_id || '');
  const camp = rep.campaigns.find(c => c.campaign_id === cid), sets = rep.items.filter(i => i.campaign_id === cid).map(i => ({ ...view(i), ad_group_id: i.id }));
  const adGroup = sets.find(s => s.id === setId) || null;
  const ads = rep.details.ads.filter(a => a.campaign_id === cid && (!adGroup || a.adset_name === adGroup.name)).map(a => ({ ...view(a), ad_group_id: adGroup?.id || null, ad_group_name: a.adset_name }));
  const rows = await S("SELECT * FROM social_daily WHERE platform = 'meta' AND campaign_id = ? AND date BETWEEN ? AND ? ORDER BY date").all(cid, from, chartTo);
  const daily = rs => [...groupBy(rs, r => r.date)].map(([date, x]) => ({ date, ...sumMetrics(x) }));
  const acct = rep.accounts.find(a => a.id === prop.customer_id);
  return { proposal: publicProposal(prop), period: { from, to, latest: chartTo }, account_totals: acct ? view(acct) : null, last_sync: rep.last_sync,
    campaign: camp ? view(camp) : null, campaign_daily: daily(rows), coverage: await coverage('social_daily', from, to, "AND platform = 'meta' AND campaign_id = ?", [cid]),
    keyword: null, keyword_daily: [], search_terms: [], campaign_keywords: [],
    ad: prop.type === 'meta_pause_ad' ? ads.find(a => a.ad_id === String(prop.target_id)) || null : null, ad_daily: [],
    ad_group: adGroup, ad_group_daily: adGroup ? daily(rows.filter(r => r.entity_id === setId)) : [], ad_group_ads: adGroup ? ads : [], campaign_ads: ads, campaign_ad_groups: sets };
}

async function proposalContext(id) {
  const prop = await findProposal(id);
  if (!prop) { const e = new Error('ไม่พบคำขอ'); e.status = 404; throw e; }
  if (prop.platform === 'meta') return metaContext(prop);
  const cid = cleanId(prop.customer_id || '');
  // ช่วงที่ AI ใช้ (จาก evidence "ช่วงข้อมูล") ถ้าไม่มีใช้ 30 วันเต็มก่อนวันที่สร้างคำขอ
  const m = (prop.evidence || []).map(e => String(e.value).match(/(\d{4}-\d{2}-\d{2}) ถึง (\d{4}-\d{2}-\d{2})/)).find(Boolean);
  const to = m ? m[2] : addDays(String(prop.created_at).slice(0, 10), -1), from = m ? m[1] : addDays(to, -29);
  const latest = (await S('SELECT MAX(date) AS d FROM campaign_daily' + (cid ? ' WHERE customer_id = ?' : '')).get(...(cid ? [cid] : []))).d || to;
  const chartTo = latest > to ? latest : to;
  const base = { customer_id: cid, campaign_id: prop.campaign_id || '' };
  const rep = prop.campaign_id ? await buildReport({ ...base, from, to, compare: 'previous' }) : null;
  const acct = await buildReport({ customer_id: cid, from, to, compare: 'none' });
  const span = prop.campaign_id ? await buildReport({ ...base, from, to: chartTo, compare: 'none' }) : null;
  const campaign = rep ? rep.campaigns.find(c => c.campaign_id === String(prop.campaign_id)) || null : null;
  let keyword = null, keyword_daily = [], search_terms = [];
  if (prop.ad_group_id && prop.target_id) {
    const rows = (await rowsIn('keyword_daily', cid, from, chartTo)).filter(r => r.ad_group_id === String(prop.ad_group_id) && r.criterion_id === String(prop.target_id));
    keyword_daily = [...groupBy(rows, r => r.date)].sort(([a], [b]) => a.localeCompare(b)).map(([d, rs]) => ({ date: d, ...sumMetrics(rs) }));
    const inPeriod = rows.filter(r => r.date <= to);
    const kex = pj(rows[rows.length - 1]?.extra) || {};
    keyword = { text: rows[rows.length - 1]?.text || prop.target_name || null, match_type: rows[rows.length - 1]?.match_type || null, cpc_bid: kex.cpc_bid_micros != null ? round(num(kex.cpc_bid_micros) / 1e6) : null, ...sumMetrics(inPeriod), days_with_data: new Set(inPeriod.map(r => r.date)).size };
  }
  // คำขอระดับกลุ่มโฆษณา/โฆษณา: รายวันของกลุ่ม + โฆษณาในกลุ่ม · ระดับโฆษณา: รายวันของโฆษณาชิ้นนั้น
  let ad = null, ad_daily = [], ad_group_daily = [], ad_group_ads = [];
  if (prop.ad_group_id && (prop.type === 'pause_ad_group' || prop.type === 'enable_ad_group' || prop.type === 'pause_ad')) {
    const agRows = (await rowsIn('ad_group_daily', cid, from, chartTo)).filter(r => r.ad_group_id === String(prop.ad_group_id));
    ad_group_daily = [...groupBy(agRows, r => r.date)].sort(([a], [b]) => a.localeCompare(b)).map(([d, rs]) => ({ date: d, ...sumMetrics(rs) }));
    const agRep = await buildReport({ customer_id: cid, campaign_id: prop.campaign_id || '', ad_group_id: String(prop.ad_group_id), from, to, compare: 'none' });
    ad_group_ads = agRep.ads;
    if (prop.type === 'pause_ad') {
      ad = ad_group_ads.find(a => a.ad_id === String(prop.target_id)) || null;
      const rows = (await rowsIn('ad_daily', cid, from, chartTo)).filter(r => r.ad_id === String(prop.target_id) && r.ad_group_id === String(prop.ad_group_id));
      ad_daily = [...groupBy(rows, r => r.date)].sort(([a], [b]) => a.localeCompare(b)).map(([d, rs]) => ({ date: d, ...sumMetrics(rs) }));
    }
  }
  if (prop.type === 'add_negative_keywords' || prop.type === 'add_keywords') {
    const want = new Set(((prop.approved || prop.proposed)?.keywords || []).map(k => String(typeof k === 'string' ? k : k.text).toLowerCase()));
    const rows = (await rowsIn('search_term_daily', cid, from, to)).filter(r => want.has(String(r.search_term).toLowerCase()) && (!prop.campaign_id || !r.campaign_id || r.campaign_id === String(prop.campaign_id)) && (prop.type !== 'add_keywords' || r.ad_group_id === String(prop.ad_group_id)));
    search_terms = [...groupBy(rows, r => r.search_term)].map(([t, rs]) => ({ search_term: t, ...sumMetrics(rs) })).sort((a, b) => b.cost - a.cost);
  }
  // ดึงอย่างน้อย 10 อันดับแรกตามค่าใช้จ่าย และขยายอัตโนมัติให้ถึงรายการเป้าหมายของคำขอนี้ (ถ้าอยู่เกินอันดับ 10)
  const topWithTarget = (list, matchFn, min = 10) => {
    const idx = prop.target_id ? list.findIndex(matchFn) : -1;
    return list.slice(0, idx >= 0 ? Math.max(min, idx + 1) : min);
  };
  const sameAg = r => !prop.ad_group_id || String(r.ad_group_id) === String(prop.ad_group_id);
  const campaign_keywords = rep ? topWithTarget(rep.keywords, r => String(r.criterion_id) === String(prop.target_id) && sameAg(r)) : [];
  const campaign_ads = rep ? topWithTarget(rep.ads, r => String(r.ad_id) === String(prop.target_id) && sameAg(r)) : [];
  return { proposal: publicProposal(prop), period: { from, to, latest: chartTo }, account_totals: acct.totals, campaign,
    campaign_daily: span ? span.daily : [], coverage: span ? span.coverage : null, keyword, keyword_daily, search_terms,
    campaign_keywords,
    ad, ad_daily, ad_group_daily, ad_group_ads, campaign_ads,
    // กลุ่มโฆษณาทั้งหมดของแคมเปญนี้ (ช่วงเดียวกับที่ AI ใช้) + กลุ่มของคีย์เวิร์ดที่ขอปรับ
    campaign_ad_groups: rep ? rep.ad_groups : [],
    ad_group: rep && prop.ad_group_id ? rep.ad_groups.find(g => g.ad_group_id === String(prop.ad_group_id)) || null : null };
}

function publicProposal(p) { const { target_key, ...rest } = p; return rest; }

async function queryProposals({ status, since, customer_id, limit }) {
  const where = [], args = [];
  if (status) { const st = String(status).split(',').map(s => s.trim()).filter(Boolean); where.push(`status IN (${st.map(() => '?').join(',')})`); args.push(...st); }
  if (since) { where.push('updated_at >= ?'); args.push(new Date(since).toISOString()); }
  if (customer_id) { where.push('customer_id = ?'); args.push(cleanId(customer_id)); }
  const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const total = (await S('SELECT COUNT(*) AS n FROM proposals' + w).get(...args)).n;
  const list = (await S('SELECT data FROM proposals' + w + ' ORDER BY created_at DESC LIMIT ?').all(...args, limit)).map(loadProposal).map(publicProposal);
  return { total, list };
}
async function listProposals(q) {
  await expireOld();
  if (q.since && isNaN(Date.parse(q.since))) return fail(400, 'since ต้องเป็นวันเวลา ISO');
  const { total, list } = await queryProposals({ status: q.status, since: q.since, customer_id: q.customer_id, limit: Math.min(200, Math.max(1, num(q.limit) || 50)) });
  return ok({ total, proposals: list });
}

async function claim(p) {
  await expireOld();
  p = await findProposal(p.id);
  if (p.status !== 'approved') {
    const why = { pending: 'ยังไม่อนุมัติ', executing: 'มีรอบอื่นจองไปแล้ว', rejected: 'ถูกปฏิเสธ', expired: 'หมดอายุ' }[p.status] || `สถานะ ${p.status}`;
    return fail(409, `${why} ห้ามยิง`, { status: p.status });
  }
  p.status = 'executing'; p.claimed_at = nowIso(); p.updated_at = nowIso();
  history(p, 'claimed', 'n8n');
  // จองแบบ atomic: อัปเดตเฉพาะตอนสถานะยังเป็น approved
  const r = await S("UPDATE proposals SET status = 'executing', updated_at = ?, data = ? WHERE id = ? AND status = 'approved'").run(p.updated_at, JSON.stringify(p), p.id);
  if (r.changes !== 1) return fail(409, 'มีรอบอื่นจองไปแล้ว ห้ามยิง', { status: 'executing' });
  return ok({ proposal: publicProposal(p) });
}

async function result(p, b) {
  const st = b.status;
  // simulated = โหมดจำลองของ W4 (google_write_mode = simulate) ไม่ได้แก้ Google Ads จริง
  if (!['applied', 'failed', 'stale', 'simulated'].includes(st)) return fail(400, 'status ต้องเป็น applied | failed | stale | simulated');
  // timed_out = เว็บเลิกรอไปแล้ว แต่ผลจริงเพิ่งมาถึง → รับไว้แทนคำว่าไม่รู้ผล
  if (p.status !== 'executing' && !(p.status === 'failed' && p.timed_out)) return fail(409, `ต้อง claim ก่อน (สถานะตอนนี้ ${p.status})`, { status: p.status });
  p.status = st; p.result = b.result || null; p.error = b.error || null; p.payload_hash = b.payload_hash || p.payload_hash || null;
  p.timed_out = false; p.executed_at = nowIso(); p.updated_at = nowIso();
  history(p, st, 'n8n', b.error);
  await saveProposal(p);
  if (st === 'applied') await postMessage({ from: 'bot', reply_to_message_id: p.chat_message_id, text: `✅ ปรับสำเร็จ ${p.code} · ${describe(p)}${b.result?.warning ? '\n⚠️ ' + b.result.warning : ''}` });
  else if (st === 'simulated') await postMessage({ from: 'bot', reply_to_message_id: p.chat_message_id, text: `🧪 จำลองสำเร็จ ${p.code} · ${describe(p)}\nไม่ได้แก้ ${PLATFORM_TH[p.platform] || p.platform} จริง (${b.result?.validated ? 'ส่งให้ Meta ตรวจแล้ว คำสั่งผ่าน' : 'โหมดจำลอง'})${b.result?.current_value !== undefined ? '\nค่าจริงตอนนี้ตรงกับก่อนปรับ ถ้าเปิดโหมดจริงจะยิงคำสั่งที่บันทึกไว้' : ''}` });
  else await postMessage({ from: 'bot', reply_to_message_id: p.chat_message_id, mention_user_ids: p.decided_by ? [p.decided_by] : [], text: `${st === 'stale' ? '⚠️ ไม่ได้ยิง (ค่าเปลี่ยนไปแล้ว)' : '⚠️ ปรับไม่สำเร็จ'} ${p.code}\n${b.error || ''}` });
  return ok({ id: p.id, status: p.status });
}

async function measurement(p, b) {
  if (p.status !== 'applied') return fail(409, 'บันทึกผลวัดได้เฉพาะคำขอที่ applied');
  const days = num(b.days);
  if (!days) return fail(400, 'ต้องส่ง days');
  const today = bkkDate();
  p.measurement = (p.measurement || []).filter(m => !(m.days === days && m.date === today));
  p.measurement.push({ days, date: today, summary: b.summary || '', metrics: b.metrics || {}, at: nowIso() });
  p.updated_at = nowIso();
  history(p, 'measured', 'n8n', `${days} วัน`);
  await saveProposal(p);
  return ok({ id: p.id });
}

// ---------- chat ----------
function memberName(id) { return group().members.find(m => m.user_id === id)?.name || null; }
const msgRow = r => ({ message_id: r.message_id, from: r.from_role, user_id: r.user_id, user_name: r.user_name, kind: r.kind, text: r.text, proposal_id: r.proposal_id, reply_to_message_id: r.reply_to_message_id, mention_user_ids: pj(r.mention_user_ids) || [], sent_at: r.sent_at });
async function postMessage({ from, user_id, kind = 'text', text = '', proposal_id, reply_to_message_id, mention_user_ids = [] }) {
  const m = { message_id: 'msg_' + nextSeq('message'), from, user_id: user_id || null, user_name: from === 'bot' ? 'Ads Agent' : from === 'system' ? null : memberName(user_id), kind, text: String(text).slice(0, 4000), proposal_id: proposal_id || null, reply_to_message_id: reply_to_message_id || null, mention_user_ids, sent_at: nowIso() };
  await S('INSERT INTO messages (message_id, from_role, user_id, user_name, kind, text, proposal_id, reply_to_message_id, mention_user_ids, sent_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(m.message_id, m.from, m.user_id, m.user_name, m.kind, m.text, m.proposal_id, m.reply_to_message_id, JSON.stringify(m.mention_user_ids), m.sent_at);
  if (from === 'bot') typingUntil = 0;
  return m;
}
function fmtMoney(v) { return v === null || v === undefined ? '-' : '฿' + Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 }); }
function describe(p) {
  const v = p.approved || p.proposed || {};
  switch (p.type) {
    case 'set_campaign_budget': return `งบ ${p.campaign_name || p.campaign_id}: ${fmtMoney(p.before?.amount)} → ${fmtMoney(v.amount)}/วัน`;
    case 'meta_set_campaign_budget': return `งบแคมเปญ ${p.campaign_name || p.campaign_id}: ${fmtMoney(p.before?.amount)} → ${fmtMoney(v.amount)}/วัน`;
    case 'meta_set_adset_budget': return `งบชุดโฆษณา ${p.target_name || p.target_id}: ${fmtMoney(p.before?.amount)} → ${fmtMoney(v.amount)}/วัน`;
    case 'meta_pause_adset': return `หยุดชุดโฆษณา ${p.target_name || p.target_id}`;
    case 'meta_pause_ad': return `หยุดโฆษณา "${p.target_name || p.target_id}"`;
    case 'set_keyword_bid': return `bid "${p.target_name || p.target_id}": ${fmtMoney(p.before?.cpc_bid)} → ${fmtMoney(v.cpc_bid)}`;
    case 'add_negative_keywords': return `เพิ่ม negative ${(v.keywords || []).length} คำ (${v.level || (p.ad_group_id ? 'ad_group' : 'campaign')}): ${(v.keywords || []).map(k => typeof k === 'string' ? k : k.text).slice(0, 5).join(', ')}`;
    case 'pause_keyword': return `หยุดคีย์เวิร์ด "${p.target_name || p.target_id}"`;
    case 'enable_keyword': return `เปิดคีย์เวิร์ด "${p.target_name || p.target_id}"`;
    case 'pause_ad_group': return `หยุดกลุ่มโฆษณา ${p.ad_group_name || p.ad_group_id}`;
    case 'enable_ad_group': return `เปิดกลุ่มโฆษณา ${p.ad_group_name || p.ad_group_id}`;
    case 'pause_campaign': return `หยุดแคมเปญ ${p.campaign_name || p.campaign_id}`;
    case 'pause_ad': return `หยุดโฆษณา "${p.target_name || p.target_id}"`;
    case 'add_keywords': return `เพิ่มคีย์เวิร์ด ${(v.keywords || []).length} คำ (${(v.keywords || [])[0]?.match_type || 'PHRASE'}) กลุ่ม ${p.ad_group_name || p.ad_group_id}: ${(v.keywords || []).map(k => typeof k === 'string' ? k : k.text).slice(0, 5).join(', ')}`;
    default: return `${p.type} ${p.campaign_name || p.adset_name || ''}`.trim();
  }
}
// การ์ดจาก W3 2.1 มี plan / references / follow_up (ค่าอ้างอิงเติมจากข้อมูลจริงโดยโค้ด ไม่ใช่ AI)
// "ค่าใช้จ่ายคีย์เวิร์ด 338.91 บาท ใน 30 วัน" · คำขอรุ่นก่อนเก็บ label แบบ "... 28 วัน" แปลงให้อ่านแบบเดียวกัน
function refSentence(r) { if (r.sentence) return String(r.sentence).replace(/(-?[\d,]+(?:\.\d+)?) บาท/g, '฿$1'); const m = String(r.label).match(/^(.*) (\d+) วัน$/); const t = String(r.text).replace(/^(-?[\d,]+(?:\.\d+)?) บาท$/, '฿$1'); return m ? `${m[1]} ${t} ใน ${m[2]} วัน` : `${r.label} ${t}`; }
function cardText(p) { return `🔔 คำแนะนำปรับ ${PLATFORM_TH[p.platform] || p.platform}\n${describe(p)}${p.plan ? '\nแผน: ' + p.plan : ''}\nเหตุผล: ${p.reason}${(p.references || []).length ? '\nอ้างอิง:\n' + p.references.map(r => '• ' + refSentence(r)).join('\n') : ''}${p.follow_up ? '\nติดตาม: ' + p.follow_up : ''}${p.simulated ? `\n🧪 จำลอง: ยังไม่ได้ให้ ${PLATFORM_TH[p.platform] || p.platform} ตรวจคำสั่ง (บัญชีมีสิทธิ์อ่านอย่างเดียว)` : ''}`; }

// ---------- webhook (Smartboss → n8n) ----------
async function sendWebhook(event, data) {
  const secret = process.env.SMARTBOSS_WEBHOOK_SECRET || '';
  const url = config.webhook_url;
  const raw = JSON.stringify({ event, org_id: config.org_id, sent_at: nowIso(), data });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex');
  const rec = { id: 'wh_' + Date.now() + '_' + crypto.randomBytes(2).toString('hex'), event, url, at: nowIso(), status: null, ms: null, response: null, error: null, signed: !!secret, data };
  const t0 = Date.now();
  try {
    if (!url) throw new Error('ยังไม่ได้ตั้ง Webhook URL');
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-smartboss-event': event, 'x-smartboss-timestamp': ts, 'x-smartboss-signature': sig }, body: raw, signal: AbortSignal.timeout(30000) });
    rec.status = res.status;
    rec.response = (await res.text()).slice(0, 2000);
  } catch (e) { rec.error = e.cause?.code || e.message; }
  rec.ms = Date.now() - t0;
  await S('INSERT INTO webhooks (id, event, url, at, status, ms, response, error, signed, data) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(rec.id, rec.event, rec.url, rec.at, rec.status, rec.ms, rec.response, rec.error, rec.signed ? 1 : 0, JSON.stringify(data));
  return rec;
}

// ---------- HTTP ----------
function readBody(req, limit = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(Object.assign(new Error('body ใหญ่เกิน 10 MB'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
// บีบอัด gzip เมื่อ browser รับได้และข้อมูลใหญ่พอ (หน้าเว็บ + API)
function reply(res, status, headers, body) {
  if (body.length > 1024 && /\bgzip\b/.test(res.req.headers['accept-encoding'] || '')) {
    body = zlib.gzipSync(body);
    headers = { ...headers, 'content-encoding': 'gzip', vary: 'accept-encoding' };
  }
  res.writeHead(status, headers);
  res.end(body);
}
function send(res, status, body, type = 'application/json; charset=utf-8') {
  reply(res, status, { 'content-type': type, 'cache-control': 'no-store' }, typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
// ตอบ 200 พร้อม ETag · เนื้อหาเดิม → 304 (ไม่ส่งซ้ำ และหน้าเข้า back/forward cache ได้)
function sendCached(res, body, type) {
  const etag = '"' + crypto.createHash('sha1').update(body).digest('base64url') + '"';
  if (res.req.headers['if-none-match'] === etag) { res.writeHead(304, { etag, 'cache-control': 'no-cache' }); return res.end(); }
  reply(res, 200, { 'content-type': type, 'cache-control': 'no-cache', etag }, body);
}
// สรุปเปรียบเทียบสำหรับป้ายเมนู: คิดใหม่เฉพาะเมื่อข้อมูลหรือตั้งค่าเปลี่ยน (ไม่ต้องคำนวณทุกครั้งที่หน้าเว็บ poll)
let cmpBadgeCache = { key: null, val: null };
async function compareBadge(counts) {
  const key = JSON.stringify([counts, compareSettings()]);
  if (cmpBadgeCache.key !== key) {
    const c = await buildCompare({ platform: 'google' });
    cmpBadgeCache = { key, val: { date: c.date, alerts: c.alerts.length, bad: c.alerts.filter(x => x.level === 'bad').length } };
  }
  return cmpBadgeCache.val;
}
let logCount = 0;
async function logRequest(e) {
  await S('INSERT INTO api_log (at, method, path, status, ms, ip, request, response) VALUES (?,?,?,?,?,?,?,?)').run(e.at, e.method, e.path, e.status, e.ms, e.ip, e.request, e.response);
  if (++logCount % 200 === 0) await S('DELETE FROM api_log WHERE id <= (SELECT MAX(id) FROM api_log) - ?').run(API_LOG_KEEP);
}

// บอกว่า header ผิดตรงไหน (ไม่โชว์ token) ให้แก้ credential ใน n8n ได้ถูกจุด
function authProblem(auth) {
  const hint = ' · n8n: credential Header Auth "Smartboss Ads API" Name = Authorization, Value = Bearer <token จากหน้าตั้งค่า (SMARTBOSS_API_TOKEN)>';
  if (!auth) return 'ไม่มี header Authorization (node ยังไม่ได้เลือก credential หรือ Name ไม่ใช่ Authorization)' + hint;
  if (!/^Bearer /.test(auth)) return 'Authorization ต้องขึ้นต้นด้วย "Bearer " (มีเว้นวรรค) แล้วตามด้วย token' + hint;
  const tok = auth.slice(7);
  if (tok !== tok.trim()) return 'token มีช่องว่างหรือขึ้นบรรทัดใหม่ติดมา ลบออก' + hint;
  const secret = process.env.SMARTBOSS_WEBHOOK_SECRET;
  if (secret && safeEq(tok, secret)) return 'ใส่ SMARTBOSS_WEBHOOK_SECRET มาแทน token: secret ใช้ตอนเว็บส่งไป n8n (env ของ n8n) ไม่ใช่ใน credential' + hint;
  return `token ไม่ตรงกับของเว็บนี้ (ได้มา ${tok.length} ตัวอักษร ของจริงยาว ${config.api_token.length}) อาจคัดจากเว็บเครื่องอื่น` + hint;
}
async function handleApi(req, url, rawBody) {
  const auth = String(req.headers.authorization || '');
  if (auth !== 'Bearer ' + config.api_token) return fail(401, authProblem(auth));
  const conn = connection();
  conn.last_seen = nowIso(); conn.ip = req.socket.remoteAddress;
  const p = url.pathname.slice(PREFIX.length) || '/';
  const q = Object.fromEntries(url.searchParams);
  let body = {};
  if (req.method === 'POST' && rawBody) { try { body = JSON.parse(rawBody); } catch { kvSet('connection', conn); return fail(400, 'body ไม่ใช่ JSON ที่ถูกต้อง'); } }
  if (req.method === 'POST' && p === '/heartbeat') { conn.last_heartbeat = nowIso(); conn.heartbeat_body = body; }
  kvSet('connection', conn);
  const M = req.method;

  if (M === 'POST' && p === '/heartbeat') return ok({ server_time: nowIso() });
  // ตรวจชนิดข้อมูลด้วย zod ก่อนเข้าแต่ละ endpoint (schemas.js) · /proposals ตรวจใน validateProposal
  if (M === 'POST') {
    const name = p === '/accounts' ? 'accounts' : p === '/ingest/ga4' ? 'ga4' : p === '/ingest/gtm' ? 'gtm' : p === '/ingest/ga4-line' ? 'ga4Line' : p === '/ingest/meta/details' ? 'metaDetails' : p === '/ingest/google-changes' ? 'googleChanges' : p === '/ingest/complete' ? 'ingestComplete' : p.startsWith('/ingest/') ? 'ingest'
      : p === '/summaries' ? 'summary' : p === '/analyses' ? 'analysis' : p === '/messages' ? 'message'
      : /^\/proposals\/[^/]+\/result$/.test(p) ? 'result' : /^\/proposals\/[^/]+\/measurement$/.test(p) ? 'measurement' : null;
    const bad = name && check(name, body);
    if (bad) return fail(400, bad);
  }
  if (p === '/accounts') {
    if (M === 'GET') return ok({ accounts: await listAccounts() });
    if (M === 'POST') {
      if (!Array.isArray(body.accounts)) return fail(400, 'ต้องส่ง accounts เป็น array');
      if (body.accounts.some(a => !a || !a.customer_id)) return fail(400, 'ทุกบัญชีต้องมี customer_id');
      const ins = S('INSERT INTO accounts (customer_id, name, currency_code, time_zone, extra, updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(customer_id) DO UPDATE SET name = excluded.name, currency_code = excluded.currency_code, time_zone = excluded.time_zone, extra = excluded.extra, updated_at = excluded.updated_at');
      await tx(async () => { for (const a of body.accounts) { const { customer_id, name, currency_code, time_zone, ...extra } = a; await ins.run(String(customer_id), name ?? null, currency_code ?? null, time_zone ?? null, Object.keys(extra).length ? JSON.stringify(extra) : null, nowIso()); } });
      return ok({ accounts: body.accounts.length });
    }
  }
  if (M === 'POST' && p === '/ingest/complete') return ingestComplete(body);
  if (M === 'POST' && p === '/ingest/meta/details') { const r = await meta.ingest(S, tx, body); if (r.error) return fail(400, r.error); if (body.coverage) kvSet('meta_coverage', { at: nowIso(), items: body.coverage }); return ok(r); }
  // ประวัติการแก้ไข Google Ads · error = Google ไม่ยอมให้อ่าน (เก็บไว้บอกบนหน้าเว็บ ไม่ทำให้ sync ล้ม)
  if (M === 'POST' && p === '/ingest/google-changes') {
    if (body.error) { kvSet('google_changes_sync', { at: nowIso(), error: String(body.error).slice(0, 300) }); return ok({ rows_upserted: 0 }); }
    const r = await gHistory.ingest(S, tx, body); if (r.error) return fail(400, r.error);
    kvSet('google_changes_sync', { at: nowIso(), error: null, rows: r.rows_upserted }); return ok(r);
  }
  if (M === 'POST' && p === '/ingest/ga4-line') { const r = await ga4.ingestLine(S, tx, body); return r.error ? fail(400, r.error) : ok(r); }
  if (M === 'POST' && p === '/ingest/gtm') { const r = await ga4.ingestTags(S, tx, body); return r.error ? fail(400, r.error) : ok(r); }
  if (M === 'POST' && p === '/ingest/ga4') { const r = await ga4.ingest(S, tx, body); return r.error ? fail(400, r.error) : ok(r); }
  if (M === 'POST' && p.startsWith('/ingest/')) {
    const kind = p.slice('/ingest/'.length);
    if (INGEST[kind]) return ingest(kind, body);
    if (kind === 'meta') return ingest('meta/adsets', body);
    if (kind === 'tiktok') return ingest('tiktok/adgroups', body);
  }
  // platform=meta → รายงานของ Meta (W8 ใช้) · ไม่ระบุ = Google เหมือนเดิม
  if (M === 'GET' && p === '/report') return { status: 200, body: q.platform === 'meta' ? { ok: true, ...await socialReport('meta', q) } : await buildReport(q) };
  // ผลของ AI 2 ฝั่งในรอบนี้ + การ์ดที่รออนุมัติ + ยอดรวม (W9 ตัวแนะนำรวม)
  if (M === 'GET' && p === '/weekly-review') return { status: 200, body: await weeklyReview({ S, buildReport, socialReport, expireOld, ga4 }, q) };
  if (M === 'GET' && p === '/compare') return { status: 200, body: await buildCompare(q) };
  if (M === 'GET' && p === '/search-terms') return { status: 200, body: await searchTerms(q) };
  if (M === 'GET' && p === '/settings') return ok({ ...settings() });
  if (M === 'POST' && p === '/summaries') {
    if (!body.title && !body.body) return fail(400, 'ต้องส่ง title หรือ body');
    const id = 'sum_' + nextSeq('summary');
    const chatId = body.notify ? (await postMessage({ from: 'bot', kind: 'summary', text: body.chat_text || `${body.title || ''}\n${body.body || ''}`.trim() })).message_id : null;
    await S('INSERT INTO summaries (id, customer_id, period_from, period_to, title, body, highlights, notify, chat_message_id, data, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, cleanId(body.customer_id), body.period_from || null, body.period_to || null, body.title || null, body.body || null, JSON.stringify(body.highlights || []), body.notify ? 1 : 0, chatId, JSON.stringify(body), nowIso());
    return ok({ id, chat_message_id: chatId });
  }
  if (p === '/analyses' && M === 'POST') return saveAnalysis(body);
  if (p === '/analyses' && M === 'GET') return listAnalyses(q);
  const am = p.match(/^\/analyses\/([^/]+)$/);
  if (am && M === 'GET') { const a = await S('SELECT data, id, created_at FROM analyses WHERE id = ?').get(decodeURIComponent(am[1])); return a ? ok({ analysis: analysisRow(a) }) : fail(404, 'ไม่พบผลวิเคราะห์ ' + am[1]); }
  if (p === '/proposals' && M === 'POST') return createProposal(body);
  if (p === '/proposals' && M === 'GET') return listProposals(q);
  const pm = p.match(/^\/proposals\/([^/]+)(?:\/(claim|result|measurement))?$/);
  if (pm) {
    await expireOld();
    const prop = await findProposal(decodeURIComponent(pm[1]));
    if (!prop) return fail(404, 'ไม่พบคำขอ ' + pm[1]);
    if (!pm[2] && M === 'GET') return ok({ proposal: publicProposal(prop) });
    if (M === 'POST' && pm[2] === 'claim') return claim(prop);
    if (M === 'POST' && pm[2] === 'result') return result(prop, body);
    if (M === 'POST' && pm[2] === 'measurement') return measurement(prop, body);
  }
  if (M === 'GET' && p === '/group') { const g = group(); return ok({ channel_id: g.channel_id, members: g.members }); }
  if (M === 'POST' && p === '/messages') {
    if (!body.text) return fail(400, 'ต้องส่ง text');
    if (String(body.text).length > 4000) return fail(400, 'ข้อความยาวเกิน 4,000 ตัวอักษร');
    const bad = (body.mention_user_ids || []).filter(id => !memberName(id));
    if (bad.length) return fail(400, 'แท็กได้เฉพาะสมาชิกกลุ่ม: ' + bad.join(', '));
    const m = await postMessage({ from: 'bot', text: body.text, reply_to_message_id: body.reply_to_message_id, mention_user_ids: body.mention_user_ids || [] });
    return ok({ message_id: m.message_id, members: group().members.length });
  }
  if (M === 'POST' && p === '/typing') { typingUntil = Date.now() + 6000; return ok({}); }
  return fail(404, `ไม่รู้จัก endpoint: ${M} ${PREFIX}${p}`);
}

// UI API (หน้าเว็บนี้เท่านั้น ไม่ใช้ token) · port ฝั่งเครื่องเปิดแค่ 127.0.0.1 แต่ container อื่นใน network n8n_default
// เรียก smartboss-web:8080 ได้ จึงรับเฉพาะ Host ที่เป็นเครื่องนี้ (กัน container อื่น + DNS rebinding),
// Origin ต้องตรงกับ Host (กันเว็บอื่นยิงข้ามมา) และ POST ต้องเป็น application/json (กัน form / text/plain ข้ามเว็บ)
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
// เปิดหน้าเว็บจากโดเมนจริง (เช่น Render) ได้เมื่อตั้ง UI_PASSWORD · ใช้ HTTP Basic Auth (ผู้ใช้ UI_USER ค่าเริ่มต้น admin)
// API ของ n8n (/api/agent/ads/*) ใช้ Bearer token แยกต่างหาก ไม่ผ่านตรงนี้
const UI_USER = process.env.UI_USER || 'admin', UI_PASSWORD = process.env.UI_PASSWORD || '';
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
function uiAuthOk(req) {
  const m = /^Basic ([A-Za-z0-9+/=]+)$/.exec(String(req.headers.authorization || ''));
  if (!m) return false;
  const text = Buffer.from(m[1], 'base64').toString('utf8'), i = text.indexOf(':');
  return i > 0 && safeEq(text.slice(0, i), UI_USER) && safeEq(text.slice(i + 1), UI_PASSWORD);
}
function uiBlocked(req) {
  const host = String(req.headers.host || '');
  if (!LOCAL_HOST.test(host)) {
    if (!UI_PASSWORD) return 'หน้าเว็บเปิดได้จาก localhost เท่านั้น ถ้าจะเปิดจากโดเมนจริงให้ตั้ง UI_PASSWORD (Host: ' + host + ')';
    if (!uiAuthOk(req)) return 'AUTH';
  }
  const origin = req.headers.origin;
  if (origin !== undefined) { let oh = ''; try { oh = new URL(origin).host; } catch { /* Origin: null */ } if (oh.toLowerCase() !== host.toLowerCase()) return 'Origin ไม่ตรงกับหน้าเว็บนี้'; }
  if (req.method !== 'GET' && !/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) return 'ต้องส่งเป็น application/json';
  return null;
}

// ค่าที่คนอนุมัติส่งมา ใช้ได้เฉพาะที่ทำได้จากหน้าการ์ด: ติ๊กคำเชิงลบออก หรือแก้ตัวเลขงบ/bid · ค่าอื่นต้องเท่าเดิม
const NUM_KEYS = ['amount', 'cpc_bid', 'daily_budget', 'budget', 'target_cpa', 'target_roas'];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const kwKey = k => (typeof k === 'string' ? k : `${k?.text ?? ''}\u0000${k?.match_type ?? ''}`).trim().toLowerCase();
function approvedFrom(p, input) {
  const proposed = p.proposed || {};
  if (input === undefined || input === null) return { approved: JSON.parse(JSON.stringify(proposed)) };
  if (typeof input !== 'object' || Array.isArray(input)) return { error: 'approved ต้องเป็น object' };
  const approved = JSON.parse(JSON.stringify(proposed));
  for (const [k, v] of Object.entries(input)) {
    if (!(k in proposed)) return { error: `แก้ ${k} ไม่ได้ (ไม่มีในคำขอเดิม)` };
    if (k === 'keywords' && (p.type === 'add_negative_keywords' || p.type === 'add_keywords')) {
      if (!Array.isArray(v) || !v.length) return { error: 'ต้องเหลือคำเชิงลบอย่างน้อย 1 คำ' };
      const byKey = new Map((proposed.keywords || []).map(x => [kwKey(x), x]));
      const keep = [];
      for (const x of v) { const hit = byKey.get(kwKey(x)); if (!hit) return { error: `คำ "${typeof x === 'string' ? x : x?.text}" ไม่อยู่ในคำขอเดิม (ติ๊กออกได้อย่างเดียว เพิ่มคำไม่ได้)` }; if (!keep.includes(hit)) keep.push(hit); }
      approved.keywords = keep;
    } else if (NUM_KEYS.includes(k) && typeof proposed[k] === 'number') {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) return { error: `${k} ต้องเป็นตัวเลขมากกว่า 0` };
      approved[k] = n;
    } else if (!same(v, proposed[k])) return { error: `แก้ ${k} ไม่ได้ (คำขอชนิด ${p.type})` };
  }
  return { approved };
}

async function handleUi(req, url, rawBody) {
  const p = url.pathname.slice('/ui'.length);
  const q = Object.fromEntries(url.searchParams);
  let body = {};
  if (rawBody) { try { body = JSON.parse(rawBody); } catch { return fail(400, 'body ไม่ใช่ JSON'); } }
  const M = req.method;
  if (M === 'GET' && p === '/state') {
    await expireOld();
    const conn = connection();
    const last = conn.last_seen ? Date.parse(conn.last_seen) : 0;
    const counts = Object.fromEntries(await Promise.all(AD_TABLES.map(async t => [t, (await S(`SELECT COUNT(*) AS n FROM ${t}`).get()).n])));
    const pending = (await S("SELECT COUNT(*) AS n FROM proposals WHERE status = 'pending'").get()).n;
    const byStatus = Object.fromEntries((await S('SELECT status, COUNT(*) AS n FROM proposals GROUP BY status').all()).map(r => [r.status, r.n]));
    return ok({
      config: { api_token: config.api_token, webhook_url: config.webhook_url, webhook_secret_set: !!process.env.SMARTBOSS_WEBHOOK_SECRET, db_file: DB_LABEL },
      connection: { ...conn, online: !!last && Date.now() - last < OFFLINE_MS },
      accounts: await listAccounts(),
      ingest_runs: (await S('SELECT * FROM ingest_runs ORDER BY received_at DESC LIMIT 20').all()).map(runRow),
      counts, pending, by_status: byStatus, google_changes_at: kvGet('google_changes_sync', null)?.at || null,
      proposals: (await queryProposals({ limit: 100 })).list,
      summaries: (await S('SELECT * FROM summaries ORDER BY created_at DESC LIMIT 30').all()).map(r => ({ ...(pj(r.data) || {}), id: r.id, customer_id: r.customer_id, chat_message_id: r.chat_message_id, created_at: r.created_at })),
      summary_count: (await S('SELECT COUNT(*) AS n FROM summaries').get()).n,
      analysis_count: (await S('SELECT COUNT(*) AS n FROM analyses').get()).n,
      latest_analysis: await S('SELECT id, status, primary_kpi, period_from, period_to, created_at FROM analyses ORDER BY created_at DESC LIMIT 1').get() || null,
      compare: await compareBadge(counts),
      group: group(),
      messages: (await S('SELECT * FROM (SELECT * FROM messages ORDER BY seq DESC LIMIT 200) t ORDER BY seq').all()).map(msgRow),
      typing: Date.now() < typingUntil,
      webhooks: (await S('SELECT * FROM webhooks ORDER BY at DESC LIMIT 50').all()).map(r => ({ ...r, signed: !!r.signed, data: pj(r.data) })),
      settings: settings()
    });
  }
  if (M === 'GET' && p === '/report') return { status: 200, body: await buildReport(q) };
  // ยอดรวมรายวันแบบเบา (สำหรับกราฟแนวโน้ม) · กรองแคมเปญ/กลุ่มได้ · ไม่คำนวณคีย์เวิร์ด/คำค้น
  if (M === 'GET' && p === '/google/changes') { const { from, to } = defaultPeriod(q); return ok(await gHistory.report(S, { from, to, campaign_id: String(q.campaign_id || ''), ad_group_id: String(q.ad_group_id || '') }, kvGet('google_changes_sync', null))); }
  if (M === 'GET' && p === '/ga4') return ok({ ...await ga4.report(S, Math.min(90, Math.max(1, num(q.days) || 28))), tags: await ga4.tagReport(S) });
  if (M === 'GET' && p === '/daily') {
    const cid = cleanId(q.customer_id || ''), from = String(q.from || ''), to = String(q.to || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return fail(400, 'ต้องส่ง from และ to เป็น YYYY-MM-DD');
    // platform=meta|tiktok → อ่าน social_daily (ad_group_id = entity_id · ไม่มีงบรายวัน)
    if (q.platform === 'meta' || q.platform === 'tiktok') {
      const who = cid ? ' AND customer_id = ?' : '', args = cid ? [q.platform, cid] : [q.platform];
      const rows = (await S('SELECT * FROM social_daily WHERE platform = ?' + who + ' AND date BETWEEN ? AND ? ORDER BY date').all(...args, from, to))
        .filter(r => q.ad_group_id ? r.entity_id === String(q.ad_group_id) : !q.campaign_id || r.campaign_id === String(q.campaign_id));
      const daily = [...groupBy(rows, r => r.date)].map(([date, rs]) => ({ date, ...sumMetrics(rs), daily_budget: null }));
      const all = await S('SELECT MIN(date) AS first, MAX(date) AS last FROM social_daily WHERE platform = ?' + who).get(...args);
      return ok({ from, to, daily, first: all?.first || null, last: all?.last || null });
    }
    const rows = q.ad_group_id ? (await rowsIn('ad_group_daily', cid, from, to)).filter(r => r.ad_group_id === String(q.ad_group_id))
      : (await rowsIn('campaign_daily', cid, from, to)).filter(r => !q.campaign_id || r.campaign_id === String(q.campaign_id));
    // daily_budget = งบ/วันรวมของแคมเปญในขอบเขต (ระดับกลุ่มโฆษณาไม่มีงบ → null)
    const budgetOf = rs => q.ad_group_id ? null : round(rs.reduce((n, r) => n + num(r.daily_budget), 0)) || null;
    const daily = [...groupBy(rows, r => r.date)].sort(([a], [b]) => a.localeCompare(b)).map(([date, rs]) => ({ date, ...sumMetrics(rs), daily_budget: budgetOf(rs) }));
    const all = await S('SELECT MIN(date) AS first, MAX(date) AS last FROM campaign_daily' + (cid ? ' WHERE customer_id = ?' : '')).get(...(cid ? [cid] : []));
    return ok({ from, to, daily, first: all?.first || null, last: all?.last || null });
  }
  if (M === 'GET' && p === '/compare') return { status: 200, body: await buildCompare(q) };
  if (M === 'GET' && p === '/social') return ok({ meta: await socialReport('meta', q), tiktok: await socialReport('tiktok', q) });
  if (M === 'GET' && p === '/analyses') return listAnalyses(q);
  const um = p.match(/^\/analyses\/([^/]+)$/);
  if (M === 'GET' && um) { const a = await S('SELECT data, id, created_at FROM analyses WHERE id = ?').get(decodeURIComponent(um[1])); return a ? ok({ analysis: analysisRow(a) }) : fail(404, 'ไม่พบผลวิเคราะห์'); }
  if (M === 'GET' && p === '/log') return ok({ log: await S('SELECT * FROM api_log ORDER BY id DESC LIMIT 300').all(), total: (await S('SELECT COUNT(*) AS n FROM api_log').get()).n });
  // หน้ารายละเอียดคำขอ: ข้อมูลจริงของแคมเปญ/คีย์เวิร์ด/คำค้นที่คำขอนี้อ้างถึง ในช่วงที่ AI ใช้ตัดสินใจ + หลังจากนั้นถึงวันล่าสุด
  const xm = p.match(/^\/proposals\/([^/]+)\/context$/);
  if (M === 'GET' && xm) return ok(await proposalContext(decodeURIComponent(xm[1])));
  const dm = p.match(/^\/proposals\/([^/]+)\/(approve|reject)$/);
  if (M === 'POST' && dm) {
    await expireOld();
    // อ้างด้วย id (ค่าสุ่ม) เท่านั้น ไม่รับ code เพราะ code เป็นเลขรันเดาได้
    const prop = loadProposal(await S('SELECT data FROM proposals WHERE id = ?').get(dm[1]));
    if (!prop) return fail(404, 'ไม่พบคำขอ');
    if (prop.status !== 'pending') return fail(409, 'มีคนตัดสินไปแล้ว (' + prop.status + ')');
    const user = body.user_id;
    if (!memberName(user)) return fail(403, 'คนนอกกลุ่ม Ads Agent กดไม่ได้ (เพิ่มสมาชิกที่หน้าตั้งค่าก่อน)');
    if (!settings().policy.self_approve && prop.requested_by_user_id && prop.requested_by_user_id === user) return fail(403, 'นโยบายไม่ให้คนสั่งอนุมัติของตัวเอง');
    if (dm[2] === 'approve') {
      const { approved, error } = approvedFrom(prop, body.approved);
      if (error) return fail(400, error);
      const err = changeCheck(prop.before, approved);
      if (err) return fail(400, err);
      Object.assign(prop, { decided_by: user, decided_by_name: memberName(user), decided_at: nowIso(), updated_at: nowIso(), approved, edited_by_approver: JSON.stringify(approved) !== JSON.stringify(prop.proposed || {}), status: 'approved' });
      history(prop, 'approved', prop.decided_by_name, prop.edited_by_approver ? 'แก้ค่าก่อนอนุมัติ' : null);
    } else {
      Object.assign(prop, { decided_by: user, decided_by_name: memberName(user), decided_at: nowIso(), updated_at: nowIso(), status: 'rejected', decision_note: body.reason || null });
      history(prop, 'rejected', prop.decided_by_name, body.reason);
    }
    // คนแรกชนะ: บันทึกเฉพาะตอนยังเป็น pending
    const r = await S("UPDATE proposals SET status = ?, updated_at = ?, data = ? WHERE id = ? AND status = 'pending'").run(prop.status, prop.updated_at, JSON.stringify(prop), prop.id);
    if (r.changes !== 1) return fail(409, 'มีคนตัดสินไปแล้ว');
    await postMessage({ from: 'system', reply_to_message_id: prop.chat_message_id, text: `${prop.decided_by_name} ${dm[2] === 'approve' ? 'อนุมัติ' : 'ปฏิเสธ'} ${prop.code}${prop.edited_by_approver ? ' (แก้ค่า)' : ''}${body.reason ? ': ' + body.reason : ''}` });
    const wh = dm[2] === 'approve'
      ? await sendWebhook('proposal.approved', approvedEvent(prop))
      : await sendWebhook('proposal.rejected', { id: prop.id, code: prop.code, type: prop.type, customer_id: prop.customer_id, reason: body.reason || null });
    if (dm[2] === 'approve' && (wh.error || wh.status >= 400)) await postMessage({ from: 'system', reply_to_message_id: prop.chat_message_id, text: `ส่ง ${prop.code} ให้ n8n ไม่ได้ (${wh.error || 'HTTP ' + wh.status}) ยังไม่มีอะไรเปลี่ยน ระบบจะส่งซ้ำให้เอง` });
    return ok({ proposal: publicProposal(prop), webhook: wh });
  }
  if (M === 'POST' && p === '/chat') {
    if (!memberName(body.user_id)) return fail(403, 'เลือกสมาชิกกลุ่มก่อน (เพิ่มสมาชิกที่หน้าตั้งค่า)');
    if (!body.text) return fail(400, 'พิมพ์ข้อความก่อน');
    const m = await postMessage({ from: 'user', user_id: body.user_id, text: body.text, reply_to_message_id: body.reply_to_message_id });
    const wh = await sendWebhook('bot.message', { user_id: m.user_id, user_name: m.user_name, message_id: m.message_id, reply_to_message_id: m.reply_to_message_id, text: m.text, sent_at: m.sent_at, can_approve: true });
    const reply = await chatReply(m.text, { buildReport, socialReport, spanOf, today: bkkDate(), addDays });
    // สรุปยอดตอบได้เองจากฐานข้อมูล จึงเตือนเรื่อง n8n เฉพาะข้อความอื่น
    if (!reply.summary && (wh.error || wh.status >= 400)) await postMessage({ from: 'system', reply_to_message_id: m.message_id, text: 'ตอนนี้ติดต่อ n8n ไม่ได้ (' + (wh.error || 'HTTP ' + wh.status) + ')' });
    await postMessage({ from: 'bot', reply_to_message_id: m.message_id, text: reply.text });
    return ok({ message: m, webhook: wh });
  }
  if (M === 'POST' && p === '/ping') return ok({ webhook: await sendWebhook('ping', { message: 'ทดสอบจาก Smartboss' }) });
  if (M === 'POST' && p === '/config') {
    if (body.webhook_url !== undefined) config.webhook_url = String(body.webhook_url).trim();
    if (body.regenerate_token) config.api_token = 'sbads_mock_' + crypto.randomBytes(12).toString('hex');
    kvSet('config', config);
    return ok({});
  }
  if (M === 'POST' && p === '/settings') {
    const s = body.settings;
    if (!s || !s.policy || !s.goal || !s.kpi || !Array.isArray(s.rules) || !Array.isArray(s.policy.allowed_types)) return fail(400, 'settings ต้องมี kpi, goal, rules, policy.allowed_types');
    kvSet('settings', s); return ok({});
  }
  if (M === 'POST' && p === '/members') {
    if (!Array.isArray(body.members) || body.members.some(m => !m.user_id || !m.name)) return fail(400, 'members ต้องมี user_id และ name ทุกคน');
    kvSet('group', { ...group(), members: body.members }); return ok({});
  }
  if (M === 'POST' && p === '/clear') {
    const what = body.what;
    const sets = { ads: [...AD_TABLES, ...meta.TABLES, ...gHistory.TABLES, 'accounts', 'ingest_runs'], ga4: ['ga4_daily', 'ga4_breakdown', 'ga4_line_clicks', 'gtm_tags'], analyses: ['analyses'], proposals: ['proposals'], chat: ['messages'], summaries: ['summaries'], logs: ['api_log', 'webhooks'] };
    const tables = what === 'all' ? Object.values(sets).flat() : sets[what];
    if (!tables) return fail(400, 'what ต้องเป็น ads | ga4 | analyses | proposals | chat | summaries | logs | all');
    await tx(async () => { for (const t of tables) await S(`DELETE FROM ${t}`).run(); });
    if (what === 'all') { kvSet('connection', { last_seen: null, last_heartbeat: null, heartbeat_body: null, ip: null }); kvSet('seq', {}); }
    return ok({ cleared: tables });
  }
  return fail(404, 'ไม่รู้จัก ' + M + ' /ui' + p);
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const clip = s => (s.length > 3000 ? s.slice(0, 3000) + `… (${s.length.toLocaleString()} ตัวอักษร)` : s);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const t0 = Date.now();
  // header ความปลอดภัยทุกคำตอบ: ห้ามเว็บอื่นฝังหน้าเรา (กันหลอกให้กดอนุมัติ) · ห้ามเดาชนิดไฟล์ · ไม่ส่ง URL เราไปเว็บอื่น
  // ใช้ same-origin ไม่ใช่ no-referrer: no-referrer ทำให้ POST จากหน้าเราเองส่ง Origin: null แล้วโดน uiBlocked
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('content-security-policy', "frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
  res.setHeader('referrer-policy', 'same-origin');
  try {
    if (url.pathname === '/health') return send(res, 200, { ok: true });
    const isApi = url.pathname.startsWith(PREFIX + '/') || url.pathname === PREFIX;
    const isUi = url.pathname.startsWith('/ui/');
    if (!isApi) {
      const why = uiBlocked(req);
      if (why === 'AUTH') { res.writeHead(401, { 'www-authenticate': 'Basic realm="Smartboss Ads 2.1", charset="UTF-8"', 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); return res.end('ต้องเข้าสู่ระบบ'); }
      if (why) return send(res, 403, { ok: false, error: why });
    }
    if (isApi || isUi) {
      const raw = req.method === 'POST' ? await readBody(req) : '';
      let out;
      try { out = isApi ? await handleApi(req, url, raw) : await handleUi(req, url, raw); }
      catch (e) { console.error(e); out = fail(e.status || 500, e.message); }
      if (isApi) logRequest({ at: nowIso(), method: req.method, path: url.pathname.slice(PREFIX.length) + url.search, status: out.status, ms: Date.now() - t0, ip: req.socket.remoteAddress, request: clip(raw), response: clip(JSON.stringify(out.body)) }).catch(e => console.error('api_log', e.message));
      // หน้าเว็บ poll ทุกไม่กี่วินาที: ถ้าเนื้อหาเหมือนเดิมตอบ 304 (ไม่ส่งข้อมูลซ้ำ)
      if (isUi && req.method === 'GET' && out.status === 200) {
        return sendCached(res, JSON.stringify(out.body), 'application/json; charset=utf-8');
      }
      return send(res, out.status, out.body);
    }
    let file = url.pathname === '/' ? '/index.html' : url.pathname;
    file = path.normalize(path.join(PUBLIC_DIR, file));
    if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(res, 404, 'not found', 'text/plain');
    return sendCached(res, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
  } catch (e) {
    console.error(e);
    return send(res, e.status || 500, { ok: false, error: e.message });
  }
});

if (require.main === module) {
  init().then(() => server.listen(PORT, () => {
    setInterval(() => resendApproved().catch(e => console.error('resend', e.message)), 60e3).unref();
    console.log(`Smartboss web (workflows 2.1) ready on :${PORT} · database ${DB_LABEL}`);
    console.log(`  Webhook to : ${config.webhook_url} (secret ${process.env.SMARTBOSS_WEBHOOK_SECRET ? 'set' : 'NOT set'})`);
  })).catch(e => { console.error('start failed:', e.message); process.exit(1); });
  const stop = async () => { server.close(); await flushKv(); await pool.end(); process.exit(0); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
module.exports = { server, pool, init, flushKv, resendApproved };
