// สร้าง workflows/smartboss-ads-step1-sync-analyze.json
// ขั้นที่ 1: ดึงข้อมูล Google Ads (อ่านอย่างเดียว) → ส่งเข้า Smartboss (/ingest/*) → วิเคราะห์ตาม skill ad-performance-report → เก็บที่ /analyses
// แล้ว AI เขียนคำแนะนำ + executive summary (อ่านอย่างเดียว, scripts/lib/ai-recommend-nodes.js) · การสร้างคำขอปรับ (proposal) ไม่อยู่ใน Step 1
// ใช้: node scripts/build-step1-workflow.js
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { addAiRecommend, aiNames } = require('./lib/ai-recommend-nodes');
const { GOOGLE, addLabels, aiLabels } = require('./lib/step1-node-notes');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'workflows', 'smartboss-ads-step1-sync-analyze.json');
const analyzer = fs.readFileSync(path.join(ROOT, 'workflows', 'code', 'ad-performance-analyze.js'), 'utf8')
  .replace(/^if \(typeof module[^\n]*\n?/m, '');

const id = name => crypto.createHash('md5').update('step1:' + name).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*/, '$1-$2-$3-$4-$5');
const nodes = [];
const connections = {};
function node(name, type, typeVersion, position, parameters, extra = {}) { nodes.push({ id: id(name), name, type, typeVersion, position, parameters, ...extra }); return name; }
function link(from, to, output = 0) {
  connections[from] = connections[from] || { main: [] };
  while (connections[from].main.length <= output) connections[from].main.push([]);
  connections[from].main[output].push({ node: to, type: 'main', index: 0 });
}
function chain(...names) { for (let i = 0; i < names.length - 1; i++) link(names[i], names[i + 1]); }
function sticky(name, position, width, height, color, content) { nodes.push({ id: id(name), name, type: 'n8n-nodes-base.stickyNote', typeVersion: 1, position, parameters: { content, width, height, color } }); }

