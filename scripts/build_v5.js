// Builds workflows/smartboss-ads-agent-v5.json from v4 (v4 is never modified).
// v5 = v4 + Meta Ads (Facebook + Instagram): daily read-only sync, rule-based candidates,
// one AI pick per cycle, validate_only before the card, and a Meta write row in the red zone
// that only runs after Claim Proposal + Kill Switch, like the Google write.
// Usage: node scripts/build_v5.js [path-to-v4.json]
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const src = process.argv[2] || path.join(__dirname, '../workflows/smartboss-ads-agent-v4.json');
const w = JSON.parse(fs.readFileSync(src, 'utf8'));
const N = (n) => { const x = w.nodes.find((y) => y.name === n); if (!x) throw Error('no node ' + n); return x; };
const rep = (o, a, b) => {
  let hits = 0;
  const go = (v) => typeof v === 'string' ? (v.includes(a) ? (hits++, v.split(a).join(b)) : v)
    : Array.isArray(v) ? v.map(go) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, go(x)])) : v;
  o.parameters = go(o.parameters); if (!hits) throw Error('no match in ' + o.name + ': ' + a);
};
const clone = (x) => JSON.parse(JSON.stringify(x));
const add = (name, type, typeVersion, position, parameters, extra = {}) => {
  if (w.nodes.some((n) => n.name === name)) throw Error('duplicate ' + name);
  const n = { id: crypto.randomUUID(), name, type: type.includes('.') ? type : 'n8n-nodes-base.' + type, typeVersion, position, parameters, ...extra };
  w.nodes.push(n); return n;
};
const copy = (from, name, position, patch = {}) => { const n = Object.assign(clone(N(from)), { id: crypto.randomUUID(), name, position }, patch); delete n.webhookId; w.nodes.push(n); return n; };
const link = (a, b, out = 0, type = 'main') => { const m = ((w.connections[a] ??= {})[type] ??= []); while (m.length <= out) m.push([]); m[out] ??= []; m[out].push({ node: b, type, index: 0 }); };
const chain = (...names) => names.reduce((a, b) => (link(a, b), b));
const note = (name, position, width, height, color, content) => add(name, 'stickyNote', 1, position, { content, width, height, color });
const cond = (leftValue) => ({ options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 }, conditions: [{ id: crypto.randomUUID(), leftValue, rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' });
const code = (name, pos, jsCode, why, extra = {}) => add(name, 'code', 2, pos, { jsCode, ...extra }, { notes: 'Why Code: ' + why });
const CFG = "$('Workflow Config').first().json";
const GRAPH = `https://graph.facebook.com/{{ ${CFG}.meta_api_version }}`;
const ACT = `act_{{ String(${CFG}.meta_ad_account_id).replace(/^act_/, '') }}`;
const retry = { retryOnFail: true, maxTries: 3, waitBetweenTries: 3000 };
const metaAuth = { authentication: 'predefinedCredentialType', nodeCredentialType: 'facebookGraphApi' };
const q = (pairs) => ({ sendQuery: true, queryParameters: { parameters: Object.entries(pairs).map(([name, value]) => ({ name, value })) } });
// Graph API paging: ask again with ?after=<cursor> until there is no paging.next
const paging = { pagination: { pagination: { paginationMode: 'updateAParameterInEachRequest', parameters: { parameters: [{ type: 'qs', name: 'after', value: '={{ $response.body.paging?.cursors?.after }}' }] }, paginationCompleteWhen: 'other', completeExpression: '={{ !$response.body.paging?.next }}', limitPagesFetched: true, maxRequests: 50 } } };

Object.assign(w, { name: 'Smartboss Ads Agent v5 - Production', active: false, pinData: {} });
for (const k of ['id', 'versionId']) delete w[k];

// ---------- config + triggers ----------
N('Smartboss Webhook').webhookId = crypto.randomUUID();
N('Smartboss Webhook').parameters.path = 'smartboss-ads-agent-v5';
rep(N('Send Heartbeat'), '"version": "4.0", "workflow": "ads-agent-manager-v4"', '"version": "5.0", "workflow": "ads-agent-manager-v5"');
rep(N('Close Rejected Proposal'), 'ไม่มีการเปลี่ยนแปลงใน Google Ads', 'ไม่มีการเปลี่ยนแปลงใน Google Ads / Meta Ads');
const as = N('Workflow Config').parameters.assignments.assignments;
for (const [name, value] of Object.entries({
  enable_meta: false,
  meta_ad_account_id: '',
  meta_api_version: 'v24.0',
  meta_currency_offset: 100,
  meta_cycle_days: 7,
  meta_result_action_types: 'purchase,lead,onsite_conversion.messaging_conversation_started_7d',
  meta_value_action_types: 'purchase',
  meta_target_cpa: 0,
  meta_min_results: 10,
  meta_min_age_days: 7,
  meta_pause_min_spend: 1000,
  meta_budget_step_pct: 20,
  meta_max_cards_per_run: 5,
})) { if (as.some((a) => a.name === name)) throw Error('config exists ' + name); as.push({ id: 'v5_' + name, name, value, type: typeof value }); }

// ---------- room on the canvas: red zone gets a Meta row above the Google row ----------
for (const n of w.nodes) if (n.position[0] >= 14700) n.position = [n.position[0] + 240, n.position[1]];
const red = N('Sticky Note 553e06b3');
red.parameters.width += 240; red.position = [red.position[0], 11280]; red.parameters.height += 432;
red.parameters.content += '\n\n**v5:** แถวบน = Meta Ads เขียนได้ที่ `Apply Meta Change` จุดเดียว ผ่าน Claim + Kill Switch + เช็คค่าเดิมเหมือน Google · แถวล่าง = Google Ads เหมือน v4';

// ---------- 🟦 Meta sync (daily, read only) ----------
const Y1 = 14400, Y2 = 14700;
// Second-level router: the daily job splits per platform (both outputs can fire).
const rule = (outputKey, leftValue) => ({ conditions: cond(leftValue), renameOutput: true, outputKey });
as.push({ id: 'v5_enable_google_ads', name: 'enable_google_ads', value: true, type: 'boolean' });
add('Route Daily By Platform', 'switch', 3.2, [880, 700], { rules: { values: [
  rule('google', `={{ ${CFG}.enable_google_ads === true }}`),
  rule('meta', `={{ ${CFG}.enable_meta === true && String(${CFG}.meta_ad_account_id ?? '').trim() !== '' }}`),
] }, options: { allMatchingOutputs: true } });
const rtm = w.connections['Route Trigger'].main;
for (const i of [0, 5]) { if (rtm[i].length !== 1 || rtm[i][0].node !== 'Cycle Due?') throw Error('Route Trigger ' + i + ' not -> Cycle Due?'); rtm[i] = [{ node: 'Route Daily By Platform', type: 'main', index: 0 }]; }
link('Route Daily By Platform', 'Cycle Due?', 0);
const metaGet = (name, x, edge, query, opts = paging) => add(name, 'httpRequest', 4.4, [x, Y1], { method: 'GET', url: `=${GRAPH}/${ACT}/${edge}`, ...metaAuth, ...q(query), options: opts }, { ...retry, executeOnce: true, notes: 'Why HTTP: Meta Marketing API อ่านอย่างเดียว (Graph API)' });
metaGet('Meta Fetch Campaigns', 5500, 'campaigns', { fields: 'id,name,status,effective_status,daily_budget,lifetime_budget,objective,updated_time', limit: '200' });
metaGet('Meta Fetch Ad Sets', 5700, 'adsets', { fields: 'id,name,campaign_id,status,effective_status,daily_budget,lifetime_budget,learning_stage_info,created_time,updated_time,optimization_goal', limit: '200' });
metaGet('Meta Fetch Insights 30 Days', 5900, 'insights', {
  level: 'adset', time_increment: '1', limit: '500', use_unified_attribution_setting: 'true',
  time_range: "={{ JSON.stringify({ since: $now.setZone('Asia/Bangkok').minus({ days: 30 }).toISODate(), until: $now.setZone('Asia/Bangkok').minus({ days: 1 }).toISODate() }) }}",
  fields: 'campaign_id,campaign_name,adset_id,adset_name,date_start,impressions,reach,frequency,clicks,inline_link_clicks,spend,actions,action_values',
});
code('Meta Build Rows', [6100, Y1], `// Daily ad set rows for Smartboss, max 5,000 rows per call. Money is in account currency (Meta minor units / meta_currency_offset).
const cfg = $('Workflow Config').first().json;
const num = (v) => Number(v ?? 0) || 0, r2 = (v) => Math.round(num(v) * 100) / 100;
const off = num(cfg.meta_currency_offset) || 100;
const list = (s) => new Set(String(s ?? '').split(',').map((x) => x.trim()).filter(Boolean));
const resultTypes = list(cfg.meta_result_action_types), valueTypes = list(cfg.meta_value_action_types);
const pages = (n) => $(n).all().flatMap((i) => i.json.data ?? []);
const camps = new Map(pages('Meta Fetch Campaigns').map((c) => [String(c.id), c]));
const sets = new Map(pages('Meta Fetch Ad Sets').map((s) => [String(s.id), s]));
const sumActs = (arr, types) => (arr ?? []).filter((a) => types.has(a.action_type)).reduce((s, a) => s + num(a.value), 0);
const rows = pages('Meta Fetch Insights 30 Days').map((r) => {
  const s = sets.get(String(r.adset_id)) ?? {}, c = camps.get(String(r.campaign_id)) ?? {};
  const level = num(s.daily_budget) > 0 ? 'adset' : num(c.daily_budget) > 0 ? 'campaign' : (num(s.lifetime_budget) || num(c.lifetime_budget)) ? 'lifetime' : 'none';
  return {
    date: r.date_start, campaign_id: String(r.campaign_id), campaign_name: r.campaign_name, adset_id: String(r.adset_id), adset_name: r.adset_name,
    status: s.effective_status ?? '', budget_level: level, daily_budget: level === 'adset' ? num(s.daily_budget) / off : level === 'campaign' ? num(c.daily_budget) / off : 0,
    impressions: num(r.impressions), reach: num(r.reach), frequency: r2(r.frequency), clicks: num(r.clicks), link_clicks: num(r.inline_link_clicks),
    spend: r2(r.spend), results: r2(sumActs(r.actions, resultTypes)), results_value: r2(sumActs(r.action_values, valueTypes)),
  };
});
const account_id = String(cfg.meta_ad_account_id).replace(/^act_/, '');
const t = $now.setZone('Asia/Bangkok');
const base = { platform: 'meta', account_id, from: t.minus({ days: 30 }).toISODate(), to: t.minus({ days: 1 }).toISODate(), total_rows: rows.length };
const out = [];
for (let i = 0; i < rows.length; i += 5000) out.push({ json: { ...base, rows: rows.slice(i, i + 5000) } });
return out.length ? out : [{ json: { ...base, rows: [] } }];`, 'รวมหลายหน้าจาก Graph API + แปลง action ของ Meta ให้เป็น results/results_value และแบ่งชุดละ 5,000 แถว');
const smart = N('Send Rows To Smartboss');
add('Meta Send Rows To Smartboss', 'httpRequest', 4.4, [6300, Y1], { ...clone(smart.parameters), url: `={{ ${CFG}.smartboss_base_url }}/api/agent/ads/ingest/meta/adsets`, jsonBody: '={{ JSON.stringify({ platform: $json.platform, account_id: $json.account_id, rows: $json.rows }) }}' }, { credentials: clone(smart.credentials ?? {}), ...retry, onError: 'continueRegularOutput', notes: 'endpoint ใหม่ ต้องให้ Smartboss เปิดก่อน (docs/meta-ads-api-contract.md)' });
add('Meta Mark Sync Complete', 'httpRequest', 4.4, [6500, Y1], { ...clone(N('Mark Sync Complete').parameters), jsonBody: "={{ JSON.stringify({ platform: 'meta', account_id: $('Meta Build Rows').first().json.account_id, from: $('Meta Build Rows').first().json.from, to: $('Meta Build Rows').first().json.to, status: $('Meta Send Rows To Smartboss').all().some(i => i.json.error) ? 'failed' : 'success', error: $('Meta Send Rows To Smartboss').all().map(i => i.json.error).filter(Boolean).map(e => String(e.message ?? e)).join(' | ') || undefined, rows_upserted: $('Meta Build Rows').first().json.total_rows }) }}" }, { credentials: clone(N('Mark Sync Complete').credentials ?? {}), executeOnce: true, onError: 'continueRegularOutput' });
link('Route Daily By Platform', 'Meta Fetch Campaigns', 1);
chain('Meta Fetch Campaigns', 'Meta Fetch Ad Sets', 'Meta Fetch Insights 30 Days', 'Meta Build Rows', 'Meta Send Rows To Smartboss', 'Meta Mark Sync Complete');

// ---------- Meta candidates (rules, no AI) ----------
code('Meta Build Candidates', [6100, Y2], `// Meta: own 7-day gate + rule-based candidates. The AI may only pick from this list; every number comes from here.
const cfg = $('Workflow Config').first().json;
const sd = $getWorkflowStaticData('global');
const today = $now.setZone('Asia/Bangkok').startOf('day');
const forced = cfg.trigger_source === 'analysis.force';
const passed = sd.meta_last_cycle ? Math.round(today.diff(DateTime.fromISO(sd.meta_last_cycle, { zone: 'Asia/Bangkok' }), 'days').days) : null;
if (!forced && passed !== null && passed < Number(cfg.meta_cycle_days)) return [];
const d = (n) => today.minus({ days: n }).toISODate();
// Same window as Google (D-9..D-3): Meta keeps adding late conversions for a few days.
const W = { from: d(9), to: d(3), prev_from: d(16), prev_to: d(10) };
const num = (v) => Number(v ?? 0) || 0, r1 = (v) => Math.round(num(v) * 10) / 10, r2 = (v) => Math.round(num(v) * 100) / 100;
const fmt = (n) => Number(n).toLocaleString('en-US');
const off = num(cfg.meta_currency_offset) || 100;
const list = (s) => new Set(String(s ?? '').split(',').map((x) => x.trim()).filter(Boolean));
const resultTypes = list(cfg.meta_result_action_types), valueTypes = list(cfg.meta_value_action_types);
const pages = (n) => $(n).all().flatMap((i) => i.json.data ?? []);
const camps = new Map(pages('Meta Fetch Campaigns').map((c) => [String(c.id), c]));
const sets = pages('Meta Fetch Ad Sets');
const sumActs = (arr, types) => (arr ?? []).filter((a) => types.has(a.action_type)).reduce((s, a) => s + num(a.value), 0);
const blank = () => ({ spend: 0, impressions: 0, link_clicks: 0, results: 0, value: 0, days: new Set() });
const agg = new Map();
for (const r of pages('Meta Fetch Insights 30 Days')) {
  const a = agg.get(String(r.adset_id)) ?? { cur: blank(), prev: blank() };
  agg.set(String(r.adset_id), a);
  const t = r.date_start >= W.from && r.date_start <= W.to ? a.cur : r.date_start >= W.prev_from && r.date_start <= W.prev_to ? a.prev : null;
  if (!t) continue;
  t.spend += num(r.spend); t.impressions += num(r.impressions); t.link_clicks += num(r.inline_link_clicks);
  t.results += sumActs(r.actions, resultTypes); t.value += sumActs(r.action_values, valueTypes);
  if (num(r.spend) > 0) t.days.add(r.date_start);
}
const kpi = (t) => ({ spend: r2(t.spend), impressions: t.impressions, link_clicks: t.link_clicks, results: r2(t.results), value: r2(t.value),
  cpa: t.results ? r2(t.spend / t.results) : null, roas: t.spend ? r2(t.value / t.spend) : 0, link_ctr_pct: t.impressions ? r2(t.link_clicks / t.impressions * 100) : 0, days_with_spend: t.days.size });
const sum = (ks) => { const t = blank(); for (const k of ks) { t.spend += k.spend; t.impressions += k.impressions; t.link_clicks += k.link_clicks; t.results += k.results; t.value += k.value; for (const x of k.days) t.days.add(x); } return t; };

// Learning-phase protection: never touch an ad set that is learning, too new, or had a significant edit inside the window.
const ms = (s) => Date.parse(String(s ?? '').replace(/([+-]\\d\\d)(\\d\\d)$/, '$1:$2'));
const todayMs = Date.parse(d(0) + 'T00:00:00+07:00'), fromMs = Date.parse(W.from + 'T00:00:00+07:00');
const minAge = num(cfg.meta_min_age_days);
const protect = (s) => {
  const li = s.learning_stage_info ?? {};
  if (li.status === 'LEARNING') return 'อยู่ในช่วง Learning (' + num(li.conversions) + ' ผลลัพธ์)';
  const age = (todayMs - ms(s.created_time)) / 864e5;
  if (!(age >= minAge)) return 'เพิ่งสร้าง ' + Math.max(0, Math.floor(age || 0)) + ' วัน (ต้องครบ ' + minAge + ' วัน)';
  const sig = num(li.last_sig_edited_ts) * 1000;
  if (sig && sig >= fromMs) return 'เพิ่งแก้ครั้งใหญ่เมื่อ ' + new Date(sig + 7 * 36e5).toISOString().slice(0, 10) + ' ข้อมูลยังปนก่อนแก้';
  return '';
};
const step = Math.min(num(cfg.meta_budget_step_pct), num(cfg.max_budget_change_pct));
const tCpa = num(cfg.meta_target_cpa), tRoas = num(cfg.target_roas), minRes = num(cfg.meta_min_results), minSpend = num(cfg.meta_pause_min_spend);
const good = (k) => k.results >= minRes && (tCpa > 0 ? k.cpa !== null && k.cpa <= tCpa * 0.8 : k.value > 0 && k.roas >= tRoas);
const bad = (k) => k.spend >= minSpend && k.results >= 1 && (tCpa > 0 ? k.cpa > tCpa * 1.5 : k.value > 0 && k.roas < tRoas * 0.5);
const target = tCpa > 0 ? 'CPA เป้า ฿' + fmt(tCpa) : 'ROAS เป้า ' + tRoas + ' เท่า';
const ev = (k, p) => [
  { label: 'ใช้ไป ' + W.from + '–' + W.to, value: '฿' + fmt(k.spend) },
  { label: 'ผลลัพธ์', value: fmt(k.results) },
  { label: 'CPA', value: k.cpa === null ? 'ไม่มีผลลัพธ์' : '฿' + fmt(k.cpa) },
  { label: 'ROAS', value: k.value > 0 ? k.roas + ' เท่า' : 'ไม่มีมูลค่า' },
  { label: '7 วันก่อนหน้า', value: '฿' + fmt(p.spend) + ' · ' + fmt(p.results) + ' ผลลัพธ์' },
];
const candidates = [], protectedList = [];
const budgetCand = (level, id, name, camp, cur, dir, k, p, why) => {
  const nw = Math.round(cur * (1 + dir * step / 100));
  if (!(cur > 0) || nw === Math.round(cur) || !(nw > 0)) return;
  candidates.push({ candidate_id: (level === 'campaign' ? 'cbudget-' : 'budget-') + id + (dir > 0 ? '-up' : '-down'),
    action: level === 'campaign' ? 'meta_set_campaign_budget' : 'meta_set_adset_budget', level, target_id: id, target_name: name,
    campaign_id: String(camp.id), campaign_name: camp.name ?? '', before_amount: r2(cur), proposed_amount: nw, change_pct: r1((nw - cur) / cur * 100),
    before_value: '฿' + fmt(r2(cur)) + '/วัน', after_value: '฿' + fmt(nw) + '/วัน', why, metrics: k, previous_7_days: p, evidence: ev(k, p) });
};
const live = sets.filter((s) => s.effective_status === 'ACTIVE' && (camps.get(String(s.campaign_id))?.effective_status ?? 'ACTIVE') === 'ACTIVE');
const activeIn = new Map();
for (const s of live) activeIn.set(String(s.campaign_id), (activeIn.get(String(s.campaign_id)) ?? 0) + 1);
const byCamp = new Map();
for (const s of live) {
  const camp = camps.get(String(s.campaign_id)) ?? { id: s.campaign_id, name: '' };
  const a = agg.get(String(s.id)) ?? { cur: blank(), prev: blank() };
  const k = kpi(a.cur), p = kpi(a.prev);
  const why = protect(s);
  const g = byCamp.get(String(camp.id)) ?? { camp, cur: [], prev: [], blocked: [] };
  g.cur.push(a.cur); g.prev.push(a.prev); if (why) g.blocked.push(s.name); byCamp.set(String(camp.id), g);
  if (why) { protectedList.push({ level: 'adset', target_id: String(s.id), target_name: s.name, campaign_name: camp.name ?? '', reason: why }); continue; }
  if (k.spend >= minSpend && k.results === 0) {
    if ((activeIn.get(String(camp.id)) ?? 0) >= 2) candidates.push({ candidate_id: 'pause-' + s.id, action: 'meta_pause_adset', level: 'adset', target_id: String(s.id), target_name: s.name,
      campaign_id: String(camp.id), campaign_name: camp.name ?? '', before_amount: 0, proposed_amount: 0, change_pct: 0, before_value: 'ACTIVE', after_value: 'PAUSED',
      why: 'ใช้ไป ฿' + fmt(k.spend) + ' แต่ไม่มีผลลัพธ์', metrics: k, previous_7_days: p, evidence: ev(k, p) });
    else protectedList.push({ level: 'adset', target_id: String(s.id), target_name: s.name, campaign_name: camp.name ?? '', reason: 'เป็น ad set สุดท้ายที่เปิดในแคมเปญ ไม่เสนอหยุด' });
    continue;
  }
  if (num(s.daily_budget) > 0) {
    if (good(k)) budgetCand('adset', String(s.id), s.name, camp, num(s.daily_budget) / off, 1, k, p, 'ผลดีกว่า' + target);
    else if (bad(k)) budgetCand('adset', String(s.id), s.name, camp, num(s.daily_budget) / off, -1, k, p, 'ผลแย่กว่า' + target + ' มาก');
  }
}
// Campaign budget (Advantage+ campaign budget): judge the whole campaign, only when no ad set inside is protected.
for (const g of byCamp.values()) {
  if (!(num(g.camp.daily_budget) > 0)) continue;
  if (g.blocked.length) { protectedList.push({ level: 'campaign', target_id: String(g.camp.id), target_name: g.camp.name, campaign_name: g.camp.name, reason: 'มี ad set ที่ห้ามแตะ: ' + g.blocked.join(', ') }); continue; }
  const k = kpi(sum(g.cur)), p = kpi(sum(g.prev));
  if (good(k)) budgetCand('campaign', String(g.camp.id), g.camp.name, g.camp, num(g.camp.daily_budget) / off, 1, k, p, 'ทั้งแคมเปญผลดีกว่า' + target);
  else if (bad(k)) budgetCand('campaign', String(g.camp.id), g.camp.name, g.camp, num(g.camp.daily_budget) / off, -1, k, p, 'ทั้งแคมเปญผลแย่กว่า' + target + ' มาก');
}
sd.meta_last_cycle = d(0); // every Meta source was read: next cycle starts meta_cycle_days from here
if (!candidates.length) return [];
const all = kpi(sum(live.map((s) => (agg.get(String(s.id)) ?? { cur: blank() }).cur)));
return [{ json: { platform: 'meta', account_id: String(cfg.meta_ad_account_id).replace(/^act_/, ''), forced, ...W, target, account_totals: all, candidates, protected: protectedList.slice(0, 30) } }];`, 'จำรอบ 7 วันข้าม execution + คิด KPI ต่อ ad set + กฎ learning phase ที่ Set/IF ทำไม่ได้');
link('Meta Fetch Insights 30 Days', 'Meta Build Candidates');

// ---------- 🟪 Meta AI: pick from candidates only ----------
const ag = copy('Optimization Agent', 'Meta Optimization Agent', [6900, Y2]);
ag.parameters.text = `=บัญชี Meta Ads {{ $json.account_id }} · ช่วงวิเคราะห์ {{ $json.from }} ถึง {{ $json.to }} เทียบ {{ $json.prev_from }} ถึง {{ $json.prev_to }} · เกณฑ์: {{ $json.target }}

ภาพรวมบัญชี (ad set ที่เปิดอยู่):
{{ JSON.stringify($json.account_totals, null, 2) }}

รายการที่ระบบคัดกรองแล้ว (เลือกได้เฉพาะจากนี้ อ้างด้วย candidate_id):
{{ JSON.stringify($json.candidates.map(({ evidence, ...c }) => c), null, 2) }}

รายการที่ห้ามแตะ:
{{ JSON.stringify($json.protected, null, 2) }}`;
ag.parameters.options.systemMessage = `คุณคือผู้เชี่ยวชาญ Meta Ads (Facebook + Instagram) ของ SmartBoss
- เลือกข้อเสนอได้เฉพาะจาก candidates ที่ให้มา อ้างด้วย candidate_id ตามตัวอักษร ห้ามสร้างรายการเอง ระบบใช้ตัวเลขงบจากรายการนั้นเสมอ
- ห้ามเสนอสิ่งที่อยู่ในรายการห้ามแตะ (กำลัง Learning, เพิ่งสร้าง, เพิ่งแก้ครั้งใหญ่)
- เลือกเฉพาะรายการที่ตัวเลขสนับสนุนจริง ถ้าไม่แน่ใจให้ข้าม ถ้าไม่มีอะไรควรปรับ ให้ proposals = [] ห้ามเดา
- ad set หรือแคมเปญเดียวกันเสนอได้ไม่เกิน 1 ข้อ
- reason ภาษาไทย ไม่เกิน 2 ประโยค อ้างตัวเลขจาก metrics และ previous_7_days ของรายการนั้นเท่านั้น ห้ามแต่งตัวเลข
- risk: หยุด ad set อย่างน้อย medium · ปรับงบ low หรือ medium
- ตอบเป็น JSON ตาม schema เท่านั้น ห้ามห่อด้วย markdown code block`;
copy('GPT-6.1 Sol (Optimization)', 'GPT-6.1 Sol (Meta)', [6840, Y2 + 220]);
const ps = copy('Proposal JSON Schema', 'Meta Proposal JSON Schema', [6980, Y2 + 220]);
ps.parameters.inputSchema = JSON.stringify({ type: 'object', required: ['proposals'], properties: { proposals: { type: 'array', maxItems: 8, items: { type: 'object', required: ['candidate_id', 'reason', 'expected_impact', 'risk'], properties: {
  candidate_id: { type: 'string' }, reason: { type: 'string' }, expected_impact: { type: 'string' }, risk: { type: 'string', enum: ['low', 'medium', 'high'] } } } } } }, null, 2);
copy('JSON Fixer (Optimization)', 'JSON Fixer (Meta)', [7060, Y2 + 380]);
link('Meta Build Candidates', 'Meta Optimization Agent');
link('GPT-6.1 Sol (Meta)', 'Meta Optimization Agent', 0, 'ai_languageModel');
link('Meta Proposal JSON Schema', 'Meta Optimization Agent', 0, 'ai_outputParser');
link('JSON Fixer (Meta)', 'Meta Proposal JSON Schema', 0, 'ai_languageModel');

// ---------- 🟧 Meta: validate with code, then validate_only with Meta, then card ----------
code('Meta Validate Proposals', [7300, Y2], `// One item per AI pick. Never trust the AI's numbers: target, amounts and evidence come from Meta Build Candidates.
const cfg = $('Workflow Config').first().json;
const b = $('Meta Build Candidates').first().json;
const byId = new Map((b.candidates ?? []).map((c) => [c.candidate_id, c]));
const max = Number(cfg.meta_max_cards_per_run) || 5, lim = Number(cfg.max_budget_change_pct);
const protectedIds = new Set((b.protected ?? []).map((p) => p.target_id));
const used = new Set();
const out = [];
let n = 0;
for (const p of ($json.output?.proposals ?? [])) {
  const c = byId.get(String(p.candidate_id ?? ''));
  const item = { platform: 'meta', valid: false, invalid_reason: '', candidate_id: String(p.candidate_id ?? ''), reason: String(p.reason ?? ''), expected_impact: String(p.expected_impact ?? ''), risk: p.risk,
    change_type: c?.action ?? '', level: c?.level ?? '', target_id: c?.target_id ?? '', target_name: c?.target_name ?? '', campaign_id: c?.campaign_id ?? '', campaign_name: c?.campaign_name ?? '',
    before_amount: c?.before_amount ?? 0, proposed_amount: c?.proposed_amount ?? 0, change_pct: c?.change_pct ?? 0, before_value: c?.before_value ?? '', after_value: c?.after_value ?? '',
    metrics: c?.metrics ?? {}, evidence: c?.evidence ?? [], target_label: c ? (c.level === 'campaign' ? 'แคมเปญ "' : 'ad set "') + c.target_name + '"' : String(p.candidate_id ?? '') };
  if (!c) item.invalid_reason = 'candidate_id ไม่อยู่ในรายการคัดกรอง: ' + p.candidate_id;
  else if (protectedIds.has(c.target_id)) item.invalid_reason = 'อยู่ในรายการห้ามแตะ';
  else if (used.has(c.target_id)) item.invalid_reason = 'ซ้ำกับข้อเสนอก่อนหน้า';
  else if (n >= max) item.invalid_reason = 'เกินจำนวนการ์ดต่อรอบ (' + max + ')';
  else if (c.action !== 'meta_pause_adset' && !(c.proposed_amount > 0 && Math.abs(c.change_pct) <= lim)) item.invalid_reason = 'งบใหม่เกินเพดาน ' + lim + '%';
  else if (!String(item.reason).trim()) item.invalid_reason = 'AI ไม่ให้เหตุผล';
  else {
    used.add(c.target_id); n++; item.valid = true;
    if (c.action === 'meta_pause_adset' && item.risk === 'low') item.risk = 'medium';
    if (!['low', 'medium', 'high'].includes(item.risk)) item.risk = 'medium';
    const off = Number(cfg.meta_currency_offset) || 100;
    item.validate_body = c.action === 'meta_pause_adset' ? { status: 'PAUSED' } : { daily_budget: Math.round(c.proposed_amount * off) };
  }
  out.push({ json: item });
}
return out;`, 'จับคู่ candidate_id กับรายการที่โค้ดคัดไว้ ไม่ใช้ตัวเลขจาก AI');
add('Meta Proposal Valid?', 'if', 2.2, [7520, Y2], { conditions: cond('={{ $json.valid }}'), options: {} });
add('Validate With Meta', 'httpRequest', 4.4, [7740, Y2], { method: 'POST', url: `=${GRAPH}/{{ $json.target_id }}`, ...metaAuth, sendBody: true, specifyBody: 'json', jsonBody: "={{ JSON.stringify({ ...$json.validate_body, execution_options: ['validate_only'] }) }}", options: {} }, { onError: 'continueErrorOutput', notes: 'validate_only: Meta ตรวจคำขอแต่ไม่เปลี่ยนอะไร (เหมือน validateOnly ของ Google)' });
const card = add('Create Meta Approval Card', 'httpRequest', 4.4, [7980, Y2], { ...clone(N('Create Approval Card').parameters), jsonBody: "={{ JSON.stringify((p => ({ platform: 'meta', customer_id: String($('Workflow Config').first().json.meta_ad_account_id).replace(/^act_/, ''), account_id: String($('Workflow Config').first().json.meta_ad_account_id).replace(/^act_/, ''), type: p.change_type, campaign_id: p.campaign_id, campaign_name: p.campaign_name, target_level: p.level, target_id: p.target_id, target_name: p.target_name, before: p.change_type === 'meta_pause_adset' ? { status: 'ACTIVE' } : { amount: p.before_amount }, proposed: p.change_type === 'meta_pause_adset' ? { status: 'PAUSED' } : { amount: p.proposed_amount }, reason: p.reason, evidence: p.evidence, risk: p.risk, expected_impact: p.expected_impact, source: 'ai' }))($('Meta Proposal Valid?').item.json)) }}" }, { credentials: clone(N('Create Approval Card').credentials ?? {}), onError: 'continueRegularOutput' });
const logInv = copy('Log Invalid Proposal', 'Log Meta Invalid Proposal', [7740, Y2 + 220]);
logInv.parameters.columns.value = { ...logInv.parameters.columns.value, event: 'meta_proposal_invalid', decided_by: 'Meta Proposal Validator', note: "={{ 'meta · ' + ($json.invalid_reason ?? '') + ' · ' + ($json.target_label ?? '') }}" };
const logRej = copy('Log Invalid Proposal', 'Log Meta Rejected', [7980, Y2 + 220]);
logRej.parameters.columns.value = { ...logRej.parameters.columns.value, event: 'meta_validate_rejected', campaign_id: "={{ $('Meta Proposal Valid?').item.json.campaign_id }}", campaign_name: "={{ $('Meta Proposal Valid?').item.json.campaign_name }}", decided_by: 'Meta validate_only', note: "={{ 'meta · ' + $('Meta Proposal Valid?').item.json.target_label + ' · ' + String($json.error?.message ?? JSON.stringify($json.error ?? $json)).slice(0, 300) }}" };
chain('Meta Optimization Agent', 'Meta Validate Proposals', 'Meta Proposal Valid?', 'Validate With Meta', 'Create Meta Approval Card');
link('Meta Proposal Valid?', 'Log Meta Invalid Proposal', 1);
link('Validate With Meta', 'Log Meta Rejected', 1);

// ---------- 🟥 red zone: route approved Meta changes to their own write row ----------
const pa = N('Prepare Approved Change').parameters.assignments.assignments;
pa.push(
  { id: 'v5_platform', name: 'platform', value: "={{ String($json.proposal.type ?? '').startsWith('meta_') ? 'meta' : 'google' }}", type: 'string' },
  { id: 'v5_target_id', name: 'target_id', value: "={{ String($json.proposal.target_id ?? '') }}", type: 'string' },
  { id: 'v5_meta_level', name: 'meta_level', value: "={{ $json.proposal.type === 'meta_set_campaign_budget' ? 'campaign' : 'adset' }}", type: 'string' },
);
// Third-level router: approved changes split per platform. Meta first so its row sits above Google's.
add('Route Execute By Platform', 'switch', 3.2, [14720, 12000], { rules: { values: [
  rule('meta', "={{ $json.platform === 'meta' }}"),
  rule('google', "={{ $json.platform !== 'meta' }}"),
] }, options: {} });
const ks = w.connections['Kill Switch Off?'].main;
const i0 = ks[0].findIndex((x) => x.node === 'Build Read Request'); if (i0 < 0) throw Error('Kill Switch Off? -> Build Read Request not found');
ks[0][i0] = { node: 'Route Execute By Platform', type: 'main', index: 0 };
link('Route Execute By Platform', 'Build Read Request', 1);
const Y0 = 11480, Ya = 11380, Yf = 11560, Ys = 11700;
add('Meta Read Current Value', 'httpRequest', 4.4, [14980, Y0], { method: 'GET', url: `=${GRAPH}/{{ /^\\d+$/.test($json.target_id) ? $json.target_id : 'invalid-target-id' }}`, ...metaAuth,
  ...q({ fields: "={{ $json.meta_level === 'campaign' ? 'id,name,account_id,status,effective_status,daily_budget,lifetime_budget' : 'id,name,account_id,campaign_id,status,effective_status,daily_budget,lifetime_budget,campaign{id,adsets.limit(100){status' + '}' + '}' }}" }), options: {} }, { notes: 'อ่านค่าจริงจาก Meta ก่อนยิง' });
code('Meta Check Current Value', [15220, Y0], `// Compare the live Meta object with the proposal's "before" and build the body for the single Meta write node.
const req = $('Route Execute By Platform').item.json;
const live = $json;
const cfg = $('Workflow Config').first().json;
const off = Number(cfg.meta_currency_offset) || 100;
const acct = String(cfg.meta_ad_account_id ?? '').replace(/^act_/, '');
const type = req.change_type, id = String(req.target_id ?? '');
const fmt = (n) => Number(n).toLocaleString('en-US');
if (!/^\\d+$/.test(id)) throw new Error('target_id ของ Meta ไม่ใช่ตัวเลข: ' + id);
if (!['meta_set_adset_budget', 'meta_set_campaign_budget', 'meta_pause_adset'].includes(type)) throw new Error('ไม่รองรับชนิดคำขอ Meta: ' + type);
const level = type === 'meta_set_campaign_budget' ? 'campaign' : 'adset';
let stale_error = '', meta_body = null, current_amount = 0, current_value = '', expected_status = '';
if (String(live.id ?? '') !== id) stale_error = 'ไม่พบ ' + level + ' นี้ใน Meta แล้ว';
else if (!acct || String(live.account_id ?? '') !== acct) stale_error = 'รายการนี้ไม่อยู่ในบัญชีโฆษณาที่ตั้งไว้ (' + (acct || 'ยังไม่ได้ตั้ง') + ')';
else if (type === 'meta_pause_adset') {
  current_value = live.status ?? '';
  const sib = live.campaign?.adsets?.data;
  if (current_value !== 'ACTIVE') stale_error = 'ad set นี้สถานะ ' + (current_value || 'ไม่พบ') + ' อยู่แล้ว ไม่ใช่ ACTIVE แบบตอนเสนอ';
  else if (!Array.isArray(sib)) stale_error = 'ตรวจจำนวน ad set ที่เปิดในแคมเปญไม่ได้ ระบบไม่หยุดให้';
  else if (sib.filter((s) => s.status === 'ACTIVE').length < 2) stale_error = 'ถ้าหยุด ad set นี้ แคมเปญจะไม่เหลือ ad set ที่เปิดอยู่';
  else { meta_body = { status: 'PAUSED' }; expected_status = 'PAUSED'; }
} else {
  current_amount = Number(live.daily_budget ?? 0) / off;
  current_value = '฿' + fmt(current_amount);
  const bf = Number(req.before_amount), nw = Number(req.new_amount), lim = Number(cfg.max_budget_change_pct);
  if (!(Number(live.daily_budget) > 0)) stale_error = level === 'adset' ? 'ad set นี้ไม่ได้ตั้งงบรายวันแล้ว (อาจย้ายไปใช้งบแคมเปญหรืองบตลอดอายุ)' : 'แคมเปญนี้ไม่ได้ตั้งงบรายวันระดับแคมเปญแล้ว';
  else if (Math.abs(current_amount - bf) >= 0.01) stale_error = 'งบรายวันใน Meta ตอนนี้ ฿' + fmt(current_amount) + ' ไม่ใช่ ฿' + fmt(bf) + ' แบบตอนเสนอ';
  else if (!(nw > 0) || Math.abs(nw - bf) / bf * 100 > lim + 0.5) stale_error = 'งบใหม่เกินเพดาน ' + lim + '% ต่อครั้ง';
  else meta_body = { daily_budget: Math.round(nw * off) };
}
// Guard rails: the Meta write node may only pause or change a daily budget. Never delete or archive.
if (meta_body) {
  const keys = Object.keys(meta_body);
  if (!(keys.length === 1 && (keys[0] === 'daily_budget' || (keys[0] === 'status' && meta_body.status === 'PAUSED')))) throw new Error('คำขอ Meta นอกรายการที่อนุญาต: ' + JSON.stringify(meta_body));
}
const target_label = (level === 'campaign' ? 'แคมเปญ "' : 'ad set "') + (live.name ?? id) + '"';
return { json: { ...req, platform: 'meta', meta_level: level, matches: stale_error === '', stale_error, current_amount, current_value, expected_status, meta_body, resource_name: id, target_label,
  before_value: type === 'meta_pause_adset' ? 'ACTIVE' : '฿' + fmt(req.before_amount) + '/วัน', after_value: type === 'meta_pause_adset' ? 'PAUSED' : '฿' + fmt(req.new_amount) + '/วัน' } };`, 'เทียบค่าจริงกับ before + ตรวจบัญชีและ ad set สุดท้าย + สร้าง body ให้ node เขียนจุดเดียว');
add('Meta Value Still Matches?', 'if', 2.2, [15460, Y0], { conditions: cond('={{ $json.matches }}'), options: {} });
add('Apply Meta Change', 'httpRequest', 4.4, [15700, Y0], { method: 'POST', url: `=${GRAPH}/{{ $json.target_id }}`, ...metaAuth, sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.meta_body) }}', options: {} }, { onError: 'continueErrorOutput', notes: 'จุดเดียวที่เขียน Meta Ads ได้จริง (หยุด ad set หรือเปลี่ยนงบรายวันเท่านั้น)' });
add('Meta Read Back Value', 'httpRequest', 4.4, [15940, Ya], { method: 'GET', url: `=${GRAPH}/{{ $('Meta Check Current Value').item.json.target_id }}`, ...metaAuth, ...q({ fields: 'id,status,daily_budget' }), options: {} });
const RESULT = `const num = (v) => Number(v ?? 0) || 0, fmt = (n) => Number(n).toLocaleString('en-US');
const pick = (c, x) => ({ platform: 'meta', source: c.source, proposal_id: c.proposal_id, customer_id: c.customer_id, campaign_id: c.campaign_id, campaign_name: c.campaign_name,
  target_id: c.target_id, meta_level: c.meta_level, before_amount: c.before_amount, new_amount: c.new_amount, confidence: c.confidence, decided_by: c.decided_by, change_type: c.change_type,
  target_label: c.target_label, before_value: c.before_value, current_amount: c.current_amount, resource_name: x.status === 'applied' ? c.target_id : '', resource_names: x.status === 'applied' ? [c.target_id] : [], ...x });`;
code('Meta Result: Applied', [16180, Ya], `${RESULT}
// Read-back check -> status
const c = $('Meta Check Current Value').item.json;
const ap = $('Apply Meta Change').item.json;
const off = num($('Workflow Config').first().json.meta_currency_offset) || 100;
let ok = ap.success !== false, after_amount = 0, after_value = '';
if (c.change_type === 'meta_pause_adset') { after_value = $json.status ?? ''; ok = ok && after_value === 'PAUSED'; }
else { after_amount = num($json.daily_budget) / off; after_value = '฿' + fmt(after_amount) + '/วัน'; ok = ok && Math.abs(after_amount - num(c.new_amount)) < 0.01; }
return { json: pick(c, { status: ok ? 'applied' : 'failed', error: ok ? '' : 'อ่านค่ากลับจาก Meta ไม่ตรงกับค่าที่ตั้ง (' + (after_value || 'ไม่พบ') + ')', after_amount, after_value }) };`, 'อ่านค่ากลับแล้วตัดสินผลแบบเดียวกันทุกชนิด', { mode: 'runOnceForEachItem' });
code('Meta Result: Failed', [16180, Yf], `${RESULT}
const c = $('Meta Check Current Value').item.json;
return { json: pick(c, { status: 'failed', error: String($json.error?.message ?? JSON.stringify($json.error ?? $json)).slice(0, 500), after_amount: c.before_amount, after_value: c.before_value }) };`, 'รูปผลลัพธ์เดียวกับ Applied', { mode: 'runOnceForEachItem' });
code('Meta Result: Stale', [16180, Ys], `${RESULT}
const c = $json;
return { json: pick(c, { status: 'stale', error: c.stale_error, after_amount: c.current_amount, after_value: c.current_value }) };`, 'รูปผลลัพธ์เดียวกับ Applied', { mode: 'runOnceForEachItem' });
add('Meta Outcome', 'noOp', 1, [16420, Yf], {});
const audit = copy('Write Audit Log', 'Write Meta Audit Log', [16660, Ya]);
audit.parameters.columns.value = { ...audit.parameters.columns.value, event: 'meta_change', note: "={{ ['meta', $json.change_type, $json.target_label, $json.before_value + ' → ' + $json.after_value, $json.error || $json.target_id].join(' · ') }}" };
const rpt = copy('Report Result To Smartboss', 'Report Meta Result To Smartboss', [16660, Ys]);
rpt.parameters.jsonBody = "={{ JSON.stringify($json.status === 'applied' ? { status: 'applied', result: { platform: 'meta', resource_names: $json.resource_names, before: $json.before_value, after: $json.after_value } } : { status: $json.status, error: $json.error }) }}";
link('Route Execute By Platform', 'Meta Read Current Value', 0);
chain('Meta Read Current Value', 'Meta Check Current Value', 'Meta Value Still Matches?', 'Apply Meta Change', 'Meta Read Back Value', 'Meta Result: Applied', 'Meta Outcome');
link('Meta Value Still Matches?', 'Meta Result: Stale', 1);
link('Apply Meta Change', 'Meta Result: Failed', 1);
link('Meta Result: Failed', 'Meta Outcome'); link('Meta Result: Stale', 'Meta Outcome');
link('Meta Outcome', 'Write Meta Audit Log'); link('Meta Outcome', 'Report Meta Result To Smartboss');

// ---------- layout: 1 row per job, sections left→right, Google row + Meta row in every section ----------
// Route Trigger outputs are reordered to match the rows top→bottom so wires never cross at the router.
{
  const rt = N('Route Trigger').parameters.rules.values, rc = w.connections['Route Trigger'].main;
  const want = ['daily', 'analysis.force', 'approved', 'budget_guard', 'rejected', 'heartbeat'];
  const idx = want.map((k) => rt.findIndex((r) => r.outputKey === k));
  if (idx.some((i) => i < 0) || idx.length !== rt.length) throw Error('Route Trigger outputs changed: ' + rt.map((r) => r.outputKey));
  N('Route Trigger').parameters.rules.values = idx.map((i) => rt[i]);
  w.connections['Route Trigger'].main = idx.map((i) => rc[i] ?? []);
}
// Google results go through one NoOp (like Meta Outcome) so 3 results × 2 targets do not cross.
add('Google Outcome', 'noOp', 1, [0, 0], {});
for (const r of ['Result: Applied', 'Result: Failed', 'Result: Stale']) {
  const m = w.connections[r].main[0];
  if (m.map((x) => x.node).sort().join() !== 'Route Outcome,Write Audit Log') throw Error(r + ' wiring changed');
  w.connections[r].main[0] = [{ node: 'Google Outcome', type: 'main', index: 0 }];
}
link('Google Outcome', 'Write Audit Log'); link('Google Outcome', 'Route Outcome');

// Section columns (x) and rows (y)
const S1 = 1160, S2 = 4900, S3 = 8500, S4 = 9360;
const yKw = 0, yCamp = 260, ySrc = 520, yMeta = 1200, yAp = 2600, yGuard = 3060, yMetaX = 2400, yGX = 2800, yShort = 3800;
const P = {
  // start: triggers → config → router
  'Daily 06:00': [220, 1500], 'Smartboss Webhook': [0, 1700], 'Verify Signature': [220, 1700], 'Heartbeat Every 5 Min': [220, 1900], 'Budget Guard Every Hour': [220, 2100],
  'Workflow Config': [440, 1800], 'Route Trigger': [660, 1800], 'Route Daily By Platform': [880, 700],
  // 1 Google: 7-day gate + sources (bottom row), keywords (top row), campaigns + sync (middle row)
  'Cycle Due?': [S1, ySrc], 'Forced Run?': [S1 + 220, ySrc], 'Log Forced Run': [S1 + 440, ySrc - 180], 'Fetch GA4': [S1 + 660, ySrc], 'Fetch Search Console': [S1 + 880, ySrc],
  'Fetch GTM Live Version': [S1 + 1100, ySrc], 'Fetch Recent Changes': [S1 + 1320, ySrc], 'Fetch Changed Items': [S1 + 1540, ySrc], 'Fetch Month Spend': [S1 + 1760, ySrc],
  'Check Sources': [S1 + 1980, ySrc], 'Sources Ready?': [S1 + 2200, ySrc], 'Post Cycle Postponed': [S1 + 2420, ySrc + 200],
  'Fetch Keywords 7 Days': [3800, yKw], 'Fetch Search Terms 7 Days': [4020, yKw], 'Build Keyword Candidates': [4240, yKw],
  'Fetch Campaign Metrics': [3800, yCamp], 'Split Daily Rows': [4020, yCamp], 'Flatten Daily Rows': [4240, yCamp], 'Send Rows To Smartboss': [4460, yCamp + 220], 'Mark Sync Complete': [4680, yCamp + 220],
  // 1 Meta
  'Meta Fetch Campaigns': [S1, yMeta], 'Meta Fetch Ad Sets': [S1 + 220, yMeta], 'Meta Fetch Insights 30 Days': [S1 + 440, yMeta],
  'Meta Build Rows': [S1 + 660, yMeta + 200], 'Meta Send Rows To Smartboss': [S1 + 880, yMeta + 200], 'Meta Mark Sync Complete': [S1 + 1100, yMeta + 200],
  // 2 Google: KPI (no AI) → AI
  'Only Analysis Window': [S2, yCamp], 'Total Per Campaign': [S2 + 220, yCamp], 'Compute KPI': [S2 + 440, yCamp], 'Attach Keyword Candidates': [S2 + 660, yCamp], 'Enough Data?': [S2 + 880, yCamp],
  'Show Not Enough Data On Dashboard': [S2 + 1060, yCamp + 300],
  'Analysis Agent': [6200, yCamp], 'GPT-6.1 Sol (Analysis)': [6140, yCamp + 220], 'Analysis JSON Schema': [6300, yCamp + 220], 'JSON Fixer (Analysis)': [6300, yCamp + 400],
  'Optimization Agent': [6600, yCamp], 'GPT-6.1 Sol (Optimization)': [6540, yCamp + 220], 'Proposal JSON Schema': [6700, yCamp + 220], 'JSON Fixer (Optimization)': [6700, yCamp + 400],
  'Split And Validate Proposals': [6960, yCamp], 'Proposal Valid?': [7180, yCamp], 'Log Invalid Proposal': [7300, yCamp + 400],
  'Manager Agent': [7600, yCamp], 'GPT-6 Astra (Manager)': [7540, yCamp + 220], 'get_past_proposals': [7700, yCamp + 220], 'Review JSON Schema': [7860, yCamp + 220], 'JSON Fixer (Manager)': [7860, yCamp + 400],
  'Attach Review': [8000, yCamp], 'Send Back For Revision?': [8220, yCamp],
  // 2 Meta
  'Meta Build Candidates': [S2 + 660, yMeta], 'Meta Optimization Agent': [6600, yMeta], 'GPT-6.1 Sol (Meta)': [6540, yMeta + 220], 'Meta Proposal JSON Schema': [6700, yMeta + 220], 'JSON Fixer (Meta)': [6700, yMeta + 400],
  // 3 Google: rules → score → auto (top) or card (below)
  'Pass Business Rules?': [S3, yCamp], 'Log Rule Violation': [S3 + 220, yCamp + 220], 'Confidence ≥ 80%?': [S3 + 220, yCamp],
  'Once Per Change Per Day': [S3 + 440, yCamp - 180], 'Prepare Auto Change': [S3 + 660, yCamp - 180],
  'Build Validate Request': [S3 + 440, yCamp + 220], 'Validate With Google': [S3 + 660, yCamp + 220], 'Chat Summary': [S3 + 880, yCamp + 220], 'GPT-6 Luna (Chat Summary)': [S3 + 880, yCamp + 420],
  'Create Approval Card': [S3 + 1100, yCamp + 220], 'Log Google Rejected': [S3 + 660, yCamp + 520],
  // 3 Meta
  'Meta Validate Proposals': [S3, yMeta], 'Meta Proposal Valid?': [S3 + 220, yMeta], 'Validate With Meta': [S3 + 440, yMeta], 'Create Meta Approval Card': [S3 + 660, yMeta],
  'Log Meta Invalid Proposal': [S3 + 440, yMeta + 220], 'Log Meta Rejected': [S3 + 660, yMeta + 220],
  // Budget Guard (Google, hourly)
  'Guard Enabled?': [S1, yGuard], 'Guard Fetch Spend': [S1 + 220, yGuard], 'Guard Fetch Budgets': [S1 + 440, yGuard], 'Guard Fetch Today Terms': [S1 + 660, yGuard],
  'Guard Decide': [S1 + 880, yGuard], 'Guard Once Per Day': [S1 + 1100, yGuard], 'Route Guard Action': [S1 + 1320, yGuard],
  'Guard Validate With Google': [S1 + 1540, yGuard + 160], 'Guard Create Card': [S1 + 1760, yGuard + 160], 'Guard Post Alert': [S1 + 1760, yGuard + 360],
  // 4 approve → execute: entry, then Meta row (above) and Google row
  'Claim Proposal': [S1, yAp], 'Log Claim Refused': [S1 + 220, yAp + 180], 'Prepare Approved Change': [S1 + 220, yAp], 'Kill Switch Off?': [S4 + 440, yGX],
  'Log Kill Switch Block': [S4 + 660, yGX + 220], 'Blocked After Claim?': [S4 + 660, yGX + 400], 'Report Kill Switch Block': [S4 + 880, yGX + 400],
  'Route Execute By Platform': [S4 + 660, yGX],
  'Meta Read Current Value': [S4 + 880, yMetaX], 'Meta Check Current Value': [S4 + 1100, yMetaX], 'Meta Value Still Matches?': [S4 + 1320, yMetaX], 'Apply Meta Change': [S4 + 1540, yMetaX],
  'Meta Read Back Value': [S4 + 1760, yMetaX], 'Meta Result: Applied': [S4 + 1980, yMetaX], 'Meta Result: Failed': [S4 + 1980, yMetaX + 150], 'Meta Result: Stale': [S4 + 1980, yMetaX + 300],
  'Meta Outcome': [S4 + 2200, yMetaX + 150], 'Write Meta Audit Log': [S4 + 2420, yMetaX], 'Report Meta Result To Smartboss': [S4 + 2420, yMetaX + 150],
  'Build Read Request': [S4 + 880, yGX], 'Read Current Value': [S4 + 1100, yGX], 'Check Current Value': [S4 + 1320, yGX], 'Value Still Matches?': [S4 + 1540, yGX],
  'Apply Change': [S4 + 1760, yGX], 'Read Back Value': [S4 + 1980, yGX], 'Result: Applied': [S4 + 2200, yGX], 'Result: Failed': [S4 + 2200, yGX + 180], 'Result: Stale': [S4 + 2200, yGX + 360],
  'Google Outcome': [S4 + 2420, yGX + 180], 'Write Audit Log': [S4 + 2640, yGX], 'Route Outcome': [S4 + 2640, yGX + 180],
  'Report Result To Smartboss': [S4 + 2860, yGX], 'Post Auto Change In Chat': [S4 + 2860, yGX + 180], 'Can Undo?': [S4 + 3080, yGX + 180], 'Offer Undo Card': [S4 + 3300, yGX + 180],
  'Ask Human With New Value': [S4 + 2860, yGX + 360], 'Post Auto Failure In Chat': [S4 + 2860, yGX + 540], 'Post Auto Stale In Chat': [S4 + 2860, yGX + 720],
  // short jobs
  'Close Rejected Proposal': [S1, yShort], 'Send Heartbeat': [S1, yShort + 200],
};
w.nodes = w.nodes.filter((n) => !n.type.endsWith('stickyNote'));
for (const n of w.nodes) { if (!P[n.name]) throw Error('no position for ' + n.name); n.position = P[n.name]; }
for (const k of Object.keys(P)) N(k);
const box = (name, x1, y1, x2, y2, color, content) => note(name, [x1, y1], x2 - x1, y2 - y1, color, content);
box('Note Setup', -60, 80, 800, 1380, 4, `## ⚙️ ตั้งค่าก่อนใช้
1. **Workflow Config**: \`smartboss_base_url\`, \`customer_id\` (test account ก่อน), \`login_customer_id\` (ถ้าเข้าผ่าน MCC)
2. credential: **Google Ads account** (googleAdsOAuth2Api), **Smartboss Ads API** (Header Auth \`Authorization\` = \`Bearer sbads_…\`), **OpenAI**, **Google Service Account** (GA4 / Search Console / GTM อ่านอย่างเดียว), **Facebook Graph API** (Meta System User token)
3. env \`SMARTBOSS_WEBHOOK_SECRET\` และ \`NODE_FUNCTION_ALLOW_BUILTIN=crypto\`
4. \`kill_switch = true\` หยุดการแก้ Ads ทันที ทั้ง Google และ Meta ทั้งทางอัตโนมัติและทางคน
5. เปิด/ปิดต่อแพลตฟอร์ม: \`enable_google_ads\`, \`enable_meta\` (+ \`meta_ad_account_id\`)
6. Google: \`kw_*\` / \`st_*\` (เกณฑ์คัด), \`brand_terms\`, \`auto_apply_types\` (ว่าง = คนอนุมัติทุกใบ), \`monthly_budget\`, \`ga4_property_id\`, \`search_console_site\`, \`gtm_*\`
7. Meta: \`meta_*\` ทั้งหมด ดู docs/v5-meta-setup.md
8. สร้าง Data Table \`ads_agent_audit_log\` ก่อนรัน · ห้ามเปิด v4 กับ v5 พร้อมกัน

**เส้นทาง:** Route Trigger แยกตามงาน (แถว) → Route Daily By Platform แยก Google / Meta → Route Execute By Platform แยกตอนยิงจริง`);
box('Note Webhook Tests', -60, 2260, 640, 2700, 4, `## webhook ที่ใช้ทดสอบ
approve · approve_edit (แก้ตัวเลข) · approve_stale (ค่าใน Ads เปลี่ยน) · claim_409 · reject · ping · forged (ลายเซ็นปลอม) · old (เกิน 5 นาที)`);
box('Note 1 Google', 1100, -160, 4860, 1000, 5, `## 1️⃣ ดึงข้อมูล · Google Ads (อ่านอย่างเดียว ไม่มี AI)
แถวล่าง: ครบรอบ 7 วันไหม → GA4 → Search Console → Tag Manager → ประวัติการแก้ → ยอดเดือนนี้ · ไม่ครบ = เลื่อน 1 วัน (\`enable_ga4\` / \`enable_search_console\` / \`enable_gtm\`)
แถวบน: คีย์เวิร์ด + คำค้นหา 7 วัน (ต้องอยู่สูงกว่าแถวแคมเปญ: execution order v1) · แถวกลาง: แคมเปญ D-16..D-1 → ส่ง Dashboard`);
box('Note 1 Meta', 1100, 1060, 4860, 1660, 5, `## 1️⃣ ดึงข้อมูล · Meta Ads (Facebook + IG) (อ่านอย่างเดียว ไม่มี AI)
campaigns → ad sets → insights รายวัน 30 วัน → ส่ง Smartboss \`/ingest/meta/adsets\` (ร่างสัญญา docs/meta-ads-api-contract.md)`);
box('Note 2 Google KPI', 4880, -160, 6080, 1000, 5, `## 2️⃣ วิเคราะห์ · Google: KPI + ตรวจข้ามแหล่ง (ไม่มี AI)
D-9..D-3 เทียบ 7 วันก่อนหน้า · Conversion ต่าง GA4 > 30% หรือเพิ่งปรับ = ข้ามแคมเปญนี้ก่อนเสียค่า AI`);
box('Note 2 Google AI', 6100, -160, 8380, 1000, 6, `## 2️⃣ วิเคราะห์ · Google: AI สองชั้นตรวจกันเอง
Sol วิเคราะห์ → Sol ร่างข้อเสนอ → Split And Validate เทียบข้อมูลจริง → Astra ตรวจ ตีกลับเฉพาะงบ 1 รอบ · ตอบ JSON ตาม schema · ไม่มีเครื่องมือแก้ Ads`);
box('Note 2 Meta Rules', 4880, 1060, 6080, 1660, 5, `## 2️⃣ วิเคราะห์ · Meta: คัดด้วยกฎ (ไม่มี AI)
ทุก \`meta_cycle_days\` วัน · ห้ามแตะ ad set ที่ Learning / อายุไม่ถึง / เพิ่งแก้ครั้งใหญ่`);
box('Note 2 Meta AI', 6100, 1060, 8380, 1660, 6, `## 2️⃣ วิเคราะห์ · Meta: AI เลือกจากรายการเท่านั้น
อ้าง \`candidate_id\` · ตัวเลขงบมาจากโค้ด · ไม่มี tool`);
box('Note 3 Google', 8420, -360, 9740, 1000, 2, `## 3️⃣ ตรวจ + ส่งการ์ด · Google
กฎธุรกิจต่อชนิด → คะแนน ≥ 80% และอยู่ใน \`auto_apply_types\` = ปรับเอง (แถวบน → 4️⃣) · ไม่งั้น validateOnly → Luna สรุป → การ์ด`);
box('Note 3 Meta', 8420, 1060, 9740, 1660, 2, `## 3️⃣ ตรวจ + ส่งการ์ด · Meta
ตรวจด้วยโค้ด → validate_only กับ Meta → การ์ด · คนอนุมัติทุกใบ · ไม่เกิน \`meta_max_cards_per_run\` ใบ/รอบ`);
box('Note 4 Entry', 1100, 2460, 1700, 2900, 3, `## 4️⃣ รับการอนุมัติ
Claim ต้องสำเร็จก่อน → ส่งต่อไป Kill Switch ในโซนแดงทางขวา`);
box('Note Guard', 1100, 2920, 3300, 3600, 5, `## ⏱️ Budget Guard · Google (ทุกชั่วโมง ไม่มี AI)
\`monthly_budget\` = 0 คือปิด · ลดงบได้อย่างเดียว · \`guard_auto_apply = false\` ส่งการ์ด / \`true\` ลดงบเองผ่าน Kill Switch (ต้องให้ Project Head อนุมัติก่อน)`);
box('Note 4 Execute', 9300, 2120, 12880, 3680, 3, `## 4️⃣ อนุมัติ → ยิงจริง (โซนแดง ไม่มี AI)
Claim ต้องสำเร็จ → Kill Switch → แยกแพลตฟอร์ม → อ่านค่าจริง → เทียบค่าเดิม → เขียน → อ่านยืนยัน → Audit Log + ผลกลับ Smartboss
แถวบน **Meta**: เขียนที่ \`Apply Meta Change\` เท่านั้น (หยุด ad set / งบรายวัน) · แถวล่าง **Google**: เขียนที่ \`Apply Change\` เท่านั้น
ค่าเปลี่ยนระหว่างทาง = stale ไม่ยิง · ทางอัตโนมัติ (Google) มีการ์ดย้อนกลับ ยกเว้นคำเชิงลบ`);
box('Note Short Jobs', 1100, 3660, 1700, 4140, 4, `## งานสั้น
ปฏิเสธการ์ด → log · Heartbeat ทุก 5 นาที`);

const out = path.join(__dirname, '../workflows/smartboss-ads-agent-v5.json');
fs.writeFileSync(out, JSON.stringify(w, null, 2));
console.log('wrote', out, w.nodes.length, 'nodes');
