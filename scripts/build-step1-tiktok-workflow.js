// สร้าง workflows/smartboss-ads-step1-tiktok-sync-analyze.json
// อ่าน TikTok Ads → ส่ง daily ad-group rows เข้า Smartboss → วิเคราะห์ → POST /analyses
// TikTok จำกัด stat_time_day ไม่เกิน 30 วันต่อ request จึงดึงช่วงปัจจุบันและช่วงก่อนหน้าแยกกัน
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { addAiRecommend, aiNames } = require('./lib/ai-recommend-nodes');
const { TIKTOK, addLabels, aiLabels } = require('./lib/step1-node-notes');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'workflows', 'smartboss-ads-step1-tiktok-sync-analyze.json');
const analyzer = fs.readFileSync(path.join(ROOT, 'workflows', 'code', 'ad-performance-analyze.js'), 'utf8')
  .replace(/^if \(typeof module[^\n]*\n?/m, '');
const id = name => crypto.createHash('md5').update('step1-tiktok:' + name).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*/, '$1-$2-$3-$4-$5');
const nodes = [], connections = {};
function node(name, type, typeVersion, position, parameters, extra = {}) { nodes.push({ id: id(name), name, type, typeVersion, position, parameters, ...extra }); return name; }
function link(from, to, output = 0) { connections[from] = connections[from] || { main: [] }; while (connections[from].main.length <= output) connections[from].main.push([]); connections[from].main[output].push({ node: to, type: 'main', index: 0 }); }
function chain(...names) { for (let i = 0; i < names.length - 1; i++) link(names[i], names[i + 1]); }
function sticky(name, position, width, height, color, content) { nodes.push({ id: id(name), name, type: 'n8n-nodes-base.stickyNote', typeVersion: 1, position, parameters: { content, width, height, color } }); }

