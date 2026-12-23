// ตรวจชนิดข้อมูลของ body ที่ n8n (และคำสั่งในแชท) ส่งเข้า API ด้วย zod
// หน้าที่ของไฟล์นี้คือ "ชนิดข้อมูลถูกไหม" เท่านั้น · field ที่จำเป็นและกฎธุรกิจ (นโยบาย เพดาน สถานะ) ยังตรวจใน server.js
// ไม่แปลงหรือตัด field: ผ่านแล้ว server ใช้ body ตัวเดิม · field ที่ไม่ได้ระบุไว้ผ่านได้ (เก็บลง extra)
const { z } = require('zod');
z.config(z.locales.th());

const opt = s => s.nullish();
const text = opt(z.string());
const bool = opt(z.boolean());
// ตัวเลข หรือข้อความที่เป็นตัวเลข (Google ส่ง int64 มาเป็นข้อความ) · '' = ไม่มีค่า
const num = opt(z.union([z.number(), z.string().regex(/^\s*(-?\d+(\.\d+)?([eE]-?\d+)?)?\s*$/, 'ต้องเป็นตัวเลข')]));
const id = opt(z.union([z.string(), z.number()], { error: 'ต้องเป็นข้อความหรือตัวเลข' }));
const date = opt(z.union([z.literal(''), z.iso.date({ error: 'ต้องเป็นวันที่จริงแบบ YYYY-MM-DD' })]));
const obj = shape => z.looseObject(shape);
const list = item => opt(z.array(item));
const anyObj = opt(z.looseObject({}));

// ---------- ข้อมูลโฆษณา (W1) ----------
const metrics = {
  impressions: num, clicks: num, cost: num, cost_micros: num, conversions: num, conversions_value: num,
  spend: num, results: num, results_value: num
};
const row = obj({
  ...metrics, date,
  campaign_id: id, ad_group_id: id, criterion_id: id, ad_id: id, adset_id: id, adgroup_id: id,
  name: text, status: text, channel_type: text, match_type: text, ad_type: text, final_url: text,
  text, search_term: text, campaign_name: text, adset_name: text, adgroup_name: text,
  daily_budget: num, daily_budget_micros: num, cpc_bid_micros: num,
  search_impr_share: num, search_budget_lost_is: num, search_rank_lost_is: num, top_impr_pct: num, abs_top_impr_pct: num
});

const change = opt(obj({ status: text, amount: num, cpc_bid: num, daily_budget: num, budget: num, target_cpa: num, target_roas: num,
  keywords: list(z.union([z.string(), obj({ text: z.string(), match_type: text })])) }));

const schemas = {
  ingest: obj({ customer_id: id, account_id: id, rows: list(row) }),
  metaDetails: obj({ account_id: id,
    ads: list(obj({ ad_id: id, name: text, campaign_id: id, campaign_name: text, adset_name: text, status: text, title: text, body: text, thumbnail_url: text, quality_ranking: text, engagement_ranking: text, conversion_ranking: text, format: text, cta: text, link_url: text, post_id: text })),
    reach: list(obj({ level: text, entity_id: id, days: num, date_to: date, reach: num, frequency: num })),
    coverage: list(obj({ group: text, label: text, have: num, total: num, error: text })),
    ad_rows: list(obj({ ad_id: id, date, impressions: num, clicks: num, cost: num, conversions: num, video_plays: num, video_p25: num, video_p50: num, video_p75: num, video_p100: num, video_thruplay: num, link_clicks: num })),
    breakdowns: list(obj({ date, kind: text, value: text, impressions: num, clicks: num, cost: num, conversions: num, link_clicks: num })) }),
  googleChanges: obj({ customer_id: id, error: text, rows: list(obj({ event_id: id, changed_at: text, user_email: text, client_type: text, resource_type: text, operation: text, resource_name: text, campaign_id: id, campaign_name: text, ad_group_id: id, ad_group_name: text, item_name: text,
    changes: list(obj({ field: z.string(), from: z.unknown(), to: z.unknown() })) })) }),
  ga4Line: obj({ property_id: id, rows: list(obj({ date, source_medium: text, landing_page: text, link_url: text, link_name: text, is_customer: bool, clicks: num })) }),
  gtm: obj({ container_id: text, container_name: text, version: text, tags: list(obj({ tag_id: id, name: text, type: text, destination: text, event_name: text, triggers: list(z.string()), paused: bool })) }),
  ga4: obj({ property_id: id, rows: list(obj({ date, host: text, source_medium: text, campaign_id: id, landing_page: text, sessions: num, engaged_sessions: num, key_events: num, engagement_seconds: num })), breakdowns: list(obj({ date, host: text, source_medium: text, kind: text, value: text, sessions: num, engaged_sessions: num, key_events: num, engagement_seconds: num })) }),
  ingestComplete: obj({ status: text, platform: text, customer_id: id, account_id: id, from: date, to: date, error: opt(z.union([z.string(), z.looseObject({})])), rows_upserted: num, duration_ms: num }),
  accounts: obj({ accounts: list(obj({ customer_id: id, name: text, currency_code: text, time_zone: text })) }),
  summary: obj({ customer_id: id, period_from: date, period_to: date, title: text, body: text, chat_text: text, highlights: list(z.unknown()), notify: bool }),
  analysis: obj({ skill: text, skill_version: id, status: text, primary_kpi: text, customer_id: id, platforms: list(z.string()), period: opt(obj({ from: date, to: date })), compare: opt(obj({ from: date, to: date })) }),
  proposal: obj({
    type: text, customer_id: id, account_id: id, platform: text, source: text, reason: text, requested_by_user_id: id,
    campaign_id: id, ad_group_id: id, target_id: id, adset_id: id, adgroup_id: id, target_level: text,
    campaign_name: text, ad_group_name: text, target_name: text, risk: text, score: num,
    before: change, proposed: change, evidence: list(obj({}))
  }),
  result: obj({ status: text, result: z.unknown(), error: opt(z.union([z.string(), z.looseObject({})])), payload_hash: text }),
  measurement: obj({ days: num, summary: text, metrics: anyObj }),
  message: obj({ text, reply_to_message_id: id, mention_user_ids: list(z.string()) })
};

// คืน null = ผ่าน · ไม่ผ่านคืนข้อความบอกว่าผิดที่ field ไหน (ไม่เกิน 3 จุด)
function check(name, body) {
  const r = schemas[name].safeParse(body);
  if (r.success) return null;
  const at = p => p.map(x => typeof x === 'number' ? `[${x}]` : '.' + String(x)).join('').replace(/^\./, '') || 'body';
  return 'ข้อมูลไม่ถูกชนิด: ' + r.error.issues.slice(0, 3).map(i => `${at(i.path)} ${i.message}`).join(' · ');
}

module.exports = { check, schemas };
