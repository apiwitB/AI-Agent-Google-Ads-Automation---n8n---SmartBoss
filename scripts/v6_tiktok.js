// v6 module: TikTok Ads (TikTok API for Business, Marketing API v1.3) at the same level as Meta in v5.
// Called from scripts/build_v6.js after v6_meta_manager.js. Mirrors the Meta implementation in build_v5.js:
//   🟦 daily read-only sync → 🟦 rule candidates (no AI) → 🟪 AI picks candidate_id only → 🟧 code check + live re-read → card
//   🟥 red zone row after Claim + Kill Switch: read → compare before → Apply TikTok Change (only TikTok write) → read back → audit + /result
//
// TikTok API facts used (see docs/v6-tiktok-setup.md "ความมั่นใจของ field" for how sure each one is):
// - Base https://business-api.tiktok.com/open_api/v1.3/ , header `Access-Token: <token>` (sandbox: https://sandbox-ads.tiktok.com/open_api)
// - Every response is HTTP 200 with { code, message, request_id, data }; code !== 0 means error, so code is checked in Code nodes.
// - GET campaign/get/, adgroup/get/ : advertiser_id, fields (JSON array), filtering (JSON), page, page_size (max 1000) → data.list + data.page_info
// - GET report/integrated/get/ : report_type BASIC, data_level AUCTION_ADGROUP, dimensions ["adgroup_id","stat_time_day"] (stat_time_day span ≤ 30 days)
// - Money (budget, spend) is in the advertiser's currency units, not micros / minor units (unlike Meta's ×100).
// - budget_mode: BUDGET_MODE_DAY | BUDGET_MODE_TOTAL | BUDGET_MODE_INFINITE (ad groups under campaign budget optimisation return INFINITE / 0)
// - operation_status ENABLE | DISABLE | DELETE | FROZEN (what the advertiser set) vs secondary_status ADGROUP_STATUS_* (delivery status)
// - No learning-phase field in adgroup/get v1.3 that we could find (secondary_status has no LEARNING value) → proxies, see TikTok Build Candidates.
// - Writes: POST adgroup/update/ {advertiser_id, adgroup_id, budget}, campaign/update/ {advertiser_id, campaign_id, budget},
//   adgroup/status/update/ {advertiser_id, adgroup_ids, operation_status: DISABLE}. No validate-only / dry-run mode exists.
module.exports = (ctx) => {
  const { w, N, has, rep, clone, add, copy, link, unlink, chain, note, cond, rule, code, config, CFG, retry, q } = ctx;

  // ---------- config ----------
  config({
    enable_tiktok: false,
    tiktok_advertiser_id: '',
    tiktok_api_base: 'https://business-api.tiktok.com/open_api',
    tiktok_api_version: 'v1.3',
    tiktok_cycle_days: 7,
    tiktok_result_metric: 'conversion',
    tiktok_value_metric: 'total_complete_payment_rate',
    tiktok_target_cpa: 0,
    tiktok_min_results: 10,
    tiktok_min_age_days: 7,
    tiktok_learning_conversions: 50,
    tiktok_pause_min_spend: 1000,
    tiktok_budget_step_pct: 20,
    tiktok_max_cards_per_run: 5,
  }, 'v6_');
  rep(N('Close Rejected Proposal'), 'Google Ads / Meta Ads', 'Google Ads / Meta Ads / TikTok Ads');

  const TT = `={{ ${CFG}.tiktok_api_base }}/{{ ${CFG}.tiktok_api_version }}`;
  const ADV = `={{ String(${CFG}.tiktok_advertiser_id ?? '').trim() }}`;
  // One credential for every TikTok HTTP node: Header Auth, name `Access-Token`, value = long-term access token. Never put the token in JSON.
  const ttAuth = { authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth' };
  const ttCred = { credentials: { httpHeaderAuth: { name: 'TikTok Business API' } } };
  const ttPaging = { pagination: { pagination: { paginationMode: 'updateAParameterInEachRequest',
    parameters: { parameters: [{ type: 'qs', name: 'page', value: '={{ Number($response.body.data?.page_info?.page ?? 1) + 1 }}' }] },
    paginationCompleteWhen: 'other', completeExpression: '={{ Number($response.body.code) !== 0 || !$response.body.data?.page_info || Number($response.body.data.page_info.page) >= Number($response.body.data.page_info.total_page ?? 1) }}',
    limitPagesFetched: true, maxRequests: 50 } } };
  const CAMP_FIELDS = '["campaign_id","campaign_name","advertiser_id","budget","budget_mode","budget_optimize_on","operation_status","secondary_status","objective_type","is_smart_performance_campaign","create_time","modify_time"]';
  const AG_FIELDS = '["adgroup_id","adgroup_name","advertiser_id","campaign_id","budget","budget_mode","operation_status","secondary_status","optimization_goal","is_smart_performance_campaign","create_time","modify_time"]';

  // ---------- layout: open a TikTok band under the Meta band (sections 1-3) ----------
  const notes = w.nodes.filter((n) => n.type.endsWith('stickyNote'));
  const metaNotes = ['Note 1 Meta', 'Note 2 Meta Rules', 'Note 2 Meta AI', 'Note 3 Meta'].map(N);
  const bottom = (n) => n.position[1] + (n.type.endsWith('stickyNote') ? n.parameters.height : 120);
  // include anything the Meta Manager module added to the Meta band (nodes or notes named Meta, left of the red zone)
  const metaBand = [...metaNotes, ...w.nodes.filter((n) => /Meta/.test(n.name) && n.position[0] < 9300 && n.position[1] >= metaNotes[0].position[1])];
  const metaBottom = Math.max(...metaBand.map(bottom));
  const BAND = 660, GAP = 40, DY = BAND + GAP;
  for (const n of w.nodes) {
    if (n.name === 'Note Setup') continue;
    if (n.position[1] >= metaBottom || (n.position[0] < 1000 && n.position[1] >= 1400)) n.position = [n.position[0], n.position[1] + DY];
  }
  const top = metaBottom + GAP, Y1 = top + 140;
  const col = (metaNoteName) => N(metaNoteName).position[0];
  const X1 = col('Note 1 Meta') + 60, X3 = col('Note 3 Meta') + 20; // step 200 here: the v4 auto-apply wire (Prepare Auto Change → Kill Switch Off?) passes x≈9570 at this height

  // ---------- 🟦 TikTok sync (daily, read only, no AI) ----------
  const tt = N('Route Daily By Platform').parameters.rules.values;
  if (tt.map((r) => r.outputKey).join() !== 'google,meta') throw Error('Route Daily By Platform outputs changed: ' + tt.map((r) => r.outputKey));
  tt.push(rule('tiktok', `={{ ${CFG}.enable_tiktok === true && String(${CFG}.tiktok_advertiser_id ?? '').trim() !== '' }}`));
  const ttGet = (name, pos, pathPart, query) => add(name, 'httpRequest', 4.4, pos, { method: 'GET', url: `${TT}/${pathPart}`, ...ttAuth, ...q(query), options: ttPaging },
    { ...ttCred, ...retry, executeOnce: true, onError: 'continueRegularOutput', notes: 'Why HTTP: TikTok API for Business อ่านอย่างเดียว · ตอบ HTTP 200 เสมอ ต้องดู code = 0 ใน Code node ถัดไป' });
  ttGet('TikTok Fetch Campaigns', [X1, Y1], 'campaign/get/', { advertiser_id: ADV, fields: CAMP_FIELDS, page_size: '1000' });
  ttGet('TikTok Fetch Ad Groups', [X1 + 220, Y1], 'adgroup/get/', { advertiser_id: ADV, fields: AG_FIELDS, page_size: '1000' });
  ttGet('TikTok Fetch Report 30 Days', [X1 + 440, Y1], 'report/integrated/get/', {
    advertiser_id: ADV, report_type: 'BASIC', data_level: 'AUCTION_ADGROUP', dimensions: '["adgroup_id","stat_time_day"]',
    metrics: `={{ JSON.stringify([...new Set(['campaign_id', 'campaign_name', 'adgroup_name', 'spend', 'impressions', 'clicks', 'reach', 'frequency', ${CFG}.tiktok_result_metric, ${CFG}.tiktok_value_metric].filter(Boolean))]) }}`,
    start_date: "={{ $now.setZone('Asia/Bangkok').minus({ days: 30 }).toISODate() }}", end_date: "={{ $now.setZone('Asia/Bangkok').minus({ days: 1 }).toISODate() }}",
    page_size: '1000',
  });
  // shared reader for the 3 fetch nodes (used in Build Rows + Build Candidates)
  const READ = String.raw`const cfg = $('Workflow Config').first().json;
const num = (v) => Number(v ?? 0) || 0, r2 = (v) => Math.round(num(v) * 100) / 100;
const SRC = ['TikTok Fetch Campaigns', 'TikTok Fetch Ad Groups', 'TikTok Fetch Report 30 Days'];
// TikTok answers HTTP 200 with code != 0 on errors; the HTTP node keeps going (continueRegularOutput) so check every page here.
const apiErrors = SRC.flatMap((n) => $(n).all().map((i) => i.json).filter((p) => p.error || Number(p.code) !== 0).map((p) => n + ': ' + String(p.message ?? p.error?.message ?? JSON.stringify(p.error ?? p)).slice(0, 200)));
const list = (n) => $(n).all().flatMap((i) => (Number(i.json.code) === 0 ? i.json.data?.list ?? [] : []));
const camps = new Map(list('TikTok Fetch Campaigns').map((c) => [String(c.campaign_id), c]));
const groups = list('TikTok Fetch Ad Groups');
const report = list('TikTok Fetch Report 30 Days').map((r) => {
  const d = r.dimensions ?? {}, m = r.metrics ?? {};
  return { adgroup_id: String(d.adgroup_id ?? ''), date: String(d.stat_time_day ?? '').slice(0, 10), campaign_id: String(m.campaign_id ?? ''), campaign_name: m.campaign_name ?? '', adgroup_name: m.adgroup_name ?? '',
    spend: num(m.spend), impressions: num(m.impressions), clicks: num(m.clicks), reach: num(m.reach), frequency: num(m.frequency),
    results: num(m[cfg.tiktok_result_metric]), value: num(m[cfg.tiktok_value_metric]) };
});
const advertiser_id = String(cfg.tiktok_advertiser_id ?? '').trim();`;
  code('TikTok Build Rows', [X1 + 660, Y1 + 200], String.raw`// Daily ad group rows for Smartboss, max 5,000 rows per call. Money is already in account currency (TikTok does not use minor units).
${READ}
const gmap = new Map(groups.map((g) => [String(g.adgroup_id), g]));
const rows = report.map((r) => {
  const g = gmap.get(r.adgroup_id) ?? {}, c = camps.get(String(g.campaign_id ?? r.campaign_id)) ?? {};
  const level = g.budget_mode === 'BUDGET_MODE_DAY' && num(g.budget) > 0 ? 'adgroup' : c.budget_mode === 'BUDGET_MODE_DAY' && num(c.budget) > 0 ? 'campaign'
    : g.budget_mode === 'BUDGET_MODE_TOTAL' || c.budget_mode === 'BUDGET_MODE_TOTAL' ? 'lifetime' : 'none';
  return {
    date: r.date, campaign_id: String(g.campaign_id ?? r.campaign_id), campaign_name: c.campaign_name ?? r.campaign_name, adgroup_id: r.adgroup_id, adgroup_name: g.adgroup_name ?? r.adgroup_name,
    status: g.secondary_status ?? '', operation_status: g.operation_status ?? '', budget_level: level,
    daily_budget: level === 'adgroup' ? r2(g.budget) : level === 'campaign' ? r2(c.budget) : 0,
    impressions: r.impressions, reach: r.reach, frequency: r2(r.frequency), clicks: r.clicks, spend: r2(r.spend), results: r2(r.results), results_value: r2(r.value),
  };
});
const t = $now.setZone('Asia/Bangkok');
const base = { platform: 'tiktok', account_id: advertiser_id, from: t.minus({ days: 30 }).toISODate(), to: t.minus({ days: 1 }).toISODate(), total_rows: rows.length, api_error: apiErrors.join(' | ') };
const out = [];
for (let i = 0; i < rows.length; i += 5000) out.push({ json: { ...base, rows: rows.slice(i, i + 5000) } });
return out.length ? out : [{ json: { ...base, rows: [] } }];`, 'รวมหลายหน้าจาก TikTok + ตรวจ code ทุกหน้า (TikTok ตอบ 200 แม้ error) + แบ่งชุดละ 5,000 แถว');
  const metaSend = N('Meta Send Rows To Smartboss'), metaDone = N('Meta Mark Sync Complete');
  add('TikTok Send Rows To Smartboss', 'httpRequest', 4.4, [X1 + 880, Y1 + 200], { ...clone(metaSend.parameters), url: `={{ ${CFG}.smartboss_base_url }}/api/agent/ads/ingest/tiktok/adgroups`, jsonBody: '={{ JSON.stringify({ platform: $json.platform, account_id: $json.account_id, rows: $json.rows }) }}' },
    { credentials: clone(metaSend.credentials ?? {}), ...retry, onError: 'continueRegularOutput', notes: 'endpoint ใหม่ ต้องให้ Smartboss เปิดก่อน (docs/tiktok-ads-api-contract.md)' });
  add('TikTok Mark Sync Complete', 'httpRequest', 4.4, [X1 + 1100, Y1 + 200], { ...clone(metaDone.parameters),
    jsonBody: "={{ (() => { const b = $('TikTok Build Rows').first().json; const errs = [b.api_error, ...$('TikTok Send Rows To Smartboss').all().map(i => i.json.error).filter(Boolean).map(e => String(e.message ?? e))].filter(Boolean); return JSON.stringify({ platform: 'tiktok', account_id: b.account_id, from: b.from, to: b.to, status: errs.length ? 'failed' : 'success', error: errs.join(' | ') || undefined, rows_upserted: b.total_rows }); })() }}" },
    { credentials: clone(metaDone.credentials ?? {}), executeOnce: true, onError: 'continueRegularOutput', notes: 'จบรอบ sync ของ TikTok: failed ถ้า TikTok ตอบ code ≠ 0 หรือส่ง Smartboss ไม่ผ่าน' });
  link('Route Daily By Platform', 'TikTok Fetch Campaigns', 2);
  chain('TikTok Fetch Campaigns', 'TikTok Fetch Ad Groups', 'TikTok Fetch Report 30 Days', 'TikTok Build Rows', 'TikTok Send Rows To Smartboss', 'TikTok Mark Sync Complete');

  // ---------- TikTok candidates (rules, no AI) ----------
  const XC = N('Meta Build Candidates').position[0];
  code('TikTok Build Candidates', [XC, Y1], String.raw`// TikTok: own cycle gate + rule-based candidates. The AI may only pick from this list; every number comes from here.
${READ}
const sd = $getWorkflowStaticData('global');
const today = $now.setZone('Asia/Bangkok').startOf('day');
const forced = cfg.trigger_source === 'analysis.force';
const passed = sd.tiktok_last_cycle ? Math.round(today.diff(DateTime.fromISO(sd.tiktok_last_cycle, { zone: 'Asia/Bangkok' }), 'days').days) : null;
if (!forced && passed !== null && passed < Number(cfg.tiktok_cycle_days)) return [];
if (apiErrors.length) return []; // do not judge on half the data; the cycle is not marked done so tomorrow tries again
const d = (n) => today.minus({ days: n }).toISODate();
// Same window as Google/Meta (D-9..D-3): late attributed conversions keep arriving for a few days.
const W = { from: d(9), to: d(3), prev_from: d(16), prev_to: d(10) };
const r1 = (v) => Math.round(num(v) * 10) / 10;
const fmt = (n) => Number(n).toLocaleString('en-US');
const blank = () => ({ spend: 0, impressions: 0, clicks: 0, results: 0, value: 0, days: new Set() });
const agg = new Map(), res30 = new Map();
for (const r of report) {
  res30.set(r.adgroup_id, (res30.get(r.adgroup_id) ?? 0) + r.results);
  const a = agg.get(r.adgroup_id) ?? { cur: blank(), prev: blank() };
  agg.set(r.adgroup_id, a);
  const t = r.date >= W.from && r.date <= W.to ? a.cur : r.date >= W.prev_from && r.date <= W.prev_to ? a.prev : null;
  if (!t) continue;
  t.spend += r.spend; t.impressions += r.impressions; t.clicks += r.clicks; t.results += r.results; t.value += r.value;
  if (r.spend > 0) t.days.add(r.date);
}
const kpi = (t) => ({ spend: r2(t.spend), impressions: t.impressions, clicks: t.clicks, results: r2(t.results), value: r2(t.value),
  cpa: t.results ? r2(t.spend / t.results) : null, roas: t.spend ? r2(t.value / t.spend) : 0, ctr_pct: t.impressions ? r2(t.clicks / t.impressions * 100) : 0, days_with_spend: t.days.size });
const sum = (ks) => { const t = blank(); for (const k of ks) { t.spend += k.spend; t.impressions += k.impressions; t.clicks += k.clicks; t.results += k.results; t.value += k.value; for (const x of k.days) t.days.add(x); } return t; };

// Learning-phase protection. TikTok API v1.3 has no learning-phase field on adgroup/get that we could confirm
// (secondary_status has no LEARNING value), so we use proxies: too young, edited inside the window (modify_time; any edit,
// including our own budget change, counts, which is on the safe side), or young with fewer results than
// tiktok_learning_conversions (TikTok's help centre says about 50 conversions to exit learning). Smart+ ad groups are left to TikTok.
const ms = (s) => Date.parse(String(s ?? '').replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(String(s ?? '')) ? '' : 'Z')); // "YYYY-MM-DD HH:MM:SS", assumed UTC+0
const todayMs = Date.parse(d(0) + 'T00:00:00+07:00'), fromMs = Date.parse(W.from + 'T00:00:00+07:00');
const minAge = num(cfg.tiktok_min_age_days), learnN = num(cfg.tiktok_learning_conversions);
const protect = (g) => {
  if (g.is_smart_performance_campaign === true) return 'เป็นแคมเปญ Smart+ ให้ TikTok คุมเอง';
  const age = (todayMs - ms(g.create_time)) / 864e5;
  if (!(age >= minAge)) return 'เพิ่งสร้าง ' + Math.max(0, Math.floor(age || 0)) + ' วัน (ต้องครบ ' + minAge + ' วัน)';
  const mod = ms(g.modify_time);
  if (mod && mod >= fromMs) return 'เพิ่งแก้เมื่อ ' + new Date(mod + 7 * 36e5).toISOString().slice(0, 10) + ' TikTok อาจเริ่ม Learning ใหม่ ข้อมูลยังปนก่อนแก้';
  const got = res30.get(String(g.adgroup_id)) ?? 0;
  if (age < 30 && got < learnN) return 'อาจยังอยู่ในช่วง Learning (อายุ ' + Math.floor(age) + ' วัน ผลลัพธ์ ' + fmt(r2(got)) + '/' + learnN + ')';
  return '';
};
const step = Math.min(num(cfg.tiktok_budget_step_pct), num(cfg.max_budget_change_pct), 30);
const tCpa = num(cfg.tiktok_target_cpa), tRoas = num(cfg.target_roas), minRes = num(cfg.tiktok_min_results), minSpend = num(cfg.tiktok_pause_min_spend);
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
    action: level === 'campaign' ? 'tiktok_set_campaign_budget' : 'tiktok_set_adgroup_budget', level, target_id: id, target_name: name,
    campaign_id: String(camp.campaign_id), campaign_name: camp.campaign_name ?? '', before_amount: r2(cur), proposed_amount: nw, change_pct: r1((nw - cur) / cur * 100),
    before_value: '฿' + fmt(r2(cur)) + '/วัน', after_value: '฿' + fmt(nw) + '/วัน', why, metrics: k, previous_7_days: p, evidence: ev(k, p) });
};
// Delivering = switched on by the advertiser and TikTok reports it as delivering or only held back by budget.
const DELIVER = new Set(['ADGROUP_STATUS_DELIVERY_OK', 'ADGROUP_STATUS_BUDGET_EXCEED', 'ADGROUP_STATUS_CAMPAIGN_EXCEED']);
const live = groups.filter((g) => g.operation_status === 'ENABLE' && (!g.secondary_status || DELIVER.has(g.secondary_status))
  && (camps.get(String(g.campaign_id))?.operation_status ?? 'ENABLE') === 'ENABLE');
const activeIn = new Map();
for (const g of live) activeIn.set(String(g.campaign_id), (activeIn.get(String(g.campaign_id)) ?? 0) + 1);
const byCamp = new Map();
for (const g of live) {
  const id = String(g.adgroup_id);
  const camp = camps.get(String(g.campaign_id)) ?? { campaign_id: g.campaign_id, campaign_name: '' };
  const a = agg.get(id) ?? { cur: blank(), prev: blank() };
  const k = kpi(a.cur), p = kpi(a.prev);
  const why = protect(g);
  const grp = byCamp.get(String(camp.campaign_id)) ?? { camp, cur: [], prev: [], blocked: [] };
  grp.cur.push(a.cur); grp.prev.push(a.prev); if (why) grp.blocked.push(g.adgroup_name); byCamp.set(String(camp.campaign_id), grp);
  if (why) { protectedList.push({ level: 'adgroup', target_id: id, target_name: g.adgroup_name, campaign_name: camp.campaign_name ?? '', reason: why }); continue; }
  if (k.spend >= minSpend && k.results === 0) {
    if ((activeIn.get(String(camp.campaign_id)) ?? 0) >= 2) candidates.push({ candidate_id: 'pause-' + id, action: 'tiktok_pause_adgroup', level: 'adgroup', target_id: id, target_name: g.adgroup_name,
      campaign_id: String(camp.campaign_id), campaign_name: camp.campaign_name ?? '', before_amount: 0, proposed_amount: 0, change_pct: 0, before_value: 'ENABLE', after_value: 'DISABLE',
      why: 'ใช้ไป ฿' + fmt(k.spend) + ' แต่ไม่มีผลลัพธ์', metrics: k, previous_7_days: p, evidence: ev(k, p) });
    else protectedList.push({ level: 'adgroup', target_id: id, target_name: g.adgroup_name, campaign_name: camp.campaign_name ?? '', reason: 'เป็น ad group สุดท้ายที่เปิดในแคมเปญ ไม่เสนอหยุด' });
    continue;
  }
  if (g.budget_mode === 'BUDGET_MODE_DAY' && num(g.budget) > 0) {
    if (good(k)) budgetCand('adgroup', id, g.adgroup_name, camp, num(g.budget), 1, k, p, 'ผลดีกว่า' + target);
    else if (bad(k)) budgetCand('adgroup', id, g.adgroup_name, camp, num(g.budget), -1, k, p, 'ผลแย่กว่า' + target + ' มาก');
  }
}
// Campaign daily budget (incl. Campaign Budget Optimization): judge the whole campaign, only when no ad group inside is protected.
for (const grp of byCamp.values()) {
  const c = grp.camp;
  if (!(c.budget_mode === 'BUDGET_MODE_DAY' && num(c.budget) > 0)) continue;
  if (c.is_smart_performance_campaign === true) continue;
  if (grp.blocked.length) { protectedList.push({ level: 'campaign', target_id: String(c.campaign_id), target_name: c.campaign_name, campaign_name: c.campaign_name, reason: 'มี ad group ที่ห้ามแตะ: ' + grp.blocked.join(', ') }); continue; }
  const k = kpi(sum(grp.cur)), p = kpi(sum(grp.prev));
  if (good(k)) budgetCand('campaign', String(c.campaign_id), c.campaign_name, c, num(c.budget), 1, k, p, 'ทั้งแคมเปญผลดีกว่า' + target);
  else if (bad(k)) budgetCand('campaign', String(c.campaign_id), c.campaign_name, c, num(c.budget), -1, k, p, 'ทั้งแคมเปญผลแย่กว่า' + target + ' มาก');
}
sd.tiktok_last_cycle = d(0); // every TikTok source was read: next cycle starts tiktok_cycle_days from here
if (!candidates.length) return [];
const all = kpi(sum(live.map((g) => (agg.get(String(g.adgroup_id)) ?? { cur: blank() }).cur)));
return [{ json: { platform: 'tiktok', account_id: advertiser_id, forced, ...W, target, account_totals: all, candidates, protected: protectedList.slice(0, 30) } }];`, 'จำรอบข้าม execution + KPI ต่อ ad group + กฎกันช่วง Learning (TikTok ไม่มี field learning ต้องใช้ตัวแทน) ที่ Set/IF ทำไม่ได้');
  link('TikTok Fetch Report 30 Days', 'TikTok Build Candidates');

  // ---------- 🟪 TikTok AI: pick from candidates only ----------
  const mAg = N('Meta Optimization Agent'), mModel = N('GPT-6.1 Sol (Meta)'), mSchema = N('Meta Proposal JSON Schema'), mFix = N('JSON Fixer (Meta)');
  const ag = copy('Meta Optimization Agent', 'TikTok Optimization Agent', [mAg.position[0], Y1]);
  ag.parameters.text = `=บัญชี TikTok Ads {{ $json.account_id }} · ช่วงวิเคราะห์ {{ $json.from }} ถึง {{ $json.to }} เทียบ {{ $json.prev_from }} ถึง {{ $json.prev_to }} · เกณฑ์: {{ $json.target }}

ภาพรวมบัญชี (ad group ที่เปิดอยู่):
{{ JSON.stringify($json.account_totals, null, 2) }}

รายการที่ระบบคัดกรองแล้ว (เลือกได้เฉพาะจากนี้ อ้างด้วย candidate_id):
{{ JSON.stringify($json.candidates.map(({ evidence, ...c }) => c), null, 2) }}

รายการที่ห้ามแตะ:
{{ JSON.stringify($json.protected, null, 2) }}`;
  ag.parameters.options.systemMessage = `คุณคือผู้เชี่ยวชาญ TikTok Ads ของ SmartBoss
- เลือกข้อเสนอได้เฉพาะจาก candidates ที่ให้มา อ้างด้วย candidate_id ตามตัวอักษร ห้ามสร้างรายการเอง ระบบใช้ตัวเลขงบจากรายการนั้นเสมอ
- ห้ามเสนอสิ่งที่อยู่ในรายการห้ามแตะ (อาจอยู่ในช่วง Learning, เพิ่งสร้าง, เพิ่งแก้, Smart+)
- เลือกเฉพาะรายการที่ตัวเลขสนับสนุนจริง ถ้าไม่แน่ใจให้ข้าม ถ้าไม่มีอะไรควรปรับ ให้ proposals = [] ห้ามเดา
- ad group หรือแคมเปญเดียวกันเสนอได้ไม่เกิน 1 ข้อ
- reason ภาษาไทย ไม่เกิน 2 ประโยค อ้างตัวเลขจาก metrics และ previous_7_days ของรายการนั้นเท่านั้น ห้ามแต่งตัวเลข
- risk: หยุด ad group อย่างน้อย medium · ปรับงบ low หรือ medium
- ตอบเป็น JSON ตาม schema เท่านั้น ห้ามห่อด้วย markdown code block`;
  const dy = (n) => n.position[1] - mAg.position[1];
  copy('GPT-6.1 Sol (Meta)', 'GPT-6.1 Sol (TikTok)', [mModel.position[0], Y1 + dy(mModel)]);
  copy('Meta Proposal JSON Schema', 'TikTok Proposal JSON Schema', [mSchema.position[0], Y1 + dy(mSchema)]);
  copy('JSON Fixer (Meta)', 'JSON Fixer (TikTok)', [mFix.position[0], Y1 + dy(mFix)]);
  link('TikTok Build Candidates', 'TikTok Optimization Agent');
  link('GPT-6.1 Sol (TikTok)', 'TikTok Optimization Agent', 0, 'ai_languageModel');
  link('TikTok Proposal JSON Schema', 'TikTok Optimization Agent', 0, 'ai_outputParser');
  link('JSON Fixer (TikTok)', 'TikTok Proposal JSON Schema', 0, 'ai_languageModel');

  // ---------- shared live check (used before the card AND in the red zone) ----------
  // Takes a TikTok get/ response + the request, never trusts the request's numbers blindly, builds the only allowed write body.
  const CHECK = String.raw`const TYPES = ['tiktok_set_adgroup_budget', 'tiktok_set_campaign_budget', 'tiktok_pause_adgroup'];
const PATHS = { tiktok_set_adgroup_budget: 'adgroup/update/', tiktok_set_campaign_budget: 'campaign/update/', tiktok_pause_adgroup: 'adgroup/status/update/' };
const fmt = (n) => Number(n).toLocaleString('en-US');
const ttCheck = (res, req, cfg) => {
  const adv = String(cfg.tiktok_advertiser_id ?? '').trim();
  const type = req.change_type, id = String(req.target_id ?? ''), campId = String(req.campaign_id ?? '');
  if (!TYPES.includes(type)) throw new Error('ไม่รองรับชนิดคำขอ TikTok: ' + type);
  if (!/^\d+$/.test(id)) throw new Error('target_id ของ TikTok ไม่ใช่ตัวเลข: ' + id);
  const level = type === 'tiktok_set_campaign_budget' ? 'campaign' : 'adgroup';
  const out = { level, error: '', body: null, path: '', current_amount: 0, current_value: '', name: id };
  const lim = Math.min(Number(cfg.max_budget_change_pct) || 30, 30);
  if (!/^\d+$/.test(adv)) return { ...out, error: 'ยังไม่ได้ตั้ง tiktok_advertiser_id' };
  if (!res || res.error || Number(res.code) !== 0) return { ...out, error: 'อ่านค่าจาก TikTok ไม่ได้: ' + String(res?.message ?? res?.error?.message ?? 'ไม่มีคำตอบ').slice(0, 200) };
  const list = res.data?.list ?? [];
  const live = list.find((x) => String(level === 'campaign' ? x.campaign_id : x.adgroup_id) === id);
  if (!live) return { ...out, error: 'ไม่พบ ' + level + ' นี้ใน TikTok แล้ว' };
  out.name = (level === 'campaign' ? live.campaign_name : live.adgroup_name) ?? id;
  if (String(live.advertiser_id ?? '') !== adv) return { ...out, error: 'รายการนี้ไม่อยู่ในบัญชีโฆษณาที่ตั้งไว้ (' + adv + ')' };
  if (level === 'adgroup' && campId && String(live.campaign_id ?? '') !== campId) return { ...out, error: 'ad group นี้ไม่อยู่ในแคมเปญ ' + campId + ' แล้ว' };
  if (type === 'tiktok_pause_adgroup') {
    out.current_value = live.operation_status ?? '';
    const on = list.filter((x) => String(x.campaign_id) === String(live.campaign_id) && x.operation_status === 'ENABLE').length;
    if (out.current_value !== 'ENABLE') out.error = 'ad group นี้สถานะ ' + (out.current_value || 'ไม่พบ') + ' อยู่แล้ว ไม่ใช่ ENABLE แบบตอนเสนอ';
    else if (on < 2) out.error = 'ถ้าหยุด ad group นี้ แคมเปญจะไม่เหลือ ad group ที่เปิดอยู่';
    else { out.body = { advertiser_id: adv, adgroup_ids: [id], operation_status: 'DISABLE' }; out.path = PATHS[type]; }
  } else {
    out.current_amount = Number(live.budget ?? 0) || 0;
    out.current_value = '฿' + fmt(out.current_amount);
    const bf = Number(req.before_amount), nw = Number(req.new_amount ?? req.proposed_amount);
    if (live.budget_mode !== 'BUDGET_MODE_DAY' || !(out.current_amount > 0)) out.error = level === 'adgroup' ? 'ad group นี้ไม่ได้ตั้งงบรายวันแล้ว (อาจใช้งบแคมเปญหรืองบตลอดอายุ)' : 'แคมเปญนี้ไม่ได้ตั้งงบรายวันระดับแคมเปญแล้ว';
    else if (Math.abs(out.current_amount - bf) >= 0.01) out.error = 'งบรายวันใน TikTok ตอนนี้ ฿' + fmt(out.current_amount) + ' ไม่ใช่ ฿' + fmt(bf) + ' แบบตอนเสนอ';
    else if (!(nw > 0) || Math.abs(nw - bf) / bf * 100 > lim + 0.5) out.error = 'งบใหม่เกินเพดาน ' + lim + '% ต่อครั้ง';
    else { out.body = level === 'campaign' ? { advertiser_id: adv, campaign_id: id, budget: Math.round(nw * 100) / 100 } : { advertiser_id: adv, adgroup_id: id, budget: Math.round(nw * 100) / 100 }; out.path = PATHS[type]; }
  }
  // Guard rails: the TikTok write node may only pause an ad group or change a daily budget. Never DELETE.
  if (out.body) {
    const keys = Object.keys(out.body).sort().join();
    const okBody = (out.path === 'adgroup/status/update/' && keys === 'adgroup_ids,advertiser_id,operation_status' && out.body.operation_status === 'DISABLE' && out.body.adgroup_ids.length === 1)
      || (out.path === 'adgroup/update/' && keys === 'adgroup_id,advertiser_id,budget') || (out.path === 'campaign/update/' && keys === 'advertiser_id,budget,campaign_id');
    if (!okBody || /DELETE/i.test(JSON.stringify(out.body))) throw new Error('คำขอ TikTok นอกรายการที่อนุญาต: ' + out.path + ' ' + JSON.stringify(out.body));
  }
  return out;
};`;
  // GET the live object: ad groups are read per campaign (siblings are needed for the "last ad group" rule), campaigns by id.
  const liveGet = (name, pos, from, notes) => add(name, 'httpRequest', 4.4, pos, {
    method: 'GET', url: `${TT}/{{ ${from}.change_type === 'tiktok_set_campaign_budget' ? 'campaign' : 'adgroup' }}/get/`, ...ttAuth,
    ...q({ advertiser_id: ADV,
      fields: `={{ ${from}.change_type === 'tiktok_set_campaign_budget' ? ${JSON.stringify(CAMP_FIELDS)} : ${JSON.stringify(AG_FIELDS)} }}`,
      filtering: `={{ JSON.stringify({ campaign_ids: [String(${from}.campaign_id ?? '').replace(/\\D/g, '') || '0'] }) }}`, page_size: '1000' }),
    options: {} }, { ...ttCred, onError: 'continueRegularOutput', notes });

  // ---------- 🟧 TikTok: validate with code, re-read live (no validate-only in TikTok), then card ----------
  code('TikTok Validate Proposals', [X3, Y1], String.raw`// One item per AI pick. Never trust the AI's numbers: target, amounts and evidence come from TikTok Build Candidates.
const cfg = $('Workflow Config').first().json;
const b = $('TikTok Build Candidates').first().json;
const byId = new Map((b.candidates ?? []).map((c) => [c.candidate_id, c]));
const max = Number(cfg.tiktok_max_cards_per_run) || 5, lim = Math.min(Number(cfg.max_budget_change_pct) || 30, 30);
const protectedIds = new Set((b.protected ?? []).map((p) => p.target_id));
const used = new Set();
const out = [];
let n = 0;
for (const p of ($json.output?.proposals ?? [])) {
  const c = byId.get(String(p.candidate_id ?? ''));
  const item = { platform: 'tiktok', valid: false, invalid_reason: '', candidate_id: String(p.candidate_id ?? ''), reason: String(p.reason ?? ''), expected_impact: String(p.expected_impact ?? ''), risk: p.risk,
    change_type: c?.action ?? '', level: c?.level ?? '', target_id: c?.target_id ?? '', target_name: c?.target_name ?? '', campaign_id: c?.campaign_id ?? '', campaign_name: c?.campaign_name ?? '',
    before_amount: c?.before_amount ?? 0, proposed_amount: c?.proposed_amount ?? 0, change_pct: c?.change_pct ?? 0, before_value: c?.before_value ?? '', after_value: c?.after_value ?? '',
    metrics: c?.metrics ?? {}, evidence: c?.evidence ?? [], target_label: c ? (c.level === 'campaign' ? 'แคมเปญ "' : 'ad group "') + c.target_name + '"' : String(p.candidate_id ?? '') };
  if (!c) item.invalid_reason = 'candidate_id ไม่อยู่ในรายการคัดกรอง: ' + p.candidate_id;
  else if (protectedIds.has(c.target_id)) item.invalid_reason = 'อยู่ในรายการห้ามแตะ';
  else if (used.has(c.target_id)) item.invalid_reason = 'ซ้ำกับข้อเสนอก่อนหน้า';
  else if (n >= max) item.invalid_reason = 'เกินจำนวนการ์ดต่อรอบ (' + max + ')';
  else if (c.action !== 'tiktok_pause_adgroup' && !(c.proposed_amount > 0 && Math.abs(c.change_pct) <= lim)) item.invalid_reason = 'งบใหม่เกินเพดาน ' + lim + '%';
  else if (!String(item.reason).trim()) item.invalid_reason = 'AI ไม่ให้เหตุผล';
  else {
    used.add(c.target_id); n++; item.valid = true;
    if (c.action === 'tiktok_pause_adgroup' && item.risk === 'low') item.risk = 'medium';
    if (!['low', 'medium', 'high'].includes(item.risk)) item.risk = 'medium';
    if (Math.abs(c.change_pct) > 30) item.risk = 'high'; // CLAUDE.md §5.4 (unreachable while the ceiling above is ≤ 30%)
  }
  out.push({ json: item });
}
return out;`, 'จับคู่ candidate_id กับรายการที่โค้ดคัดไว้ ไม่ใช้ตัวเลขจาก AI');
  add('TikTok Proposal Valid?', 'if', 2.2, [X3 + 200, Y1], { conditions: cond('={{ $json.valid }}'), options: {} });
  liveGet('TikTok Read Live Before Card', [X3 + 400, Y1], '$json', 'TikTok ไม่มี validate-only: อ่านค่าจริงแบบอ่านอย่างเดียวก่อนสร้างการ์ดแทน (ต่างจาก CLAUDE.md ข้อ 9 ดู docs/v6-tiktok-setup.md)');
  code('TikTok Check Live Before Card', [X3 + 600, Y1], String.raw`// Stand-in for validateOnly (TikTok has none): re-check the live object with the same rules the red zone uses. Writes nothing.
${CHECK}
const p = $('TikTok Proposal Valid?').item.json;
const r = ttCheck($json, { ...p, new_amount: p.proposed_amount }, $('Workflow Config').first().json);
return { json: { ...p, live_ok: r.error === '', live_error: r.error, live_value: r.current_value } };`, 'TikTok ไม่มี validate-only จึงเทียบค่าจริงด้วยกฎเดียวกับโซนแดง', { mode: 'runOnceForEachItem' });
  add('TikTok Still Valid Before Card?', 'if', 2.2, [X3 + 800, Y1], { conditions: cond('={{ $json.live_ok }}'), options: {} });
  add('Create TikTok Approval Card', 'httpRequest', 4.4, [X3 + 1000, Y1], { ...clone(N('Create Meta Approval Card').parameters),
    jsonBody: "={{ JSON.stringify((p => ({ platform: 'tiktok', customer_id: String($('Workflow Config').first().json.tiktok_advertiser_id).trim(), account_id: String($('Workflow Config').first().json.tiktok_advertiser_id).trim(), type: p.change_type, campaign_id: p.campaign_id, campaign_name: p.campaign_name, target_level: p.level, target_id: p.target_id, target_name: p.target_name, before: p.change_type === 'tiktok_pause_adgroup' ? { status: 'ENABLE' } : { amount: p.before_amount }, proposed: p.change_type === 'tiktok_pause_adgroup' ? { status: 'DISABLE' } : { amount: p.proposed_amount }, reason: p.reason, evidence: p.evidence, risk: p.risk, expected_impact: p.expected_impact, source: 'ai' }))($json)) }}" },
    { credentials: clone(N('Create Meta Approval Card').credentials ?? {}), onError: 'continueRegularOutput', notes: 'ชนิดใหม่ tiktok_* ต้องให้ Smartboss เปิดใน allowed_types ก่อน (docs/tiktok-ads-api-contract.md)' });
  const logInv = copy('Log Meta Invalid Proposal', 'Log TikTok Invalid Proposal', [X3 + 400, Y1 + 220]);
  logInv.parameters.columns.value = { ...logInv.parameters.columns.value, event: 'tiktok_proposal_invalid', decided_by: 'TikTok Proposal Validator', note: "={{ 'tiktok · ' + ($json.invalid_reason ?? '') + ' · ' + ($json.target_label ?? '') }}" };
  const logRej = copy('Log Meta Invalid Proposal', 'Log TikTok Stale Before Card', [X3 + 1000, Y1 + 220]);
  logRej.parameters.columns.value = { ...logRej.parameters.columns.value, event: 'tiktok_live_check_failed', decided_by: 'TikTok live re-read', note: "={{ 'tiktok · ' + ($json.live_error ?? '') + ' · ' + ($json.target_label ?? '') }}" };
  chain('TikTok Optimization Agent', 'TikTok Validate Proposals', 'TikTok Proposal Valid?', 'TikTok Read Live Before Card', 'TikTok Check Live Before Card', 'TikTok Still Valid Before Card?', 'Create TikTok Approval Card');
  link('TikTok Proposal Valid?', 'Log TikTok Invalid Proposal', 1);
  link('TikTok Still Valid Before Card?', 'Log TikTok Stale Before Card', 1);

  // ---------- 🟥 red zone: approved TikTok changes get their own write row ----------
  const pa = N('Prepare Approved Change').parameters.assignments.assignments;
  const plat = pa.find((a) => a.id === 'v5_platform'); if (!plat) throw Error('Prepare Approved Change: v5_platform missing');
  plat.value = "={{ String($json.proposal.type ?? '').startsWith('meta_') ? 'meta' : String($json.proposal.type ?? '').startsWith('tiktok_') ? 'tiktok' : 'google' }}";
  pa.push({ id: 'v6_tiktok_level', name: 'tiktok_level', value: "={{ $json.proposal.type === 'tiktok_set_campaign_budget' ? 'campaign' : 'adgroup' }}", type: 'string' });
  const rx = N('Route Execute By Platform').parameters.rules.values;
  if (rx.map((r) => r.outputKey).join() !== 'meta,google') throw Error('Route Execute By Platform outputs changed: ' + rx.map((r) => r.outputKey));
  // Google stays output 1 (v4/v5 checks). TikTok is output 2, so its row sits under the Google block: no crossing wires at the router.
  rx[1].conditions.conditions[0].leftValue = "={{ $json.platform !== 'meta' && $json.platform !== 'tiktok' }}";
  rx.push(rule('tiktok', "={{ $json.platform === 'tiktok' }}"));

  const ks = ['Log Kill Switch Block', 'Blocked After Claim?', 'Report Kill Switch Block'];
  const red = N('Note 4 Execute');
  const inRed = (n) => !n.type.endsWith('stickyNote') && n.position[0] >= red.position[0] && n.position[0] <= red.position[0] + red.parameters.width;
  const yT = Math.max(...w.nodes.filter((n) => inRed(n) && !ks.includes(n.name)).map((n) => n.position[1])) + 260;
  const xR = N('Meta Read Current Value').position[0], step = 220;
  const Xr = (i) => xR + i * step;
  liveGet('TikTok Read Current Value', [Xr(0), yT], '$json', 'อ่านค่าจริงจาก TikTok ก่อนยิง (อ่านอย่างเดียว)');
  code('TikTok Check Current Value', [Xr(1), yT], String.raw`// Compare the live TikTok object with the proposal's "before" and build the body for the single TikTok write node.
${CHECK}
const req = $('Route Execute By Platform').item.json;
const r = ttCheck($json, req, $('Workflow Config').first().json);
const pause = req.change_type === 'tiktok_pause_adgroup';
return { json: { ...req, platform: 'tiktok', tiktok_level: r.level, matches: r.error === '', stale_error: r.error, current_amount: r.current_amount, current_value: r.current_value,
  tiktok_body: r.body, tiktok_path: r.path, resource_name: String(req.target_id), target_label: (r.level === 'campaign' ? 'แคมเปญ "' : 'ad group "') + r.name + '"',
  before_value: pause ? 'ENABLE' : '฿' + fmt(req.before_amount) + '/วัน', after_value: pause ? 'DISABLE' : '฿' + fmt(req.new_amount) + '/วัน' } };`, 'เทียบค่าจริงกับ before + ตรวจบัญชีและ ad group สุดท้าย + สร้าง body ให้ node เขียนจุดเดียว (เฉพาะงบรายวัน/หยุด ห้ามลบ)', { mode: 'runOnceForEachItem' });
  add('TikTok Value Still Matches?', 'if', 2.2, [Xr(2), yT], { conditions: cond('={{ $json.matches }}'), options: {} });
  add('Apply TikTok Change', 'httpRequest', 4.4, [Xr(3), yT], {
    method: 'POST', url: `${TT}/{{ ['adgroup/update/', 'campaign/update/', 'adgroup/status/update/'].includes($json.tiktok_path) ? $json.tiktok_path : 'invalid-path/' }}`, ...ttAuth,
    sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.tiktok_body) }}', options: {} },
    { ...ttCred, onError: 'continueErrorOutput', notes: 'จุดเดียวที่เขียน TikTok Ads ได้จริง (หยุด ad group หรือเปลี่ยนงบรายวันเท่านั้น) · TikTok ไม่มี validate-only · ตอบ 200 แม้ error ต้องดู code ใน TikTok Result: Applied' });
  liveGet('TikTok Read Back Value', [Xr(4), yT], "$('TikTok Check Current Value').item.json", 'อ่านค่ากลับหลังเขียน (อ่านอย่างเดียว)');
  const RESULT = String.raw`const num = (v) => Number(v ?? 0) || 0, fmt = (n) => Number(n).toLocaleString('en-US');
const pick = (c, x) => ({ platform: 'tiktok', source: c.source, proposal_id: c.proposal_id, customer_id: c.customer_id, campaign_id: c.campaign_id, campaign_name: c.campaign_name,
  target_id: c.target_id, tiktok_level: c.tiktok_level, before_amount: c.before_amount, new_amount: c.new_amount, confidence: c.confidence, decided_by: c.decided_by, change_type: c.change_type,
  target_label: c.target_label, before_value: c.before_value, current_amount: c.current_amount, resource_name: x.status === 'applied' ? c.target_id : '', resource_names: x.status === 'applied' ? [c.target_id] : [], ...x });`;
  code('TikTok Result: Applied', [Xr(5), yT], String.raw`${RESULT}
// TikTok answers HTTP 200 even when it refuses: the write counts only if code = 0 AND the read-back shows the new value.
const c = $('TikTok Check Current Value').item.json;
const ap = $('Apply TikTok Change').item.json;
const id = String(c.target_id);
const live = Number($json.code) === 0 ? ($json.data?.list ?? []).find((x) => String(c.tiktok_level === 'campaign' ? x.campaign_id : x.adgroup_id) === id) : null;
let ok = Number(ap.code) === 0, after_amount = 0, after_value = '';
if (c.change_type === 'tiktok_pause_adgroup') { after_value = live?.operation_status ?? ''; ok = ok && after_value === 'DISABLE'; }
else { after_amount = num(live?.budget); after_value = '฿' + fmt(after_amount) + '/วัน'; ok = ok && Math.abs(after_amount - num(c.new_amount)) < 0.01; }
const why = Number(ap.code) !== 0 ? 'TikTok ตอบ code ' + ap.code + ': ' + String(ap.message ?? '').slice(0, 300) : 'อ่านค่ากลับจาก TikTok ไม่ตรงกับค่าที่ตั้ง (' + (after_value || 'ไม่พบ') + ')';
return { json: pick(c, { status: ok ? 'applied' : 'failed', error: ok ? '' : why, after_amount, after_value }) };`, 'ตรวจ code ของ TikTok + อ่านค่ากลับแล้วตัดสินผล', { mode: 'runOnceForEachItem' });
  code('TikTok Result: Failed', [Xr(5), yT + 150], String.raw`${RESULT}
const c = $('TikTok Check Current Value').item.json;
return { json: pick(c, { status: 'failed', error: String($json.error?.message ?? $json.message ?? JSON.stringify($json.error ?? $json)).slice(0, 500), after_amount: c.before_amount, after_value: c.before_value }) };`, 'รูปผลลัพธ์เดียวกับ Applied', { mode: 'runOnceForEachItem' });
  code('TikTok Result: Stale', [Xr(5), yT + 300], String.raw`${RESULT}
const c = $json;
return { json: pick(c, { status: 'stale', error: c.stale_error, after_amount: c.current_amount, after_value: c.current_value }) };`, 'รูปผลลัพธ์เดียวกับ Applied', { mode: 'runOnceForEachItem' });
  add('TikTok Outcome', 'noOp', 1, [Xr(6), yT + 150], {});
  const audit = copy('Write Meta Audit Log', 'Write TikTok Audit Log', [Xr(7), yT]);
  audit.parameters.columns.value = { ...audit.parameters.columns.value, event: 'tiktok_change', note: "={{ ['tiktok', $json.change_type, $json.target_label, $json.before_value + ' → ' + $json.after_value, $json.error || $json.target_id].join(' · ') }}" };
  const rpt = copy('Report Meta Result To Smartboss', 'Report TikTok Result To Smartboss', [Xr(7), yT + 150]);
  rpt.notes = 'ส่งผล applied / failed / stale กลับ Smartboss (POST /proposals/{id}/result)';
  rpt.parameters.jsonBody = "={{ JSON.stringify($json.status === 'applied' ? { status: 'applied', result: { platform: 'tiktok', resource_names: $json.resource_names, before: $json.before_value, after: $json.after_value } } : { status: $json.status, error: $json.error }) }}";
  link('Route Execute By Platform', 'TikTok Read Current Value', 2);
  chain('TikTok Read Current Value', 'TikTok Check Current Value', 'TikTok Value Still Matches?', 'Apply TikTok Change', 'TikTok Read Back Value', 'TikTok Result: Applied', 'TikTok Outcome');
  link('TikTok Value Still Matches?', 'TikTok Result: Stale', 1);
  link('Apply TikTok Change', 'TikTok Result: Failed', 1);
  link('TikTok Result: Failed', 'TikTok Outcome'); link('TikTok Result: Stale', 'TikTok Outcome');
  link('TikTok Outcome', 'Write TikTok Audit Log'); link('TikTok Outcome', 'Report TikTok Result To Smartboss');

  // Kill-switch block moves under the TikTok row so the Route Execute → TikTok wire does not cross it.
  const ksY = yT + 560;
  N('Log Kill Switch Block').position = [N('Log Kill Switch Block').position[0], ksY];
  N('Blocked After Claim?').position = [N('Blocked After Claim?').position[0], ksY + 180];
  N('Report Kill Switch Block').position = [N('Report Kill Switch Block').position[0], ksY + 180];
  red.parameters.height = ksY + 180 + 220 - red.position[1];
  red.parameters.width = Math.max(red.parameters.width, Xr(7) + 260 - red.position[0]);
  red.parameters.content = red.parameters.content.replace('แถวล่าง **Google**: เขียนที่ `Apply Change` เท่านั้น', 'แถวกลาง **Google**: เขียนที่ `Apply Change` เท่านั้น')
    + '\n\n**v6 แถวล่าง TikTok**: เขียนที่ `Apply TikTok Change` จุดเดียว (หยุด ad group / งบรายวัน) ผ่าน Claim + Kill Switch + เช็คค่าเดิมเหมือน Meta · TikTok ไม่มี validate-only · Kill Switch block ย้ายลงล่างสุดเพื่อไม่ให้เส้นไขว้';

  // ---------- stickies for the TikTok band (same columns as the Meta band) ----------
  const band = (metaName, name, color, content) => { const m = N(metaName); note(name, [m.position[0], top], m.parameters.width, BAND, color, content); };
  band('Note 1 Meta', 'Note 1 TikTok', 5, `## 1️⃣ ดึงข้อมูล · TikTok Ads (อ่านอย่างเดียว ไม่มี AI)
campaigns → ad groups → รายงานรายวัน 30 วัน (BASIC / AUCTION_ADGROUP) → ส่ง Smartboss \`/ingest/tiktok/adgroups\` (ร่างสัญญา docs/tiktok-ads-api-contract.md)
TikTok ตอบ HTTP 200 แม้ error ต้องดู \`code = 0\` ทุกหน้า · เงินเป็นหน่วยสกุลบัญชี ไม่ต้องหาร`);
  band('Note 2 Meta Rules', 'Note 2 TikTok Rules', 5, `## 2️⃣ วิเคราะห์ · TikTok: คัดด้วยกฎ (ไม่มี AI)
ทุก \`tiktok_cycle_days\` วัน · ห้ามแตะ ad group ที่อาจอยู่ใน Learning / อายุไม่ถึง / เพิ่งแก้ / Smart+
(API ไม่มี field Learning ใช้ตัวแทน: อายุ + จำนวนผลลัพธ์ + modify_time)`);
  band('Note 2 Meta AI', 'Note 2 TikTok AI', 6, `## 2️⃣ วิเคราะห์ · TikTok: AI เลือกจากรายการเท่านั้น
อ้าง \`candidate_id\` · ตัวเลขงบมาจากโค้ด · ไม่มี tool · ไม่มีเส้นเข้าโซนแดง`);
  band('Note 3 Meta', 'Note 3 TikTok', 2, `## 3️⃣ ตรวจ + ส่งการ์ด · TikTok
⚠️ TikTok **ไม่มี validate-only** จึงอ่านค่าจริง (GET) แล้วเช็คด้วยกฎเดียวกับโซนแดงแทน ต่างจาก CLAUDE.md ข้อ 9 · คนอนุมัติทุกใบ · ไม่เกิน \`tiktok_max_cards_per_run\` ใบ/รอบ`);
  const setup = N('Note Setup');
  setup.parameters.content = setup.parameters.content
    .replace('**Facebook Graph API** (Meta System User token)', '**Facebook Graph API** (Meta System User token), **TikTok Business API** (Header Auth `Access-Token`)')
    + '\n\n**v6 TikTok:** `enable_tiktok` + `tiktok_advertiser_id` + `tiktok_*` ดู docs/v6-tiktok-setup.md · Route Daily / Route Execute By Platform มี output `tiktok`';
};
