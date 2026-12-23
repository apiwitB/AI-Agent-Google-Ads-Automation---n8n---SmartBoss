// GA4 (ข้อมูลพฤติกรรมบนเว็บ) แยกจากข้อมูลโฆษณาทั้งหมด: ตารางของตัวเอง, ทางรับของตัวเอง, หน้าเว็บของตัวเอง
// ตัวเลขจากที่นี่ไม่ถูกรวมกับยอด Google Ads และไม่ส่งให้ AI / Rule Engine
'use strict';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS ga4_daily (property_id TEXT NOT NULL, date TEXT NOT NULL, host TEXT NOT NULL, source_medium TEXT NOT NULL, campaign_id TEXT NOT NULL, landing_page TEXT NOT NULL,
    sessions BIGINT NOT NULL DEFAULT 0, engaged_sessions BIGINT NOT NULL DEFAULT 0, key_events DOUBLE PRECISION NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
    PRIMARY KEY (property_id, date, host, source_medium, campaign_id, landing_page));
  CREATE INDEX IF NOT EXISTS ga4_daily_date ON ga4_daily(date);
  ALTER TABLE ga4_daily ADD COLUMN IF NOT EXISTS engagement_seconds DOUBLE PRECISION NOT NULL DEFAULT 0;
  CREATE TABLE IF NOT EXISTS ga4_breakdown (property_id TEXT NOT NULL, date TEXT NOT NULL, host TEXT NOT NULL, source_medium TEXT NOT NULL, kind TEXT NOT NULL, value TEXT NOT NULL,
    sessions BIGINT NOT NULL DEFAULT 0, engaged_sessions BIGINT NOT NULL DEFAULT 0, key_events DOUBLE PRECISION NOT NULL DEFAULT 0, engagement_seconds DOUBLE PRECISION NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
    PRIMARY KEY (property_id, date, host, source_medium, kind, value));
  CREATE INDEX IF NOT EXISTS ga4_breakdown_date ON ga4_breakdown(date);
  CREATE TABLE IF NOT EXISTS ga4_line_clicks (property_id TEXT NOT NULL, date TEXT NOT NULL, source_medium TEXT NOT NULL, landing_page TEXT NOT NULL, link_url TEXT NOT NULL, link_name TEXT, is_customer BOOLEAN NOT NULL DEFAULT false, clicks BIGINT NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
    PRIMARY KEY (property_id, date, source_medium, landing_page, link_url));
  CREATE INDEX IF NOT EXISTS ga4_line_clicks_date ON ga4_line_clicks(date);
  CREATE TABLE IF NOT EXISTS gtm_tags (container_id TEXT NOT NULL, tag_id TEXT NOT NULL, container_name TEXT, version TEXT, name TEXT, type TEXT, destination TEXT, event_name TEXT, triggers TEXT, paused BOOLEAN NOT NULL DEFAULT false, updated_at TEXT NOT NULL, PRIMARY KEY (container_id, tag_id));`;

const KEYS = ['property_id', 'date', 'host', 'source_medium', 'campaign_id', 'landing_page'];
const VALS = ['sessions', 'engaged_sessions', 'key_events', 'engagement_seconds'];
const B_KEYS = ['property_id', 'date', 'host', 'source_medium', 'kind', 'value'];
const KINDS = ['event', 'device', 'visitor', 'area'];
const n = v => Number(v) || 0;
const bare = h => String(h || '').toLowerCase().replace(/^www\./, '');

// body = { property_id, rows: [...ยอดตามแหล่งที่มา/แคมเปญ/หน้า], breakdowns: [...{ kind: event|device|visitor|area, value }] }
async function ingest(S, tx, body) {
  const property = String(body.property_id || '');
  if (!property) return { error: 'ต้องส่ง property_id' };
  if (!Array.isArray(body.rows)) return { error: 'ต้องส่ง rows เป็น array' };
  const extra = body.breakdowns || [];
  if (body.rows.length > 5000 || extra.length > 5000) return { error: 'ส่งได้ครั้งละไม่เกิน 5,000 แถว' };
  const text = v => String(v || '(not set)').slice(0, 500);
  const build = (input, keys, shape) => {
    const byKey = new Map();
    for (let i = 0; i < input.length; i++) {
      const r = input[i] || {};
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r.date))) return { error: `แถวที่ ${i + 1} date ต้องเป็น YYYY-MM-DD` };
      const row = { property_id: property, date: r.date, host: text(r.host), source_medium: text(r.source_medium), ...shape(r) };
      if (row.kind !== undefined && !KINDS.includes(row.kind)) return { error: `แถวที่ ${i + 1} kind ต้องเป็น ${KINDS.join(' | ')}` };
      for (const v of VALS) row[v] = n(r[v]);
      byKey.set(keys.map(k => row[k]).join('|'), row);
    }
    return { list: [...byKey.values()] };
  };
  const main = build(body.rows, KEYS, r => ({ campaign_id: text(r.campaign_id), landing_page: text(r.landing_page) }));
  if (main.error) return main;
  const more = build(extra, B_KEYS, r => ({ kind: String(r.kind), value: text(r.value) }));
  if (more.error) return more;
  const at = new Date().toISOString();
  const write = async (table, keys, list) => {
    const cols = [...keys, ...VALS, 'updated_at'];
    for (let i = 0; i < list.length; i += 500) {
      const chunk = list.slice(i, i + 500);
      await S(`INSERT INTO ${table} (${cols.join(', ')}) VALUES ${chunk.map(() => `(${cols.map(() => '?').join(', ')})`).join(', ')}
        ON CONFLICT (${keys.join(', ')}) DO UPDATE SET ${[...VALS, 'updated_at'].map(c => `${c} = excluded.${c}`).join(', ')}`)
        .run(...chunk.flatMap(row => cols.map(c => (c === 'updated_at' ? at : row[c]))));
    }
  };
  await tx(async () => { await write('ga4_daily', KEYS, main.list); await write('ga4_breakdown', B_KEYS, more.list); });
  return { rows_upserted: main.list.length, breakdown_rows: more.list.length };
}

function total(rows) {
  const t = { sessions: 0, engaged_sessions: 0, key_events: 0, engagement_seconds: 0 };
  for (const r of rows) for (const v of VALS) t[v] += n(r[v]);
  t.key_events = Math.round(t.key_events * 100) / 100;
  t.engagement_rate = t.sessions ? t.engaged_sessions / t.sessions : null;
  t.key_event_rate = t.sessions ? t.key_events / t.sessions : null;
  t.seconds_per_session = t.sessions ? t.engagement_seconds / t.sessions : null;
  return t;
}
function group(rows, keyFn, limit = 20) {
  const m = new Map();
  for (const r of rows) { const k = keyFn(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  return [...m].map(([key, rs]) => ({ key, ...total(rs) })).sort((a, b) => b.sessions - a.sessions).slice(0, limit);
}

// รายงานหน้าเว็บ · is_test = โดเมนใน GA4 ไม่ตรงกับโดเมนที่โฆษณาพาคนไป (เกินครึ่งของ session)
async function report(S, days) {
  const last = (await S('SELECT MAX(date) AS d, MAX(updated_at) AS at FROM ga4_daily').get()) || {};
  const urls = await S('SELECT DISTINCT final_url FROM ad_daily WHERE final_url IS NOT NULL').all();
  const ad_hosts = [...new Set(urls.map(u => { try { return new URL(u.final_url).hostname; } catch { return ''; } }).filter(Boolean))];
  if (!last.d) return { has_data: false, ad_hosts };
  const to = last.d, from = new Date(Date.parse(to) - (days - 1) * 864e5).toISOString().slice(0, 10);
  const rows = await S('SELECT * FROM ga4_daily WHERE date BETWEEN ? AND ?').all(from, to);
  const names = new Map((await S('SELECT DISTINCT campaign_id, name FROM campaign_daily').all()).map(r => [r.campaign_id, r.name]));
  const adSet = new Set(ad_hosts.map(bare)), totals = total(rows);
  const matched = rows.filter(r => adSet.has(bare(r.host))).reduce((s, r) => s + n(r.sessions), 0);
  const paid = rows.filter(r => r.source_medium === 'google / cpc');
  const extra = await S('SELECT * FROM ga4_breakdown WHERE date BETWEEN ? AND ?').all(from, to);
  // แต่ละชุดมียอดรวม (all) และยอดจากโฆษณา (paid_*) ให้เทียบกัน
  const split = (kind, limit = 12) => {
    const list = extra.filter(r => r.kind === kind);
    const ad = new Map(group(list.filter(r => r.source_medium === 'google / cpc'), r => r.value, 1000).map(x => [x.key, x]));
    const sorted = group(list, r => r.value, 1000).sort((a, b) => (kind === 'event' ? b.key_events - a.key_events : b.sessions - a.sessions)).slice(0, limit);
    return sorted.map(x => ({ ...x, paid_sessions: ad.get(x.key)?.sessions || 0, paid_key_events: ad.get(x.key)?.key_events || 0 }));
  };
  const first = rows.reduce((m, r) => (r.date < m ? r.date : m), to);
  return {
    has_data: true, period: { from: first, to, days: Math.round((Date.parse(to) - Date.parse(first)) / 864e5) + 1 }, events: split('event', 20), devices: split('device'), visitors: split('visitor'), areas: split('area', 15), updated_at: last.at, ad_hosts,
    matched_share: totals.sessions ? matched / totals.sessions : 0, is_test: !(totals.sessions && matched / totals.sessions >= 0.5),
    line: await lineReport(S, first, to, rows),
    totals, paid: total(paid),
    daily: group(rows, r => r.date, 400).sort((a, b) => a.key.localeCompare(b.key)),
    hosts: group(rows, r => r.host), sources: group(rows, r => r.source_medium),
    campaigns: group(paid, r => r.campaign_id).map(c => ({ ...c, name: names.get(c.key) || null })),
    landing_pages: group(rows, r => r.host + r.landing_page)
  };
}

// ---------- กด LINE แยกตามลิงก์ ----------
// ใช้แทน key event "Add LINE" ซึ่งนับแค่ลิงก์เดียว · is_customer = ลิงก์ที่เปิดไป LINE ของลูกค้า (ตั้งใน W6: line_customer_links)
async function ingestLine(S, tx, body) {
  const property = String(body.property_id || '');
  if (!property) return { error: 'ต้องส่ง property_id' };
  if (!Array.isArray(body.rows) || body.rows.length > 5000) return { error: 'ต้องส่ง rows เป็น array ไม่เกิน 5,000 แถว' };
  if (body.rows.some(r => !r || !r.link_url || !/^\d{4}-\d{2}-\d{2}$/.test(String(r.date)))) return { error: 'ทุกแถวต้องมี link_url และ date แบบ YYYY-MM-DD' };
  const K = ['property_id', 'date', 'source_medium', 'landing_page', 'link_url'], V = ['link_name', 'is_customer', 'clicks', 'updated_at'], cols = [...K, ...V], at = new Date().toISOString();
  const byKey = new Map();
  for (const r of body.rows) { const row = { property_id: property, date: r.date, source_medium: String(r.source_medium || '(not set)'), landing_page: String(r.landing_page || '(not set)').slice(0, 500), link_url: String(r.link_url).slice(0, 300), link_name: r.link_name ? String(r.link_name).slice(0, 100) : null, is_customer: !!r.is_customer, clicks: n(r.clicks), updated_at: at }; byKey.set(K.map(k => row[k]).join('|'), row); }
  const list = [...byKey.values()];
  await tx(async () => {
    for (let i = 0; i < list.length; i += 500) { const chunk = list.slice(i, i + 500);
      await S(`INSERT INTO ga4_line_clicks (${cols.join(', ')}) VALUES ${chunk.map(() => `(${cols.map(() => '?').join(', ')})`).join(', ')} ON CONFLICT (${K.join(', ')}) DO UPDATE SET ${V.map(c => `${c} = excluded.${c}`).join(', ')}`).run(...chunk.flatMap(r => cols.map(c => r[c]))); }
  });
  return { rows_upserted: list.length };
}
// ga4Rows = แถวของช่วงเดียวกัน ใช้เป็นตัวหาร (เข้าเว็บด้วยหน้านี้กี่ครั้ง)
async function lineReport(S, from, to, ga4Rows) {
  const rows = await S('SELECT * FROM ga4_line_clicks WHERE date BETWEEN ? AND ?').all(from, to);
  if (!rows.length) return null;
  const paid = r => r.source_medium === 'google / cpc', sum = l => l.reduce((s, r) => s + n(r.clicks), 0), cust = rows.filter(r => r.is_customer);
  const by = (list, key) => { const m = new Map(); for (const r of list) { const k = key(r); (m.get(k) || m.set(k, []).get(k)).push(r); } return [...m]; };
  const days = new Set(rows.map(r => r.date)), sess = new Map(by(ga4Rows.filter(r => days.has(r.date)), r => r.landing_page).map(([k, l]) => [k, { all: l.reduce((s, r) => s + n(r.sessions), 0), paid: l.filter(paid).reduce((s, r) => s + n(r.sessions), 0) }]));
  return {
    customer: sum(cust), customer_paid: sum(cust.filter(paid)),
    // จาก Facebook / Instagram ทั้งหมด แยกไม่ได้ว่าโฆษณาหรือโพสต์ (ลิงก์โฆษณายังไม่มี UTM)
    customer_social: sum(cust.filter(r => /facebook|instagram|^(fb|ig)\b/i.test(r.source_medium))),
    links: by(rows, r => r.link_url).map(([url, l]) => ({ url, name: l.at(-1).link_name, is_customer: l.at(-1).is_customer, clicks: sum(l), paid: sum(l.filter(paid)) })).sort((a, b) => b.clicks - a.clicks),
    pages: by(cust, r => r.landing_page).map(([page, l]) => { const s = sess.get(page) || { all: 0, paid: 0 }, c = sum(l), p = sum(l.filter(paid)); return { page, clicks: c, paid: p, sessions: s.all, paid_sessions: s.paid, rate: s.all ? c / s.all : null, paid_rate: s.paid ? p / s.paid : null }; }).sort((a, b) => b.clicks - a.clicks).slice(0, 20)
  };
}

// ---------- Tag บนเว็บ (Google Tag Manager รุ่นที่เผยแพร่อยู่) ----------
// body = { container_id, container_name, version, tags: [{ tag_id, name, type, destination, event_name, triggers: [], paused }] } · เขียนแทนชุดเดิมทั้งหมด (tag ที่ถูกลบจะหายไปด้วย)
async function ingestTags(S, tx, body) {
  const id = String(body.container_id || '');
  if (!/^GTM-[A-Z0-9]+$/.test(id)) return { error: 'ต้องส่ง container_id แบบ GTM-XXXX' };
  if (!Array.isArray(body.tags) || body.tags.some(t => !t || !t.tag_id)) return { error: 'ต้องส่ง tags เป็น array และทุกตัวต้องมี tag_id' };
  const list = [...new Map(body.tags.map(t => [String(t.tag_id), t])).values()], at = new Date().toISOString(), s = v => (v === undefined || v === null || v === '' ? null : String(v).slice(0, 500));
  await tx(async () => {
    await S('DELETE FROM gtm_tags WHERE container_id = ?').run(id);
    for (const t of list) await S('INSERT INTO gtm_tags (container_id, tag_id, container_name, version, name, type, destination, event_name, triggers, paused, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, String(t.tag_id), s(body.container_name), s(body.version), s(t.name), s(t.type), s(t.destination), s(t.event_name), JSON.stringify((t.triggers || []).map(String)), !!t.paused, at);
  });
  return { tags: list.length };
}
async function tagReport(S) {
  const tags = (await S('SELECT * FROM gtm_tags ORDER BY paused, type, name').all()).map(t => ({ ...t, triggers: JSON.parse(t.triggers || '[]') }));
  const live = tags.filter(t => !t.paused), warnings = [];
  // ส่งค่าเดียวกัน ไปที่เดียวกัน จากการกดเดียวกัน = อาจนับสองครั้ง
  const same = new Map();
  for (const t of live.filter(t => t.destination && ['awct', 'gaawe'].includes(t.type))) for (const tr of t.triggers) { const k = [t.type, t.destination, t.event_name, tr].join('|'); same.set(k, [...(same.get(k) || []), t.name]); }
  for (const names of same.values()) if (names.length > 1) warnings.push({ kind: 'duplicate', names });
  const ga = [...new Set(live.map(t => t.destination).filter(d => /^G-/.test(d || '')))];
  if (ga.length > 1) warnings.push({ kind: 'many_ga4', names: ga });
  // event ที่ทุก tag หยุดหมด = ไม่มีใครนับแล้ว
  const on = new Set(live.map(t => t.event_name).filter(Boolean));
  const off = [...new Set(tags.filter(t => t.paused && t.type === 'gaawe' && t.event_name && !on.has(t.event_name)).map(t => t.event_name))];
  if (off.length) warnings.push({ kind: 'paused_event', names: off });
  return { list: tags, warnings, updated_at: tags[0]?.updated_at || null };
}

module.exports = { SCHEMA, ingest, report, ingestTags, tagReport, ingestLine };
