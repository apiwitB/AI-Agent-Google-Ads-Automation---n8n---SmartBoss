// ประวัติการแก้ไขบัญชี Google Ads (change_event · อ่านอย่างเดียว): ใคร แก้อะไร เมื่อไหร่ ผ่านทางไหน
// Google ให้ย้อนได้ 30 วัน เราเก็บสะสมไว้เอง · ไม่ส่งให้ AI เพราะมีอีเมลของคน
'use strict';

const COLS = ['customer_id', 'changed_at', 'user_email', 'client_type', 'resource_type', 'operation', 'resource_name', 'campaign_id', 'campaign_name', 'ad_group_id', 'ad_group_name', 'item_name'];
const TABLES = ['google_changes'];
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS google_changes (event_id TEXT PRIMARY KEY, ${COLS.map(c => c + ' TEXT').join(', ')}, changes TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS google_changes_at ON google_changes(changed_at);`;
const str = (v, max = 500) => (v === undefined || v === null || v === '' ? null : String(v).slice(0, max));

async function ingest(S, tx, body) {
  const customer_id = String(body.customer_id || '').replace(/-/g, ''), rows = body.rows || [];
  if (!customer_id) return { error: 'ต้องส่ง customer_id' };
  if (rows.length > 5000) return { error: 'ส่งได้ครั้งละไม่เกิน 5,000 แถว' };
  if (rows.some(r => !r.event_id || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(String(r.changed_at)))) return { error: 'ทุกแถวต้องมี event_id และ changed_at (YYYY-MM-DD HH:MM:SS)' };
  const list = [...new Map(rows.map(r => [String(r.event_id), r])).values()], all = ['event_id', ...COLS, 'changes', 'updated_at'], at = new Date().toISOString();
  await tx(async () => {
    for (let i = 0; i < list.length; i += 500) {
      const chunk = list.slice(i, i + 500);
      await S(`INSERT INTO google_changes (${all.join(', ')}) VALUES ${chunk.map(() => `(${all.map(() => '?').join(', ')})`).join(', ')} ON CONFLICT (event_id) DO UPDATE SET ${all.slice(1).map(c => `${c} = excluded.${c}`).join(', ')}`)
        .run(...chunk.flatMap(r => [String(r.event_id), customer_id, ...COLS.slice(1).map(c => str(r[c])), JSON.stringify((r.changes || []).slice(0, 20)), at]));
    }
  });
  return { rows_upserted: list.length };
}

const statusOf = r => r.changes.find(c => c.field === 'status');
// แคมเปญที่ตอนนี้หยุดอยู่ และรายการที่ทำให้หยุด (ดูการเปลี่ยนสถานะครั้งล่าสุดของแต่ละแคมเปญ)
function pausedBy(rows) {
  const last = new Map();
  for (const r of rows) if (r.resource_type === 'CAMPAIGN' && r.campaign_id && statusOf(r) && !last.has(r.campaign_id)) last.set(r.campaign_id, r);
  return [...last.values()].filter(r => statusOf(r).to === 'PAUSED');
}

async function report(S, { from, to, campaign_id = '', ad_group_id = '' }, sync) {
  const end = new Date(Date.parse(to) + 864e5).toISOString().slice(0, 10);
  const raw = (await S('SELECT * FROM google_changes ORDER BY changed_at DESC LIMIT 5000').all()).map(r => ({ ...r, changes: JSON.parse(r.changes) }));
  // Google ส่งเฉพาะช่องที่เปลี่ยน จึงไม่มีชื่อของคีย์เวิร์ด/โฆษณา และงบไม่บอกแคมเปญ → หาจากข้อมูลที่ sync ไว้
  const names = async (sql, key) => new Map((await S(sql).all()).map(r => [String(r[key]), r]));
  const kw = raw.some(r => /CRITERION/.test(r.resource_type)) ? await names('SELECT DISTINCT ON (criterion_id) criterion_id, text FROM keyword_daily ORDER BY criterion_id, date DESC', 'criterion_id') : new Map();
  const ad = raw.some(r => r.resource_type === 'AD_GROUP_AD') ? await names('SELECT DISTINCT ON (ad_id) ad_id, name FROM ad_daily ORDER BY ad_id, date DESC', 'ad_id') : new Map();
  const budgets = new Map();
  if (raw.some(r => r.resource_type === 'CAMPAIGN_BUDGET')) for (const c of await S('SELECT DISTINCT ON (campaign_id) campaign_id, name, extra FROM campaign_daily ORDER BY campaign_id, date DESC').all()) {
    let b = null; try { b = JSON.parse(c.extra || '{}').budget_resource; } catch { /* ไม่มี extra */ }
    if (b) budgets.set(b, [...(budgets.get(b) || []), c]);
  }
  for (const r of raw) {
    const item = String(r.resource_name || '').split('/').pop().split('~').pop(), b = budgets.get(r.resource_name);
    if (b && !r.campaign_id) { r.campaign_id = String(b[0].campaign_id); r.campaign_name = b.map(c => c.name).join(', '); }
    if (!r.item_name) r.item_name = (/CRITERION/.test(r.resource_type) ? kw.get(item)?.text : r.resource_type === 'AD_GROUP_AD' ? ad.get(item)?.name : null) || null;
  }
  const rows = raw.filter(r => r.changed_at >= from && r.changed_at < end && (!campaign_id || r.campaign_id === campaign_id) && (!ad_group_id || r.ad_group_id === ad_group_id));
  const out = ({ customer_id, updated_at, resource_name, ...r }) => r;
  return { sync, total: raw.length, first: raw.at(-1)?.changed_at || null, paused: pausedBy(raw).map(out), count: rows.length, rows: rows.slice(0, 300).map(out) };
}

module.exports = { SCHEMA, TABLES, ingest, report };