const CFG = "$('Pipeline Config').first().json";
const CTX = "$('Run Context').first().json";
const SB = { authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth' };
const SB_CRED = { credentials: { httpHeaderAuth: { name: 'Smartboss Ads API' } } };
const TT = `={{ ${CFG}.tiktok_api_base }}/{{ ${CFG}.tiktok_api_version }}`;
const TT_AUTH = { authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth' };
const TT_CRED = { credentials: { httpHeaderAuth: { name: 'TikTok Business API' } } };
const TT_PAGING = () => ({ pagination: { pagination: { paginationMode: 'updateAParameterInEachRequest', parameters: { parameters: [{ type: 'qs', name: 'page', value: '={{ Number($response.body.data?.page_info?.page ?? 1) + 1 }}' }] }, paginationCompleteWhen: 'other', completeExpression: '={{ Number($response.body.code) !== 0 || !$response.body.data?.page_info || Number($response.body.data.page_info.page) >= Number($response.body.data.page_info.total_page ?? 1) }}', limitPagesFetched: true, maxRequests: 50 } } });
const CAMPAIGN_FIELDS = '["campaign_id","campaign_name","advertiser_id","budget","budget_mode","operation_status","secondary_status","objective_type"]';
const ADGROUP_FIELDS = '["adgroup_id","adgroup_name","advertiser_id","campaign_id","budget","budget_mode","operation_status","secondary_status"]';

// ---------- triggers + config ----------
node('Manual Run', 'n8n-nodes-base.manualTrigger', 1, [0, 220], {});
node('Daily 15:00 Bangkok', 'n8n-nodes-base.scheduleTrigger', 1.2, [0, 420], { rule: { interval: [{ triggerAtHour: 15 }] } });
const cfg = [
  ['smartboss_base_url', 'http://smartboss-mock:8080', 'string'], ['enable_tiktok', false, 'boolean'],
  ['tiktok_api_base', 'https://sandbox-ads.tiktok.com/open_api', 'string'], ['tiktok_api_version', 'v1.3', 'string'],
  ['tiktok_advertiser_id', '', 'string'], ['tiktok_time_zone', 'Asia/Bangkok', 'string'],
  ['tiktok_result_metric', 'conversion', 'string'], ['tiktok_value_metric', 'total_complete_payment_rate', 'string'],
  ['sync_days', 30, 'number'], ['primary_kpi', 'auto', 'string']
];
node('Pipeline Config', 'n8n-nodes-base.set', 3.4, [220, 320], { assignments: { assignments: cfg.map(([name, value, type], i) => ({ id: 'tc' + i, name, value, type })) }, options: {} });
node('Run Context', 'n8n-nodes-base.code', 2, [440, 320], { jsCode: `// TikTok ID เป็น string เพื่อป้องกันเลข 19 หลักเสีย precision · ใช้ timezone ของบัญชีโฆษณ
const cfg = ${CFG};
const advertiser_id = String(cfg.tiktok_advertiser_id ?? '').trim();
if (!/^\\d+$/.test(advertiser_id)) throw new Error('ใส่ tiktok_advertiser_id เป็นข้อความตัวเลขใน Pipeline Config ก่อน');
const days = Math.min(30, Math.max(1, Math.floor(Number(cfg.sync_days) || 30)));
const tz = String(cfg.tiktok_time_zone || 'Asia/Bangkok');
const today = $now.setZone(tz).startOf('day');
if (!today.isValid) throw new Error('tiktok_time_zone ไม่ถูกต้อง: ' + tz);
const d = n => today.minus({ days: n }).toFormat('yyyy-MM-dd');
return [{ json: { advertiser_id, time_zone: tz, sync_from: d(days), sync_to: d(1), analysis_from: d(days), analysis_to: d(1), compare_from: d(days * 2), compare_to: d(days + 1), analysis_days: days, started_at: $now.toISO() } }];` });
node('TikTok Enabled?', 'n8n-nodes-base.if', 2.2, [660, 320], { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 }, conditions: [{ id: 'tte', leftValue: `={{ ${CFG}.enable_tiktok }}`, rightValue: true, operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} });
link('Manual Run', 'Pipeline Config'); link('Daily 15:00 Bangkok', 'Pipeline Config'); chain('Pipeline Config', 'Run Context', 'TikTok Enabled?');

// ---------- TikTok Ads read-only API ----------
function ttGet(name, pos, pathPart, query, paginated = false) {
  return node(name, 'n8n-nodes-base.httpRequest', 4.4, pos, { method: 'GET', url: `${TT}/${pathPart}`, ...TT_AUTH, sendQuery: true, queryParameters: { parameters: query.map(([name, value]) => ({ name, value })) }, options: paginated ? TT_PAGING() : {} }, { ...TT_CRED, alwaysOutputData: true, executeOnce: true, onError: 'continueRegularOutput', notes: 'อ่านอย่างเดียว · TikTok ตอบ HTTP 200 แม้ API error จึงตรวจ code ใน Build TikTok Data' });
}
const ADV = `={{ String(${CFG}.tiktok_advertiser_id ?? '').trim() }}`;
ttGet('Fetch TikTok Advertiser', [880, 120], 'advertiser/info/', [['advertiser_ids', `={{ JSON.stringify([String(${CFG}.tiktok_advertiser_id ?? '').trim()]) }}`]]);
ttGet('Fetch TikTok Campaigns', [1100, 120], 'campaign/get/', [['advertiser_id', ADV], ['fields', CAMPAIGN_FIELDS], ['page', '1'], ['page_size', '1000']], true);
ttGet('Fetch TikTok Ad Groups', [1320, 120], 'adgroup/get/', [['advertiser_id', ADV], ['fields', ADGROUP_FIELDS], ['page', '1'], ['page_size', '1000']], true);
function reportQuery(from, to) {
  const metrics = `={{ JSON.stringify([...new Set(['campaign_id', 'campaign_name', 'adgroup_name', 'spend', 'impressions', 'clicks', 'reach', 'frequency', String(${CFG}.tiktok_result_metric || 'conversion'), String(${CFG}.tiktok_value_metric || 'total_complete_payment_rate')])]) }}`;
  return [['advertiser_id', ADV], ['service_type', 'AUCTION'], ['report_type', 'BASIC'], ['data_level', 'AUCTION_ADGROUP'], ['dimensions', '["adgroup_id","stat_time_day"]'], ['metrics', metrics], ['start_date', `={{ ${CTX}.${from} }}`], ['end_date', `={{ ${CTX}.${to} }}`], ['page', '1'], ['page_size', '1000']];
}
ttGet('Fetch TikTok Current Report', [1540, 120], 'report/integrated/get/', reportQuery('sync_from', 'sync_to'), true);
ttGet('Fetch TikTok Previous Report', [1760, 120], 'report/integrated/get/', reportQuery('compare_from', 'compare_to'), true);

node('Build TikTok Data', 'n8n-nodes-base.code', 2, [1980, 120], { jsCode: String.raw`// Normalize TikTok pages once; IDs remain strings and money remains in advertiser currency units.
const cfg = ${CFG};
const ctx = ${CTX};
const n = v => (v === undefined || v === null || v === '' ? 0 : Number(v) || 0);
const r2 = v => Math.round(n(v) * 100) / 100;
const sourceNames = ['Fetch TikTok Advertiser', 'Fetch TikTok Campaigns', 'Fetch TikTok Ad Groups', 'Fetch TikTok Current Report', 'Fetch TikTok Previous Report'];
const pages = name => $(name).all().map(i => i.json || {});
const apiErrors = sourceNames.flatMap(name => pages(name).filter(p => p.error || Number(p.code) !== 0).map(p => {
  const e = p.error;
  return name + ': ' + String(p.message || e?.message || e || JSON.stringify(p)).slice(0, 300);
}));
const pageErrors = sourceNames.slice(1).flatMap(name => {
  const ps = pages(name), info = ps.at(-1)?.data?.page_info;
  return info && Number(info.total_page) > ps.length ? [name + ': อ่านได้ ' + ps.length + ' จาก ' + info.total_page + ' หน้า'] : [];
});
apiErrors.push(...pageErrors);
const list = name => pages(name).flatMap(p => Number(p.code) === 0 ? (p.data?.list || []) : []);
const info = list('Fetch TikTok Advertiser')[0] || {};
const campaignRows = list('Fetch TikTok Campaigns');
const groupRows = list('Fetch TikTok Ad Groups');
const campaignMap = new Map(campaignRows.map(c => [String(c.campaign_id ?? ''), c]));
const groupMap = new Map(groupRows.map(g => [String(g.adgroup_id ?? ''), g]));
const toReportRows = name => list(name).map(item => {
  const d = item.dimensions || {}, m = item.metrics || {};
  return { adgroup_id: String(d.adgroup_id ?? ''), date: String(d.stat_time_day ?? '').slice(0, 10), campaign_id: String(m.campaign_id ?? ''), campaign_name: String(m.campaign_name ?? ''), adgroup_name: String(m.adgroup_name ?? ''), spend: n(m.spend), impressions: n(m.impressions), clicks: n(m.clicks), reach: n(m.reach), frequency: n(m.frequency), results: n(m[String(cfg.tiktok_result_metric || 'conversion')]), value: n(m[String(cfg.tiktok_value_metric || 'total_complete_payment_rate')]) };
});
const current = toReportRows('Fetch TikTok Current Report'), previous = toReportRows('Fetch TikTok Previous Report');
const rows = apiErrors.length ? [] : current.map(r => {
  const g = groupMap.get(r.adgroup_id) || {}, c = campaignMap.get(String(g.campaign_id ?? r.campaign_id)) || {};
  const groupDaily = g.budget_mode === 'BUDGET_MODE_DAY' && n(g.budget) > 0, campaignDaily = c.budget_mode === 'BUDGET_MODE_DAY' && n(c.budget) > 0;
  const level = groupDaily ? 'adgroup' : campaignDaily ? 'campaign' : g.budget_mode === 'BUDGET_MODE_TOTAL' || c.budget_mode === 'BUDGET_MODE_TOTAL' ? 'lifetime' : 'none';
  return { date: r.date, campaign_id: String(g.campaign_id ?? r.campaign_id), campaign_name: c.campaign_name ?? r.campaign_name, adgroup_id: r.adgroup_id, adgroup_name: g.adgroup_name ?? r.adgroup_name, status: g.secondary_status ?? '', operation_status: g.operation_status ?? '', budget_level: level, daily_budget: groupDaily ? r2(g.budget) : campaignDaily ? r2(c.budget) : 0, impressions: r.impressions, reach: r.reach, frequency: r2(r.frequency), clicks: r.clicks, spend: r2(r.spend), results: r2(r.results), results_value: r2(r.value) };
});
const advertiser = String(ctx.advertiser_id);
const account = { customer_id: advertiser, name: info.name ?? info.advertiser_name ?? null, currency_code: info.currency ?? null, time_zone: ctx.time_zone };
return [{ json: { platform: 'tiktok', account_id: advertiser, customer_id: advertiser, account, from: ctx.sync_from, to: ctx.sync_to, analysis_from: ctx.analysis_from, analysis_to: ctx.analysis_to, compare_from: ctx.compare_from, compare_to: ctx.compare_to, analysis_days: ctx.analysis_days, started_at: ctx.started_at, api_errors: [...new Set(apiErrors)], rows, current, previous, campaigns: campaignRows } }];` });
node('TikTok API Data Valid?', 'n8n-nodes-base.if', 2.2, [2200, 120], { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 }, conditions: [{ id: 'tv', leftValue: '={{ $json.api_errors.length }}', rightValue: 0, operator: { type: 'number', operation: 'equals' } }], combinator: 'and' }, options: {} });
node('Build TikTok Ingest Batches', 'n8n-nodes-base.code', 2, [2420, 40], { jsCode: `const d = $('Build TikTok Data').first().json; const out = [];
for (let i = 0; i < d.rows.length; i += 5000) out.push({ json: { platform: 'tiktok', account_id: d.account_id, rows: d.rows.slice(i, i + 5000) } });
return out.length ? out : [{ json: { platform: 'tiktok', account_id: d.account_id, rows: [] } }];` });
node('Send TikTok Rows To Smartboss', 'n8n-nodes-base.httpRequest', 4.4, [2640, 40], { method: 'POST', url: `={{ ${CFG}.smartboss_base_url }}/api/agent/ads/ingest/tiktok/adgroups`, ...SB, sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json) }}', options: {} }, { ...SB_CRED, retryOnFail: true, maxTries: 3, waitBetweenTries: 1000, onError: 'continueRegularOutput', notes: 'endpoint ตามร่าง docs/tiktok-ads-api-contract.md · ต้องให้ Smartboss เปิดก่อน' });
node('Build TikTok Sync Result', 'n8n-nodes-base.code', 2, [2860, 40], { jsCode: `const d = $('Build TikTok Data').first().json;
const responses = $('Send TikTok Rows To Smartboss').all().map(i => i.json || {});
const errors = responses.flatMap((r, i) => r.error || r.ok === false ? ['ส่ง batch ' + (i + 1) + ': ' + String(r.error?.message || r.error || r.message || JSON.stringify(r)).slice(0, 300)] : []);
return [{ json: { platform: 'tiktok', account_id: d.account_id, from: d.from, to: d.to, status: errors.length ? 'failed' : 'success', error: errors.join(' | ') || undefined, rows_upserted: errors.length ? 0 : d.rows.length, duration_ms: Date.now() - Date.parse(d.started_at) } }];` }, { executeOnce: true });
node('Build TikTok Failed Sync Result', 'n8n-nodes-base.code', 2, [2420, 380], { jsCode: `const d = $('Build TikTok Data').first().json;
return [{ json: { platform: 'tiktok', account_id: d.account_id, from: d.from, to: d.to, status: 'failed', error: d.api_errors.join(' | '), rows_upserted: 0, duration_ms: Date.now() - Date.parse(d.started_at) } }];` }, { executeOnce: true });
node('Complete TikTok Sync', 'n8n-nodes-base.httpRequest', 4.4, [3080, 160], { method: 'POST', url: `={{ ${CFG}.smartboss_base_url }}/api/agent/ads/ingest/complete`, ...SB, sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json) }}', options: {} }, { ...SB_CRED, executeOnce: true, retryOnFail: true, maxTries: 3, waitBetweenTries: 1000, onError: 'continueRegularOutput' });
node('Evaluate TikTok Sync', 'n8n-nodes-base.code', 2, [3300, 160], { jsCode: `const body = $('Build TikTok Sync Result').isExecuted ? $('Build TikTok Sync Result').first().json : $('Build TikTok Failed Sync Result').first().json;
const complete = $('Complete TikTok Sync').first().json || {};
const errors = [body.error, complete.error?.message || complete.error, complete.ok === false ? complete.message : null].filter(Boolean).map(String);
return [{ json: { status: body.status === 'success' && !errors.length ? 'success' : 'failed', error: [...new Set(errors)].join(' | '), platform: 'tiktok', account_id: body.account_id } }];` }, { executeOnce: true });
node('TikTok Sync Succeeded?', 'n8n-nodes-base.if', 2.2, [3520, 160], { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 }, conditions: [{ id: 'ts', leftValue: '={{ $json.status }}', rightValue: 'success', operator: { type: 'string', operation: 'equals' } }], combinator: 'and' }, options: {} });
chain('Fetch TikTok Advertiser', 'Fetch TikTok Campaigns', 'Fetch TikTok Ad Groups', 'Fetch TikTok Current Report', 'Fetch TikTok Previous Report', 'Build TikTok Data', 'TikTok API Data Valid?');
link('TikTok Enabled?', 'Fetch TikTok Advertiser', 0);
chain('TikTok API Data Valid?', 'Build TikTok Ingest Batches', 'Send TikTok Rows To Smartboss', 'Build TikTok Sync Result', 'Complete TikTok Sync');
link('TikTok API Data Valid?', 'Build TikTok Failed Sync Result', 1); link('Build TikTok Failed Sync Result', 'Complete TikTok Sync');
chain('Complete TikTok Sync', 'Evaluate TikTok Sync', 'TikTok Sync Succeeded?');

