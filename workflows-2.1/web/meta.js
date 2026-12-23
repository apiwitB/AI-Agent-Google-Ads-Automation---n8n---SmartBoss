// รายละเอียดของ Meta (อ่านอย่างเดียว): โฆษณาแต่ละชิ้น, อายุ/เพศ, ตำแหน่งที่แสดง, จังหวัด, ช่วงเวลา
// ยอดหลักระดับชุดโฆษณายังอยู่ที่ social_daily (/ingest/meta/adsets)
'use strict';

const NUMS = ['impressions', 'clicks', 'cost', 'conversions'];
const VIDEO = ['video_plays', 'video_p25', 'video_p50', 'video_p75', 'video_p100', 'video_thruplay'];
const INFO = ['name', 'campaign_id', 'campaign_name', 'adset_name', 'status', 'title', 'body', 'thumbnail_url', 'quality_ranking', 'engagement_ranking', 'conversion_ranking'];
const INFO_NEW = ['format', 'cta', 'link_url', 'post_id'];
const KINDS = ['age_gender', 'placement', 'region', 'hour'];
const dbl = cols => cols.map(c => `${c} DOUBLE PRECISION NOT NULL DEFAULT 0`).join(', ');

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS meta_breakdown_daily (account_id TEXT NOT NULL, date TEXT NOT NULL, kind TEXT NOT NULL, value TEXT NOT NULL, ${dbl(NUMS)}, updated_at TEXT NOT NULL, PRIMARY KEY (account_id, date, kind, value));
  CREATE INDEX IF NOT EXISTS meta_breakdown_date ON meta_breakdown_daily(date);
  CREATE TABLE IF NOT EXISTS meta_ad_daily (account_id TEXT NOT NULL, ad_id TEXT NOT NULL, date TEXT NOT NULL, ${dbl([...NUMS, ...VIDEO])}, updated_at TEXT NOT NULL, PRIMARY KEY (account_id, ad_id, date));
  CREATE INDEX IF NOT EXISTS meta_ad_date ON meta_ad_daily(date);
  CREATE TABLE IF NOT EXISTS meta_ads (account_id TEXT NOT NULL, ad_id TEXT NOT NULL, ${INFO.map(c => c + ' TEXT').join(', ')}, updated_at TEXT NOT NULL, PRIMARY KEY (account_id, ad_id));
  ${INFO_NEW.map(c => `ALTER TABLE meta_ads ADD COLUMN IF NOT EXISTS ${c} TEXT;`).join(' ')}
  ALTER TABLE meta_breakdown_daily ADD COLUMN IF NOT EXISTS link_clicks DOUBLE PRECISION;
  ALTER TABLE meta_ad_daily ADD COLUMN IF NOT EXISTS link_clicks DOUBLE PRECISION;
  CREATE TABLE IF NOT EXISTS meta_reach (account_id TEXT NOT NULL, level TEXT NOT NULL, entity_id TEXT NOT NULL, days INTEGER NOT NULL, date_to TEXT NOT NULL, reach DOUBLE PRECISION, frequency DOUBLE PRECISION, updated_at TEXT NOT NULL, PRIMARY KEY (account_id, level, entity_id, days));`;
INFO.push(...INFO_NEW);
const TABLES = ['meta_breakdown_daily', 'meta_ad_daily', 'meta_ads', 'meta_reach'];

const n = v => Number(v) || 0;

async function upsert(S, table, keys, cols, list, keepOld) {
  // แถวซ้ำคีย์ในคำขอเดียว: ตัวหลังทับตัวก่อน (Postgres ไม่ยอมให้ ON CONFLICT ชนแถวเดิมสองครั้ง)
  const rows = [...new Map(list.map(r => [keys.map(k => r[k]).join('|'), r])).values()], all = [...keys, ...cols, 'updated_at'], at = new Date().toISOString();
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    await S(`INSERT INTO ${table} (${all.join(', ')}) VALUES ${chunk.map(() => `(${all.map(() => '?').join(', ')})`).join(', ')} ON CONFLICT (${keys.join(', ')}) DO UPDATE SET ${[...cols, 'updated_at'].map(c => keepOld ? `${c} = COALESCE(excluded.${c}, ${table}.${c})` : `${c} = excluded.${c}`).join(', ')}`)
      .run(...chunk.flatMap(r => all.map(c => (c === 'updated_at' ? at : r[c]))));
  }
  return rows.length;
}

// body = { account_id, ads: [ข้อมูลโฆษณา], ad_rows: [ยอดรายวันต่อชิ้น], breakdowns: [{ date, kind, value, ...ยอด }] }
async function ingest(S, tx, body) {
  const account_id = String(body.account_id || '').replace(/^act_/, '');
  if (!account_id) return { error: 'ต้องส่ง account_id' };
  const ads = body.ads || [], adRows = body.ad_rows || [], br = body.breakdowns || [], reach = body.reach || [];
  if (reach.some(r => !['campaign', 'adset'].includes(r.level) || !r.entity_id || !n(r.days))) return { error: 'reach ต้องมี level (campaign | adset), entity_id และ days' };
  if ([ads, adRows, br, reach].some(x => x.length > 5000)) return { error: 'ส่งได้ครั้งละไม่เกิน 5,000 แถวต่อชุด' };
  const badDate = [...adRows, ...br].find(r => !/^\d{4}-\d{2}-\d{2}$/.test(String(r.date)));
  if (badDate) return { error: 'date ต้องเป็น YYYY-MM-DD' };
  if ([...ads, ...adRows].some(r => !r.ad_id)) return { error: 'ทุกแถวของโฆษณาต้องมี ad_id' };
  const badKind = br.find(r => !KINDS.includes(r.kind));
  if (badKind) return { error: `kind ต้องเป็น ${KINDS.join(' | ')}` };
  const nums = (r, cols) => Object.fromEntries(cols.map(c => [c, n(r[c])]));
  // คลิกลิงก์: null = รอบเก่าที่ยังไม่ได้ดึง (ต่างจาก 0)
  const link = r => (r.link_clicks === undefined || r.link_clicks === null ? null : n(r.link_clicks));
  const out = {};
  await tx(async () => {
    out.ads = await upsert(S, 'meta_ads', ['account_id', 'ad_id'], INFO, ads.map(r => ({ account_id, ad_id: String(r.ad_id), ...Object.fromEntries(INFO.map(c => [c, r[c] === undefined || r[c] === null || r[c] === '' ? null : String(r[c]).slice(0, 3000)])) })), true);
    out.ad_rows = await upsert(S, 'meta_ad_daily', ['account_id', 'ad_id', 'date'], [...NUMS, ...VIDEO, 'link_clicks'], adRows.map(r => ({ account_id, ad_id: String(r.ad_id), date: r.date, ...nums(r, [...NUMS, ...VIDEO]), link_clicks: link(r) })));
    out.breakdowns = await upsert(S, 'meta_breakdown_daily', ['account_id', 'date', 'kind', 'value'], [...NUMS, 'link_clicks'], br.map(r => ({ account_id, date: r.date, kind: r.kind, value: String(r.value || 'ไม่ทราบ').slice(0, 200), ...nums(r, NUMS), link_clicks: link(r) })));
    out.reach = await upsert(S, 'meta_reach', ['account_id', 'level', 'entity_id', 'days'], ['date_to', 'reach', 'frequency'], reach.map(r => ({ account_id, level: r.level, entity_id: String(r.entity_id), days: n(r.days), date_to: String(r.date_to), reach: n(r.reach), frequency: n(r.frequency) })));
  });
  return out;
}

const ratio = (a, b, d) => (b ? Math.round(a / b * 10 ** d) / 10 ** d : null);
// อัตราต่อคลิกลิงก์ (เทียบกับคลิกของ Google ได้ เพราะไม่รวมกดไลก์/ดูเพิ่มเติม)
const linkRates = r => (r.link_clicks === null || r.link_clicks === undefined ? { link_clicks: null, link_ctr: null, link_cpc: null, link_cvr: null }
  : { link_clicks: n(r.link_clicks), link_ctr: ratio(n(r.link_clicks), r.impressions, 4), link_cpc: ratio(r.cost, n(r.link_clicks), 2), link_cvr: ratio(r.conversions, n(r.link_clicks), 4) });
// จำนวนคนที่เห็นของช่วงที่ตรงกันพอดีเท่านั้น (บวกหรือเฉลี่ยเองไม่ได้)
async function reachFor(S, from, to) {
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
  const rows = await S('SELECT level, entity_id, reach, frequency FROM meta_reach WHERE days = ? AND date_to = ?').all(days, to), map = new Map(rows.map(r => [r.level + '|' + r.entity_id, { reach: r.reach, frequency: r.frequency }]));
  return (level, id) => map.get(level + '|' + id) || { reach: null, frequency: null };
}
const withRates = r => ({ ...r, ...linkRates(r), cpa: r.conversions ? r.cost / r.conversions : null, ctr: ratio(r.clicks, r.impressions, 4), cpc: ratio(r.cost, r.clicks, 2), cvr: ratio(r.conversions, r.clicks, 4) });
// F = ตัวกรองของรายงาน · adsetName มีค่าเมื่อเลือกชุดโฆษณา (meta_ads ไม่มี id ของชุด มีแต่ชื่อ)
async function report(S, from, to, F = {}, adsetName) {
  const campaignId = F.campaign_id;
  const sums = cols => cols.map(c => `SUM(${c}) AS ${c}`).join(', ');
  const inScope = (await S(`SELECT d.account_id, d.ad_id, ${INFO.map(c => `MAX(a.${c}) AS ${c}`).join(', ')}, ${[...NUMS, ...VIDEO, 'link_clicks'].map(c => `SUM(d.${c}) AS ${c}`).join(', ')}
    FROM meta_ad_daily d LEFT JOIN meta_ads a ON a.account_id = d.account_id AND a.ad_id = d.ad_id WHERE d.date BETWEEN ? AND ? GROUP BY d.account_id, d.ad_id ORDER BY SUM(d.cost) DESC`).all(from, to))
    .filter(r => (!campaignId || r.campaign_id === campaignId) && (adsetName === undefined || (adsetName !== null && r.adset_name === adsetName)));
  const matched = inScope.filter(r => (!F.status || String(r.status || '').toUpperCase() === F.status)
    && (!F.text || [r.name, r.campaign_name, r.adset_name].some(v => String(v ?? '').toLowerCase().includes(F.text)))
    && (!F.conv || (F.conv === 'with' ? n(r.conversions) > 0 : !(n(r.conversions) > 0))));
  const ads = matched.slice(0, 200)
    .map(r => withRates({ ...r, ...Object.fromEntries([...NUMS, ...VIDEO].map(c => [c, n(r[c])])), thumbnail_url: safeImage(r.thumbnail_url), link_url: /^https?:\/\//i.test(r.link_url || '') ? r.link_url : null, post_url: /^\d+_\d+$/.test(r.post_id || '') ? 'https://www.facebook.com/' + r.post_id : null }));
  // ชุดแยกย่อยเก็บระดับบัญชี จึงแสดงเฉพาะตอนไม่ได้เลือกแคมเปญ/ชุดโฆษณา
  const breakdowns = {};
  if (!campaignId && adsetName === undefined) {
    for (const k of KINDS) breakdowns[k] = [];
    for (const r of await S(`SELECT kind, value, ${sums([...NUMS, 'link_clicks'])} FROM meta_breakdown_daily WHERE date BETWEEN ? AND ? GROUP BY kind, value`).all(from, to)) breakdowns[r.kind]?.push(withRates({ value: r.value, link_clicks: r.link_clicks, ...Object.fromEntries(NUMS.map(c => [c, n(r[c])])) }));
    for (const k of KINDS) breakdowns[k].sort((a, b) => (k === 'hour' ? a.value.localeCompare(b.value) : b.cost - a.cost));
  }
  return { ads, breakdowns, shown: matched.length, total: inScope.length };
}
// แสดงรูปจากเซิร์ฟเวอร์รูปของ Meta เท่านั้น
function safeImage(url) {
  try { const u = new URL(url); return u.protocol === 'https:' && /(^|\.)(fbcdn\.net|cdninstagram\.com|facebook\.com)$/.test(u.hostname) ? u.href : null; } catch { return null; }
}

module.exports = { SCHEMA, TABLES, ingest, report, reachFor, linkRates };