const CFG = "$('Pipeline Config').first().json";
const CTX = "$('Run Context').first().json";
const SB = { authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth' };
const SB_CRED = { credentials: { httpHeaderAuth: { name: 'Smartboss Ads API' } } };

// ---------- triggers + config ----------
node('Manual Run', 'n8n-nodes-base.manualTrigger', 1, [0, 200], {});
node('Daily 06:00', 'n8n-nodes-base.scheduleTrigger', 1.2, [0, 400], { rule: { interval: [{ triggerAtHour: 6 }] } });
const cfg = [
  ['smartboss_base_url', 'http://smartboss-mock:8080', 'string'],
  ['customer_id', '', 'string'],
  ['login_customer_id', '', 'string'],
  ['ads_api_version', 'v26', 'string'],
  ['run_sync', true, 'boolean'],
  ['enable_google', true, 'boolean'],
  ['sync_days', 60, 'number'],
  ['analysis_days', 30, 'number'],
  ['primary_kpi', 'auto', 'string']
];
node('Pipeline Config', 'n8n-nodes-base.set', 3.4, [220, 300], { assignments: { assignments: cfg.map(([name, value, type], i) => ({ id: 'c' + i, name, value, type })) }, options: {} });
node('Run Context', 'n8n-nodes-base.code', 2, [440, 300], { jsCode: `// คำนวณช่วงวันที่ (เวลาไทย นับถึงเมื่อวาน) และตรวจค่าที่จำเป็น
const cfg = ${CFG};
const customer_id = String(cfg.customer_id || '').replace(/-/g, '');
if (!/^\\d{10}$/.test(customer_id)) throw new Error('ใส่ customer_id 10 หลักใน Pipeline Config ก่อน');
const syncDays = Math.max(1, Number(cfg.sync_days) || 60);
const analysisDays = Math.max(1, Number(cfg.analysis_days) || 30);
const today = $now.setZone('Asia/Bangkok').startOf('day');
const d = n => today.minus({ days: n }).toFormat('yyyy-MM-dd');
return [{ json: {
  customer_id,
  login_customer_id: String(cfg.login_customer_id || '').replace(/-/g, ''),
  sync_from: d(syncDays), sync_to: d(1),
  analysis_from: d(analysisDays), analysis_to: d(1),
  // ช่วงเทียบ = analysis_days ก่อนหน้า ต้องมีข้อมูลด้วย จึงควรตั้ง sync_days >= analysis_days * 2
  comparison_covered: syncDays >= analysisDays * 2,
  started_at: $now.toISO()
} }];` });
node('Run Sync?', 'n8n-nodes-base.if', 2.2, [660, 300], {
  conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 }, conditions: [{ id: 'rs', leftValue: `={{ ${CFG}.run_sync }}`, rightValue: true, operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {}
});
link('Manual Run', 'Pipeline Config'); link('Daily 06:00', 'Pipeline Config');
chain('Pipeline Config', 'Run Context', 'Run Sync?');

// ---------- Google Ads row (อ่านอย่างเดียว: googleAds:searchStream) ----------
node('Google Ads Enabled?', 'n8n-nodes-base.if', 2.2, [880, 120], {
  conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 }, conditions: [{ id: 'ge', leftValue: `={{ ${CFG}.enable_google }}`, rightValue: true, operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {}
});
link('Run Sync?', 'Google Ads Enabled?', 0);

function gaql(name, pos, query, executeOnce) {
  const q = query.replace(/\s+/g, ' ').trim();
  const body = `={{ JSON.stringify({ query: ${JSON.stringify(q)}.replace('{FROM}', ${CTX}.sync_from).replace('{TO}', ${CTX}.sync_to) }) }}`;
  return node(name, 'n8n-nodes-base.httpRequest', 4.4, pos, {
    method: 'POST',
    url: `=https://googleads.googleapis.com/{{ ${CFG}.ads_api_version }}/customers/{{ ${CTX}.customer_id }}/googleAds:searchStream`,
    authentication: 'predefinedCredentialType', nodeCredentialType: 'googleApi',
    sendHeaders: true, specifyHeaders: 'json',
    jsonHeaders: `={{ JSON.stringify(${CTX}.login_customer_id ? { 'login-customer-id': ${CTX}.login_customer_id } : {}) }}`,
    sendBody: true, specifyBody: 'json', jsonBody: body, options: {}
  }, { alwaysOutputData: true, ...(executeOnce ? { executeOnce: true } : {}) });
}
const MAP_HEAD = `const cid = ${CTX}.customer_id;
const res = $input.all().flatMap(i => Array.isArray(i.json.results) ? i.json.results : []);
const n = v => (v === undefined || v === null ? 0 : Number(v));
const nn = v => (v === undefined || v === null ? null : Number(v));
const s = v => (v === undefined || v === null ? null : String(v));`;
const MAP_TAIL = `// แบ่งส่งครั้งละไม่เกิน 5,000 แถว (ข้อจำกัดของ Smartboss)
const out = [];
for (let i = 0; i < rows.length; i += 5000) out.push({ json: { customer_id: cid, rows: rows.slice(i, i + 5000) } });
return out.length ? out : [{ json: { customer_id: cid, rows: [] } }];`;
const METRICS = `impressions: n(r.metrics?.impressions), clicks: n(r.metrics?.clicks), cost_micros: n(r.metrics?.costMicros),
    conversions: n(r.metrics?.conversions), conversions_value: n(r.metrics?.conversionsValue)`;
function mapper(name, pos, rowExpr) { return node(name, 'n8n-nodes-base.code', 2, pos, { jsCode: `${MAP_HEAD}\nconst rows = res.map(r => (${rowExpr}));\n${MAP_TAIL}` }); }
function sender(name, pos, pathName) {
  return node(name, 'n8n-nodes-base.httpRequest', 4.4, pos, { method: 'POST', url: `={{ ${CFG}.smartboss_base_url }}/api/agent/ads/${pathName}`, ...SB, sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json) }}', options: {} }, SB_CRED);
}

const Y = 120;
gaql('Fetch Account', [1100, Y], 'SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone FROM customer');
node('Map Account', 'n8n-nodes-base.code', 2, [1320, Y], { jsCode: `const r = $input.all().flatMap(i => i.json.results || [])[0];
if (!r) throw new Error('อ่านข้อมูลบัญชีจาก Google Ads ไม่ได้');
return [{ json: { accounts: [{ customer_id: String(r.customer.id), name: r.customer.descriptiveName || null, currency_code: r.customer.currencyCode || null, time_zone: r.customer.timeZone || null }] } }];` });
sender('Send Account', [1540, Y], 'accounts');

gaql('Fetch Campaign Daily', [1760, Y], `SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, campaign.primary_status, campaign.bidding_strategy_type,
  campaign_budget.amount_micros, segments.date, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value,
  metrics.search_impression_share, metrics.search_budget_lost_impression_share, metrics.search_rank_lost_impression_share,
  metrics.top_impression_percentage, metrics.absolute_top_impression_percentage
  FROM campaign WHERE segments.date BETWEEN '{FROM}' AND '{TO}'`, true);
mapper('Map Campaign Rows', [1980, Y], `{
    campaign_id: s(r.campaign?.id), name: s(r.campaign?.name), status: s(r.campaign?.status), channel_type: s(r.campaign?.advertisingChannelType),
    primary_status: s(r.campaign?.primaryStatus), bidding_strategy_type: s(r.campaign?.biddingStrategyType),
    daily_budget_micros: nn(r.campaignBudget?.amountMicros), date: r.segments?.date,
    ${METRICS},
    search_impr_share: nn(r.metrics?.searchImpressionShare), search_budget_lost_is: nn(r.metrics?.searchBudgetLostImpressionShare),
    search_rank_lost_is: nn(r.metrics?.searchRankLostImpressionShare), top_impr_pct: nn(r.metrics?.topImpressionPercentage),
    abs_top_impr_pct: nn(r.metrics?.absoluteTopImpressionPercentage)
  }`);
sender('Send Campaign Rows', [2200, Y], 'ingest/campaigns');

gaql('Fetch Ad Group Daily', [2420, Y], `SELECT ad_group.id, ad_group.name, ad_group.status, campaign.id, segments.date,
  metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value,
  metrics.top_impression_percentage, metrics.absolute_top_impression_percentage
  FROM ad_group WHERE segments.date BETWEEN '{FROM}' AND '{TO}'`, true);
mapper('Map Ad Group Rows', [2640, Y], `{
    ad_group_id: s(r.adGroup?.id), campaign_id: s(r.campaign?.id), name: s(r.adGroup?.name), status: s(r.adGroup?.status), date: r.segments?.date,
    ${METRICS},
    top_impr_pct: nn(r.metrics?.topImpressionPercentage), abs_top_impr_pct: nn(r.metrics?.absoluteTopImpressionPercentage)
  }`);
sender('Send Ad Group Rows', [2860, Y], 'ingest/ad-groups');

gaql('Fetch Keyword Daily', [3080, Y], `SELECT ad_group_criterion.criterion_id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, ad_group_criterion.status,
  ad_group.id, campaign.id, segments.date, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value
  FROM keyword_view WHERE segments.date BETWEEN '{FROM}' AND '{TO}' AND metrics.impressions > 0`, true);
mapper('Map Keyword Rows', [3300, Y], `{
    criterion_id: s(r.adGroupCriterion?.criterionId), ad_group_id: s(r.adGroup?.id), campaign_id: s(r.campaign?.id),
    text: s(r.adGroupCriterion?.keyword?.text), match_type: s(r.adGroupCriterion?.keyword?.matchType), status: s(r.adGroupCriterion?.status), date: r.segments?.date,
    ${METRICS}
  }`);
sender('Send Keyword Rows', [3520, Y], 'ingest/keywords');

gaql('Fetch Search Terms Daily', [3740, Y], `SELECT search_term_view.search_term, ad_group.id, campaign.id, segments.date,
  metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value
  FROM search_term_view WHERE segments.date BETWEEN '{FROM}' AND '{TO}' AND metrics.impressions > 0`, true);
mapper('Map Search Term Rows', [3960, Y], `{
    search_term: s(r.searchTermView?.searchTerm), ad_group_id: s(r.adGroup?.id), campaign_id: s(r.campaign?.id), date: r.segments?.date,
    ${METRICS}
  }`);
sender('Send Search Term Rows', [4180, Y], 'ingest/search-terms');

node('Summarize Sync', 'n8n-nodes-base.code', 2, [4400, Y], { jsCode: `const ctx = ${CTX};
const count = name => $(name).all().reduce((sum, i) => sum + (i.json.rows || []).length, 0);
const rows = ['Map Campaign Rows', 'Map Ad Group Rows', 'Map Keyword Rows', 'Map Search Term Rows'].reduce((sum, n) => sum + count(n), 0);
return [{ json: { platform: 'google', customer_id: ctx.customer_id, from: ctx.sync_from, to: ctx.sync_to, status: 'success', rows_upserted: rows, duration_ms: Date.now() - Date.parse(ctx.started_at) } }];` }, { executeOnce: true });
sender('Complete Sync', [4620, Y], 'ingest/complete');
link('Google Ads Enabled?', 'Fetch Account', 0);
chain('Fetch Account', 'Map Account', 'Send Account', 'Fetch Campaign Daily', 'Map Campaign Rows', 'Send Campaign Rows', 'Fetch Ad Group Daily', 'Map Ad Group Rows', 'Send Ad Group Rows',
  'Fetch Keyword Daily', 'Map Keyword Rows', 'Send Keyword Rows', 'Fetch Search Terms Daily', 'Map Search Term Rows', 'Send Search Term Rows', 'Summarize Sync', 'Complete Sync');

// ---------- Analyze row ----------
const A = 640;
node('Analysis Window', 'n8n-nodes-base.code', 2, [1100, A], { jsCode: `const ctx = ${CTX};
return [{ json: { customer_id: ctx.customer_id, from: ctx.analysis_from, to: ctx.analysis_to } }];` }, { executeOnce: true });
node('Get Google Report', 'n8n-nodes-base.httpRequest', 4.4, [1320, A], {
  method: 'GET', url: `={{ ${CFG}.smartboss_base_url }}/api/agent/ads/report?customer_id={{ $json.customer_id }}&from={{ $json.from }}&to={{ $json.to }}&compare=previous`, ...SB, options: {}
}, SB_CRED);
node('Analyze Ad Performance', 'n8n-nodes-base.code', 2, [1540, A], { jsCode: `// skill: ad-performance-report (.claude/skills/ad-performance-report/SKILL.md)
// โค้ดนี้สร้างจาก workflows/code/ad-performance-analyze.js ด้วย scripts/build-step1-workflow.js ห้ามแก้ตรงนี้ ให้แก้ที่ไฟล์ต้นทางแล้ว build ใหม่
${analyzer}
const cfg = ${CFG};
// เพิ่ม platform ในอนาคต: ใส่ { platform: 'meta', report: $('Get Meta Report').first().json } ในรายการนี้
const platforms = [];
if ($('Get Google Report').isExecuted) platforms.push({ platform: 'google', report: $('Get Google Report').first().json });
const out = analyzeAdPerformance({ platforms, customer_id: ${CTX}.customer_id, options: { primary_kpi: cfg.primary_kpi || 'auto' } });
out.customer_id = out.customer_id || ${CTX}.customer_id;
out.sync = { ran: $('Complete Sync').isExecuted, comparison_covered: ${CTX}.comparison_covered };
return [{ json: out }];` });
sender('Save Analysis', [1760, A], 'analyses');
link('Run Sync?', 'Analysis Window', 1);
link('Google Ads Enabled?', 'Analysis Window', 1);
link('Complete Sync', 'Analysis Window');
chain('Analysis Window', 'Get Google Report', 'Analyze Ad Performance', 'Save Analysis');

// ---------- sticky notes (ไทย สี 2–6) ----------
sticky('Note Config', [-40, -80], 680, 220, 4, `## ตั้งค่า (ขั้นที่ 1)
- **customer_id** เลขบัญชี 10 หลัก (ห้ามว่าง) · **login_customer_id** ใส่เมื่อเข้าผ่าน MCC
- **smartboss_base_url** = \`http://smartboss-mock:8080\` ตอนใช้ mock
- **sync_days** ย้อนหลังที่ดึง (ค่าเริ่มต้น 60) ควร ≥ analysis_days × 2 เพื่อให้มีช่วงเทียบ
- **run_sync** = false เพื่อวิเคราะห์ใหม่จากข้อมูลที่มีอยู่โดยไม่ดึง Google
- **primary_kpi** auto | ROAS | CPA (auto: ไม่มีมูลค่า conversion → CPA)`);
sticky('Note Google Row', [860, -100], 3980, 200, 5, `## แถว Google Ads: อ่านอย่างเดียว → ส่งเข้า Smartboss
ใช้ \`googleAds:searchStream\` (ไม่มี mutate) ลำดับตามเอกสาร: accounts → campaigns → ad-groups → keywords → search-terms → complete · ส่งซ้ำได้ (upsert) · credential: Google Service Account (googleApi) + Smartboss Ads API (Header Auth)
ถ้า Google ตอบ error workflow จะหยุดตรงนั้น ไม่ส่ง /ingest/complete จึงไม่มีรอบที่สำเร็จปลอม`);
sticky('Note Analyze Row', [1060, 500], 940, 300, 6, `## วิเคราะห์ตาม skill ad-performance-report
อ่าน \`/report\` (ช่วง analysis_days เทียบช่วงก่อนหน้า) → คิด gate, core metrics, เทียบเป้า/ประวัติ, ป้ายรายแคมเปญ, คีย์เวิร์ด/คำค้นที่เสียเงิน, flags → \`POST /analyses\`
ส่วนนี้ไม่ใช้ AI และไม่แต่งตัวเลข · คำแนะนำและ executive summary (Phase 3–4) ทำในกล่อง AI Recommend ถัดไป
โค้ดต้นทาง: \`workflows/code/ad-performance-analyze.js\``);
sticky('Note Future Platforms', [2060, 500], 620, 300, 2, `## เพิ่ม platform ภายหลัง (Meta / TikTok)
1. เพิ่ม \`enable_meta\` ใน Pipeline Config
2. คัดแถว Google เป็นแถวใหม่ (IF → Fetch → Map → Send \`/ingest/meta/adsets\`) ต่อระหว่าง Send Search Term Rows กับ Summarize Sync
3. ในแถววิเคราะห์ เพิ่ม Get Meta Report แล้วใส่ใน \`platforms\` ของ Analyze Ad Performance
ตัววิเคราะห์รวมหลาย platform และทำตาราง Platform Breakdown ให้แล้ว`);

const wf = { name: 'Smartboss Ads - Step 1 Sync + Analyze', nodes, connections, active: false, settings: { executionOrder: 'v1' }, pinData: {}, meta: { templateCredsSetupCompleted: false }, tags: [] };
addAiRecommend(wf, { analyze: 'Analyze Ad Performance', save: 'Save Analysis', cfg: 'Pipeline Config', idSeed: 'step1' });
const labeled = [addLabels(wf, GOOGLE, { idSeed: 'step1' }), addLabels(wf, aiLabels(aiNames('')), { color: () => 6, idSeed: 'step1' })];
if (labeled.some(l => l.conflicts.length)) console.warn('ป้ายหาที่ว่างไม่ได้: ' + labeled.flatMap(l => l.conflicts).join(', '));
fs.writeFileSync(OUT, JSON.stringify(wf, null, 2) + '\n');

// ตรวจกติกาผัง: ไม่มี :mutate, รับเส้นเข้าไม่เกิน 3
const inbound = {};
for (const c of Object.values(connections)) for (const outs of c.main || []) for (const t of outs) inbound[t.node] = (inbound[t.node] || 0) + 1;
const tooMany = Object.entries(inbound).filter(([, n]) => n > 3);
if (JSON.stringify(wf).includes(':mutate')) throw new Error('พบ :mutate');
if (tooMany.length) throw new Error('node รับเส้นเกิน 3: ' + tooMany.map(x => x[0]).join(', '));
console.log(`wrote ${path.relative(ROOT, OUT)} · ${wf.nodes.filter(n => !n.type.includes('sticky')).length} nodes`);