// ---------- analysis (rules) → AI Recommend (อ่านอย่างเดียว) → /analyses · ไม่มี proposal และไม่มีการเขียน TikTok Ads ----------
node('Analyze TikTok Ad Performance', 'n8n-nodes-base.code', 2, [3740, 160], { jsCode: `// skill: ad-performance-report · ตัวเลขมาจาก TikTok Basic Report เท่านั้น
// โค้ด analyzer ฝังจาก workflows/code/ad-performance-analyze.js ด้วย scripts/build-step1-tiktok-workflow.js
${analyzer}
const cfg = ${CFG}, d = $('Build TikTok Data').first().json;
const n = v => Number(v ?? 0) || 0, r2 = v => Math.round(n(v) * 100) / 100;
function sum(rows) {
  const t = { cost: 0, conversions: 0, conversions_value: 0, impressions: 0, clicks: 0 };
  for (const r of rows) { t.cost += n(r.spend); t.conversions += n(r.results); t.conversions_value += n(r.value); t.impressions += n(r.impressions); t.clicks += n(r.clicks); }
  t.cost = r2(t.cost); t.conversions = r2(t.conversions); t.conversions_value = r2(t.conversions_value);
  t.ctr = t.impressions ? Math.round(t.clicks / t.impressions * 10000) / 10000 : null;
  t.cpa = t.conversions ? r2(t.cost / t.conversions) : null; t.roas = t.cost ? r2(t.conversions_value / t.cost) : null;
  return t;
}
const dailyMap = new Map();
for (const r of d.current) { if (!dailyMap.has(r.date)) dailyMap.set(r.date, []); dailyMap.get(r.date).push(r); }
const byCampaign = new Map();
for (const r of d.current) { const k = String(r.campaign_id || ''); if (!byCampaign.has(k)) byCampaign.set(k, []); byCampaign.get(k).push(r); }
const campaignInfo = new Map(d.campaigns.map(c => [String(c.campaign_id ?? ''), c]));
const campaigns = [...new Set([...campaignInfo.keys(), ...byCampaign.keys()])].map(id => {
  const c = campaignInfo.get(id) || {}, rows = byCampaign.get(id) || [], m = sum(rows), op = String(c.operation_status || '');
  return { campaign_id: id, name: c.campaign_name || rows[0]?.campaign_name || id, status: op === 'ENABLE' ? 'ENABLED' : op === 'DISABLE' ? 'PAUSED' : op || 'UNKNOWN', primary_status: c.secondary_status || null, channel_type: 'TIKTOK', daily_budget: c.budget_mode === 'BUDGET_MODE_DAY' && n(c.budget) > 0 ? r2(c.budget) : null, cost: m.cost, conversions: m.conversions, conversions_value: m.conversions_value, impressions: m.impressions, clicks: m.clicks, ctr: m.ctr };
});
const report = { account: d.account, period: { from: d.analysis_from, to: d.analysis_to, days: d.analysis_days }, compare: { from: d.compare_from, to: d.compare_to }, totals: { ...sum(d.current), previous: sum(d.previous) }, daily: [...dailyMap.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, rows]) => ({ date, ...sum(rows) })), campaigns, keywords: [], wasted_search_terms: [], goal: {}, benchmarks: {} };
const out = analyzeAdPerformance({ platforms: [{ platform: 'tiktok', report }], customer_id: d.customer_id, options: { primary_kpi: cfg.primary_kpi || 'auto' } });
const creativeFlag = out.flags.find(f => f.code === 'NO_CREATIVE_DATA');
if (creativeFlag) creativeFlag.message = 'ยังไม่ได้ดึงข้อมูลระดับโฆษณา (creative) จึงวิเคราะห์ระดับแคมเปญและ ad group แทน';
out.customer_id = d.customer_id; out.account_id = d.account_id; out.sync = { ran: true, comparison_covered: true, reporting_window_days: d.analysis_days };
return [{ json: out }];` });
node('Save TikTok Analysis', 'n8n-nodes-base.httpRequest', 4.4, [3960, 160], { method: 'POST', url: `={{ ${CFG}.smartboss_base_url }}/api/agent/ads/analyses`, ...SB, sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json) }}', options: {} }, SB_CRED);
link('TikTok Sync Succeeded?', 'Analyze TikTok Ad Performance', 0); chain('Analyze TikTok Ad Performance', 'Save TikTok Analysis');

// ---------- sticky notes ----------
sticky('Note TikTok Config', [-40, -100], 840, 310, 4, '## ตั้งค่า TikTok (Step 1)\n- `enable_tiktok` เริ่มปิดไว้ · เปิดหลังผูก credential และตรวจบัญชี\n- `tiktok_advertiser_id` เป็นข้อความตัวเลข (ID ยาว ห้ามใช้ number)\n- เดโมใช้ TikTok Sandbox: `https://sandbox-ads.tiktok.com/open_api`\n- `tiktok_time_zone` ต้องตรงกับ timezone ของบัญชีโฆษณา\n- `sync_days` 1–30 · ช่วงก่อนหน้าดึงแยกอีก request\n- Schedule 15:00 เวลาไทย เพื่อรอข้อมูล D-1 ของ TikTok\n- ตั้ง metric ผลลัพธ์/มูลค่าให้ตรง conversion ของบัญชี');
sticky('Note TikTok Sync', [840, -100], 3300, 220, 5, '## TikTok sync: อ่านอย่างเดียว → Smartboss\n`advertiser/info` → campaigns → ad groups → Basic Report 2 ช่วง → `/ingest/tiktok/adgroups` → `/ingest/complete`\nTikTok ตอบ HTTP 200 ได้แม้ API error จึงตรวจ `code = 0` ทุกหน้า · credential: `TikTok Business API` (Access-Token) + `Smartboss Ads API`\n`stat_time_day` จำกัด 30 วัน/request · spend/budget เป็นหน่วยเงินของบัญชี · TikTok ไม่มี keyword/search term');
sticky('Note TikTok Analyze', [1540, 360], 1060, 300, 6, '## วิเคราะห์ตาม skill ad-performance-report\nใช้ metrics จาก Basic Report · รวมยอด ad group เป็น campaign แล้วคิด CPA/ROAS/CTR และเทียบช่วงก่อนหน้า\nrules ไม่ใช้ AI · คำแนะนำ/สรุปทำในกล่อง AI Recommend ถัดไป · ไม่สร้าง proposal · ไม่มีการเขียน TikTok Ads · ผลบันทึกที่ `POST /analyses`\nโค้ด analyzer: `workflows/code/ad-performance-analyze.js`');
sticky('Note TikTok Draft Contract', [2640, 360], 1320, 300, 2, '## ก่อนเปิดใช้งาน\nสัญญา TikTok Smartboss ยังเป็นร่าง: ต้องมี `POST /ingest/tiktok/adgroups` และรองรับ `platform/account_id` ใน `/ingest/complete` ตาม `docs/tiktok-ads-api-contract.md`\nถ้า Smartboss ยังไม่เปิด endpoint จะบันทึก sync failure และไม่สร้างผลวิเคราะห์\nรายงานใช้ `service_type=AUCTION` · ตรวจ field/metric กับ Sandbox ก่อน');

const wf = { name: 'Smartboss Ads - Step 1 TikTok Sync + Analyze', nodes, connections, active: false, settings: { executionOrder: 'v1', timezone: 'Asia/Bangkok' }, pinData: {}, meta: { templateCredsSetupCompleted: false }, tags: [] };
addAiRecommend(wf, { analyze: 'Analyze TikTok Ad Performance', save: 'Save TikTok Analysis', cfg: 'Pipeline Config', suffix: ' (TikTok)', idSeed: 'step1-tiktok' });
const labeled = [addLabels(wf, TIKTOK, { idSeed: 'step1-tiktok' }), addLabels(wf, aiLabels(aiNames(' (TikTok)')), { color: () => 6, idSeed: 'step1-tiktok' })];
if (labeled.some(l => l.conflicts.length)) console.warn('ป้ายหาที่ว่างไม่ได้: ' + labeled.flatMap(l => l.conflicts).join(', '));
fs.writeFileSync(OUT, JSON.stringify(wf, null, 2) + '\n');
const inbound = {};
for (const c of Object.values(connections)) for (const outs of Object.values(c).flat()) for (const t of outs || []) inbound[t.node] = (inbound[t.node] || 0) + 1;
const names = new Set(wf.nodes.map(n => n.name));
const dangling = [...Object.keys(connections), ...Object.values(connections).flatMap(c => Object.values(c).flat(2).map(t => t.node))].filter(n => !names.has(n));
if (dangling.length) throw new Error('เส้นชี้ไป node ที่ไม่มีอยู่: ' + [...new Set(dangling)].join(', '));
const tooMany = Object.entries(inbound).filter(([, n]) => n > 3);
if (/\/campaign\/update|\/adgroup\/update|status\/update/.test(JSON.stringify(wf))) throw new Error('พบ endpoint เขียน TikTok Ads');
if (tooMany.length) throw new Error('node รับเส้นเกิน 3: ' + tooMany.map(x => x[0]).join(', '));
console.log(`wrote ${path.relative(ROOT, OUT)} · ${wf.nodes.filter(n => !n.type.includes('sticky')).length} nodes`);
