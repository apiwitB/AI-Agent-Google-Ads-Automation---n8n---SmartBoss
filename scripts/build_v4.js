// Builds workflows/smartboss-ads-agent-v4.json from the v3 production export. v3 is never modified.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const src = process.argv[2] || 'C:/Users/IT/Downloads/Smartboss Ads Agent v3 - Production.json';
const w = JSON.parse(fs.readFileSync(src, 'utf8'));
const N = (n) => { const x = w.nodes.find((y) => y.name === n); if (!x) throw Error('no node ' + n); return x; };
// Replace inside every string of a node; fail if nothing matched.
const rep = (o, a, b, all) => {
  let hits = 0;
  const go = (v) => typeof v === 'string' ? (v.includes(a) ? (hits++, all ? v.split(a).join(b) : v.replace(a, () => b)) : v)
    : Array.isArray(v) ? v.map(go) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, go(x)])) : v;
  o.parameters = go(o.parameters); if (!hits) throw Error('no match in ' + o.name + ': ' + a);
};
const clone = (x) => JSON.parse(JSON.stringify(x));
const add = (name, type, typeVersion, position, parameters, extra = {}) => { const n = { id: crypto.randomUUID(), name, type: 'n8n-nodes-base.' + type, typeVersion, position, parameters, ...extra }; w.nodes.push(n); return n; };
const link = (a, b, out = 0) => { const m = ((w.connections[a] ??= {}).main ??= []); while (m.length <= out) m.push([]); m[out] ??= []; m[out].push({ node: b, type: 'main', index: 0 }); };
const chain = (...names) => names.reduce((a, b) => (link(a, b), b));
const note = (name, position, width, height, color, content) => add(name, 'stickyNote', 1, position, { content, width, height, color });
const cond = (leftValue, rightValue = '', operator = { type: 'boolean', operation: 'true', singleValue: true }) => ({ options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 }, conditions: [{ id: crypto.randomUUID(), leftValue, rightValue, operator }], combinator: 'and' });
const eq = { type: 'string', operation: 'equals' };
const CFG = "$('Workflow Config').first().json", CYC = "$('Cycle Due?').first().json";

Object.assign(w, { name: 'Smartboss Ads Agent v4 - Production', active: false, pinData: {} });
for (const k of ['id', 'versionId']) delete w[k];
w.settings.timezone = 'Asia/Bangkok';
for (const n of w.nodes) if (n.position[0] >= 5300) n.position = [n.position[0] + 2300, n.position[1]];

// ---------- config + triggers ----------
N('Smartboss Webhook').webhookId = crypto.randomUUID();
N('Smartboss Webhook').parameters.path = 'smartboss-ads-agent-v4';
const as = N('Workflow Config').parameters.assignments.assignments;
const set = (name, value) => { const a = as.find((x) => x.name === name); if (a) a.value = value; else as.push({ id: 'v4_' + name, name, value, type: typeof value }); };
for (const [k, v] of Object.entries({
  trigger_source: "={{ $json.event ?? ($('Budget Guard Every Hour').isExecuted ? 'budget_guard' : $('Heartbeat Every 5 Min').isExecuted ? 'heartbeat' : 'daily') }}",
  min_days: 7, kw_min_clicks: 30, kw_min_cost: 1000, st_min_clicks: 30, st_min_cost: 1000,
  cycle_days: 7, target_roas: 4, conversion_diff_max_pct: 30, session_ratio_min_pct: 70,
  enable_ga4: true, enable_search_console: true, enable_gtm: true,
  ga4_property_id: '', search_console_site: '', gtm_account_id: '', gtm_container_id: '',
  enable_budget_guard: true, guard_auto_apply: false, monthly_budget: 0, guard_fast_pct: 50,
})) set(k, v);
add('Budget Guard Every Hour', 'scheduleTrigger', 1.3, [4496, 12896], { rule: { interval: [{ field: 'hours' }] } });
link('Budget Guard Every Hour', 'Workflow Config');
const rt = N('Route Trigger').parameters.rules.values;
for (const key of ['budget_guard', 'analysis.force']) rt.push({ conditions: cond('={{ $json.trigger_source }}', key, eq), renameOutput: true, outputKey: key });
w.connections['Route Trigger'].main[0] = [];
link('Route Trigger', 'Cycle Due?', 0);
link('Route Trigger', 'Guard Enabled?', 4);
link('Route Trigger', 'Cycle Due?', 5);
rep(N('Send Heartbeat'), '"version": "3.0", "workflow": "ads-agent-manager-v3"', '"version": "4.0", "workflow": "ads-agent-manager-v4"');

// ---------- gate 1: cycle + sources ----------
const code = (name, pos, jsCode, why) => add(name, 'code', 2, pos, { jsCode }, { notes: 'Why Code: ' + why });
code('Cycle Due?', [5300, 12096], `// 7-day gate. last_cycle is saved only after all data was read (Attach Keyword Candidates).
const cfg = $('Workflow Config').first().json;
const sd = $getWorkflowStaticData('global');
const today = $now.setZone('Asia/Bangkok').startOf('day');
const forced = cfg.trigger_source === 'analysis.force';
const passed = sd.last_cycle ? Math.round(today.diff(DateTime.fromISO(sd.last_cycle, { zone: 'Asia/Bangkok' }), 'days').days) : null;
if (!forced && passed !== null && passed < Number(cfg.cycle_days)) return [];
const d = (n) => today.minus({ days: n }).toISODate();
return [{ json: { forced, forced_by: forced ? String(cfg.data?.user_name ?? cfg.data?.user_id ?? 'ไม่ระบุ') : '', days_since_last: passed, today: d(0), from: d(9), to: d(3), prev_from: d(16), prev_to: d(10), yesterday: d(1) } }];`, 'ต้องจำวันรอบล่าสุดข้าม execution และคำนวณช่วงวัน');
add('Forced Run?', 'if', 2.2, [5520, 12096], { conditions: cond('={{ $json.forced }}'), options: {} });
const lf = Object.assign(clone(N('Close Rejected Proposal')), { id: crypto.randomUUID(), name: 'Log Forced Run', position: [5744, 11920], onError: 'continueRegularOutput' });
lf.parameters.columns.value = { event: 'forced_analysis', source: 'human', status: 'started', decided_by: '={{ $json.forced_by }}', note: 'บังคับรันวิเคราะห์ก่อนครบรอบ' };
w.nodes.push(lf);
chain('Cycle Due?', 'Forced Run?', 'Log Forced Run', 'Fetch GA4');
link('Forced Run?', 'Fetch GA4', 1);
const retry = { retryOnFail: true, maxTries: 3, waitBetweenTries: 3000 };
const gg = (name, x, url, method, body) => add(name, 'httpRequest', 4.4, [x, 12096], { method, url, authentication: 'predefinedCredentialType', nodeCredentialType: 'googleApi', ...(body ? { sendBody: true, specifyBody: 'json', jsonBody: body } : {}), options: {} }, { ...retry, executeOnce: true, onError: 'continueRegularOutput', notes: 'Why HTTP: อ่านอย่างเดียวด้วย Service Account ตัวเดียว ปิดใช้ด้วย enable_* ใน Workflow Config' });
const ga = (dims) => `{ dateRanges: [{ startDate: ${CYC}.from, endDate: ${CYC}.to }], dimensions: ${dims}.map(name => ({ name })), metrics: ['sessions','engagementRate','keyEvents'].map(name => ({ name })), dimensionFilter: { filter: { fieldName: 'sessionSourceMedium', stringFilter: { matchType: 'EXACT', value: 'google / cpc' } } }, limit: '10000' }`;
gg('Fetch GA4', 5968, `=https://analyticsdata.googleapis.com/v1beta/properties/{{ ${CFG}.ga4_property_id }}:batchRunReports`, 'POST', `={{ JSON.stringify({ requests: [${ga("['sessionGoogleAdsCampaignId']")}, ${ga("['sessionGoogleAdsCampaignId','landingPage']")}] }) }}`);
gg('Fetch Search Console', 6192, `=https://searchconsole.googleapis.com/webmasters/v3/sites/{{ encodeURIComponent(${CFG}.search_console_site) }}/searchAnalytics/query`, 'POST', `={{ JSON.stringify({ startDate: ${CYC}.from, endDate: ${CYC}.today, dimensions: ['date','query'], dataState: 'final', rowLimit: 25000 }) }}`);
gg('Fetch GTM Live Version', 6416, `=https://tagmanager.googleapis.com/tagmanager/v2/accounts/{{ ${CFG}.gtm_account_id }}/containers/{{ ${CFG}.gtm_container_id }}/versions:live`, 'GET');
const ads = (name, pos, q) => add(name, 'httpRequest', 4.4, pos, { ...clone(N('Fetch Keywords 30 Days').parameters), jsonBody: `={{ JSON.stringify({ query: ${q} }) }}` }, { ...retry, executeOnce: true, notes: 'Why HTTP: GAQL อ่านอย่างเดียว' });
ads('Fetch Recent Changes', [6640, 12096], `"SELECT change_event.change_date_time, change_event.change_resource_type, change_event.change_resource_name, change_event.campaign FROM change_event WHERE change_event.change_date_time >= '" + ${CYC}.from + "' AND change_event.change_date_time <= '" + $now.setZone('Asia/Bangkok').plus({ days: 1 }).toISODate() + "' AND change_event.change_resource_type IN ('CAMPAIGN','CAMPAIGN_BUDGET','AD_GROUP_CRITERION','CAMPAIGN_CRITERION') ORDER BY change_event.change_date_time DESC LIMIT 10000"`);
const SPEND = `"SELECT campaign.id, segments.date, metrics.cost_micros FROM campaign WHERE segments.date DURING THIS_MONTH AND metrics.cost_micros > 0"`;
ads('Fetch Month Spend', [6864, 12096], SPEND);
code('Check Sources', [7088, 12096], `// Are all sources complete for the window? Incomplete = postpone to tomorrow, never send partial data to AI.
const cfg = $('Workflow Config').first().json, c = $('Cycle Due?').first().json;
const get = (n) => $(n).first().json;
const problems = [];
const ga = get('Fetch GA4'), gs = get('Fetch Search Console'), gt = get('Fetch GTM Live Version');
const msg = (x) => String(x?.error?.message ?? x?.error ?? 'ไม่มีข้อมูล').slice(0, 120);
if (cfg.enable_ga4 && (!Array.isArray(ga.reports) || ga.error)) problems.push('GA4: ' + msg(ga));
if (cfg.enable_search_console) {
  if (gs.error) problems.push('Search Console: ' + msg(gs));
  else if (!(gs.rows ?? []).some((r) => r.keys[0] >= c.to)) problems.push('Search Console: ยังไม่มีข้อมูลถึง ' + c.to);
}
if (cfg.enable_gtm && (gt.error || !gt.containerVersionId)) problems.push('Tag Manager: ' + msg(gt));
return [{ json: { ready: problems.length === 0, problems } }];`, 'ตรวจ 3 แหล่งพร้อมกันตามสวิตช์ enable_*');
add('Sources Ready?', 'if', 2.2, [7312, 12096], { conditions: cond('={{ $json.ready }}'), options: {} });
const post = (name, pos, text) => add(name, 'httpRequest', 4.4, pos, { ...clone(N('Post Auto Failure In Chat').parameters), jsonBody: `={{ JSON.stringify({ text: ${text} }) }}` }, { onError: 'continueRegularOutput', ...retry });
post('Post Cycle Postponed', [7312, 12400], `'⏳ เลื่อนรอบวิเคราะห์ไป 1 วัน เพราะข้อมูลไม่ครบ\\n' + $json.problems.join('\\n') + '\\nพรุ่งนี้ 06:00 ระบบลองใหม่เอง'`);
chain('Fetch GA4', 'Fetch Search Console', 'Fetch GTM Live Version', 'Fetch Recent Changes', 'Fetch Month Spend', 'Check Sources', 'Sources Ready?');
link('Sources Ready?', 'Fetch Keywords 30 Days'); link('Sources Ready?', 'Fetch Campaign Metrics 30 Days'); link('Sources Ready?', 'Post Cycle Postponed', 1);
note('Sticky Sources v4', [5260, 11660], 2260, 960, 5, '## 🟦 ด่าน 1ก: ครบ 7 วัน + ดึงข้อมูลให้ครบ (อ่านอย่างเดียว ไม่มี AI)\nเช็คทุกวัน 06:00 แต่ทำงานจริงเมื่อห่างรอบก่อนครบ 7 วัน ใช้ข้อมูล D-9 ถึง D-3\nGA4 → Search Console → Tag Manager → ประวัติการแก้ Ads · ไม่ครบ = เลื่อน 1 วัน\nปิดแหล่งที่ยังไม่พร้อมได้ด้วย `enable_ga4` / `enable_search_console` / `enable_gtm`');

// ---------- ads reads: D-9..D-3 vs previous 7 days ----------
const fc = N('Fetch Campaign Metrics 30 Days').parameters;
fc.url = N('Fetch Keywords 30 Days').parameters.url;
const q = JSON.parse(fc.jsonBody).query.split('DURING LAST_30_DAYS');
fc.jsonBody = `={{ JSON.stringify({ query: ${JSON.stringify(q[0])} + "BETWEEN '" + ${CYC}.prev_from + "' AND '" + ${CYC}.yesterday + "'" + ${JSON.stringify(q[1])} }) }}`;
for (const n of ['Fetch Keywords 30 Days', 'Fetch Search Terms 30 Days']) rep(N(n), 'DURING LAST_30_DAYS', `BETWEEN '" + ${CYC}.from + "' AND '" + ${CYC}.to + "'`);
rep(N('Fetch Keywords 30 Days'), 'ad_group_criterion.status, metrics', 'ad_group_criterion.status, ad_group_criterion.effective_cpc_bid_micros, metrics');
w.connections['Flatten Daily Rows'].main[0] = [];
link('Flatten Daily Rows', 'Send Rows To Smartboss'); link('Flatten Daily Rows', 'Only Analysis Window');
const tp = N('Total Per Campaign').position;
add('Only Analysis Window', 'filter', 2.2, [tp[0] - 60, tp[1]], { conditions: cond(`={{ $json.date >= ${CYC}.from && $json.date <= ${CYC}.to }}`), options: {} });
for (const n of ['Total Per Campaign', 'Compute KPI']) N(n).position[0] += 110;
for (const n of ['Attach Keyword Candidates', 'Enough Data?']) N(n).position[0] += 110;
link('Only Analysis Window', 'Total Per Campaign');
rep(N('Mark Sync Complete'), "$today.minus(30, 'days').toISODate()", CYC + '.prev_from');
rep(N('Mark Sync Complete'), "$today.minus(1, 'days').toISODate()", CYC + '.yesterday');
const sh = N('Show Not Enough Data On Dashboard');
rep(sh, "$today.minus(30, 'days').toISODate()", CYC + '.from'); rep(sh, "$today.minus(1, 'days').toISODate()", CYC + '.to');
rep(sh, "'ข้อมูลไม่เพียงพอ: '", "($json.cross_check.stop_kind ? 'หยุดรอบนี้: ' : 'ข้อมูลไม่เพียงพอ: ')");
rep(sh, "body: 'มีข้อมูล '", "body: $json.cross_check.stop_reason ? $json.cross_check.stop_reason : 'มีข้อมูล '");
rep(sh, 'notify: false', "notify: $json.cross_check.stop_kind === 'tag'");

// ---------- keyword expensive / cheap ----------
const bk = N('Build Keyword Candidates');
rep(bk, 'conversions: r2(r.metrics?.conversions),', "conversions: r2(r.metrics?.conversions), value: r2(r.metrics?.conversionsValue), bid: r2(num(r.adGroupCriterion?.effectiveCpcBidMicros) / 1e6), bidding: r.campaign?.biddingStrategyType ?? '',");
rep(bk, 'const out = [];', `// --- v4: price x return groups (CPC median of the account, ROAS target) + organic position from Search Console ---
const targetRoas = num(cfg.target_roas);
const org = new Map();
if (cfg.enable_search_console) {
  const c0 = $('Cycle Due?').first().json;
  for (const r of ($('Fetch Search Console').first().json.rows ?? [])) {
    if (r.keys[0] < c0.from || r.keys[0] > c0.to) continue;
    const key = String(r.keys[1]).toLowerCase(), o = org.get(key) ?? { w: 0, s: 0 };
    const im = Math.max(1, num(r.impressions)); o.w += im; o.s += im * num(r.position); org.set(key, o);
  }
}
const allKw = [...camps.values()].flatMap((c) => c.kws).filter((k) => k.status === 'ENABLED' && k.clicks >= kwMinClicks);
const cpcs = allKw.map((k) => k.cost / k.clicks).sort((a, b) => a - b), mid = Math.floor(cpcs.length / 2);
const medCpc = cpcs.length ? (cpcs.length % 2 ? cpcs[mid] : (cpcs[mid - 1] + cpcs[mid]) / 2) : 0;
for (const k of allKw) {
  const o = org.get(String(k.text).toLowerCase());
  k.cpc = r2(k.cost / k.clicks); k.roas = k.cost ? r2(k.value / k.cost) : 0; k.organic = o ? Math.round(o.s / o.w * 10) / 10 : null;
  const exp = k.cost / k.clicks > medCpc, good = k.roas >= targetRoas;
  k.group = (exp ? 'แพง' : 'ถูก') + ' · ' + (good ? 'คุ้ม' : 'ไม่คุ้ม');
  k.bid_pct = good && k.organic !== null && k.organic <= 3 ? -15 : good && !exp ? 15 : !good && exp && k.conversions > 0 ? -20 : 0;
}
const out = [];`);
rep(bk, 'if (!pauses.length && !negs.length) continue;', `const groups = c.kws.filter((k) => k.group).sort((a, b) => b.cost - a.cost).slice(0, 30)
    .map((k) => ({ text: k.text, group: k.group, cpc: k.cpc, cost: k.cost, conversions: k.conversions, roas: k.roas, organic_position: k.organic }));
  const bids = c.kws.filter((k) => k.bid_pct && k.bid > 0 && k.bidding === 'MANUAL_CPC' && !isBrand(k.text)).sort((a, b) => b.cost - a.cost).slice(0, 3)
    .map((k) => ({ criterion_id: k.criterion_id, ad_group_id: k.ad_group_id, ad_group_name: k.ad_group_name, text: k.text, match_type: k.match_type, group: k.group, impressions: k.impressions,
      clicks: k.clicks, cost: k.cost, conversions: k.conversions, roas: k.roas, cpc: k.cpc, organic_position: k.organic, current_bid: k.bid, suggested_bid: r2(k.bid * (1 + k.bid_pct / 100)), change_pct: k.bid_pct }));
  if (!pauses.length && !negs.length && !groups.length) continue;`);
rep(bk, 'blocked_last_enabled: blocked,', 'blocked_last_enabled: blocked, bid_candidates: bids, groups, median_cpc: r2(medCpc),');
rep(bk, 'LAST_30_DAYS', 'D-9..D-3');

const ak = N('Attach Keyword Candidates');
rep(ak, 'return $input.all().map((it, i) => {', `// --- v4: cross-source checks per campaign ---
const cyc = $('Cycle Due?').first().json;
const num = (v) => Number(v ?? 0) || 0, r1 = (v) => Math.round(v * 10) / 10;
const ga = new Map(), land = new Map();
if (cfg.enable_ga4) {
  const m = (r) => ({ sessions: num(r.metricValues[0].value), engagement_pct: r1(num(r.metricValues[1].value) * 100), key_events: num(r.metricValues[2].value) });
  const [byCamp, byPage] = $('Fetch GA4').first().json.reports ?? [];
  for (const r of byCamp?.rows ?? []) ga.set(r.dimensionValues[0].value, m(r));
  for (const r of byPage?.rows ?? []) {
    const id = r.dimensionValues[0].value, a = land.get(id) ?? [];
    a.push({ page: r.dimensionValues[1].value, ...m(r) }); land.set(id, a);
  }
}
const gt = $('Fetch GTM Live Version').first().json;
const published = cfg.enable_gtm && num(gt.fingerprint) ? DateTime.fromMillis(num(gt.fingerprint), { zone: 'Asia/Bangkok' }).toISODate() : '';
const gtmChanged = published !== '' && published >= cyc.from;
const changes = $('Fetch Recent Changes').first().json.results ?? [];
const prev = new Map();
for (const { json: r } of $('Flatten Daily Rows').all()) if (r.date >= cyc.prev_from && r.date <= cyc.prev_to) {
  const p = prev.get(String(r.campaign_id)) ?? { clicks: 0, cost: 0, conversions: 0, conversions_value: 0 };
  p.clicks += r.clicks; p.cost += r.cost_micros / 1e6; p.conversions += r.conversions; p.conversions_value += r.conversions_value; prev.set(String(r.campaign_id), p);
}
// Month pacing: being under budget is only a reason to grow when ROAS reaches the target.
const today = $now.setZone('Asia/Bangkok'), monthly = num(cfg.monthly_budget);
const spent = ($('Fetch Month Spend').first().json.results ?? []).filter((r) => r.segments.date < today.toISODate()).reduce((s, r) => s + num(r.metrics.costMicros) / 1e6, 0);
const budgets = new Map($input.all().map((i) => [i.json.budget_resource, num(i.json.budget_amount)]));
const daily = [...budgets.values()].reduce((a, b) => a + b, 0);
const projected = spent + daily * (today.daysInMonth - today.day + 1);
const check = (k) => {
  const id = String(k.campaign_id), g = ga.get(id) ?? { sessions: 0, engagement_pct: 0, key_events: 0 };
  const flags = []; let stop_kind = '', stop_reason = '';
  const hits = changes.filter((x) => String(x.changeEvent?.campaign ?? '').endsWith('/' + id) || x.changeEvent?.changeResourceName === k.budget_resource);
  const last = hits.map((x) => String(x.changeEvent.changeDateTime).slice(0, 10)).sort().pop() ?? '';
  const mx = Math.max(num(k.conversions), g.key_events);
  const diff = mx ? r1(Math.abs(num(k.conversions) - g.key_events) / mx * 100) : 0;
  const ratio = k.clicks ? r1(g.sessions / k.clicks * 100) : 100;
  if (cfg.enable_ga4 && diff > num(cfg.conversion_diff_max_pct)) { stop_kind = 'tag'; stop_reason = 'Conversion ใน Ads ' + k.conversions + ' แต่ GA4 ' + g.key_events + ' (ต่าง ' + diff + '%) สงสัย Tag ผิดปกติ ให้ตรวจ Tag ก่อน' + (gtmChanged ? ' · Tag Manager มีการแก้เมื่อ ' + published : ''); }
  else if (last && last >= cyc.from) { stop_kind = 'cooldown'; stop_reason = 'แคมเปญเพิ่งถูกปรับเมื่อ ' + last + ' ข้อมูลยังปนก่อนปรับ ข้ามไปรอบหน้า'; }
  if (cfg.enable_ga4 && ratio < num(cfg.session_ratio_min_pct)) flags.push('session ใน GA4 เพียง ' + ratio + '% ของคลิก อาจหน้าเว็บช้าหรือไม่มี Tag');
  if (gtmChanged) flags.push('Tag Manager มีการแก้เมื่อ ' + published + ' เทียบตัวเลขก่อน/หลังตรงๆ ไม่ได้');
  let budget_pacing = 'normal';
  if (monthly > 0 && projected < monthly * 0.9) budget_pacing = num(k.roas) >= num(cfg.target_roas) ? 'under_can_grow' : 'under_do_not_grow';
  else if (monthly > 0 && projected > monthly * 1.03) budget_pacing = 'over_do_not_grow';
  return { pass: stop_kind === '', stop_kind, stop_reason, flags, ga4: cfg.enable_ga4 ? { ...g, conversion_diff_pct: diff, session_ratio_pct: ratio, landing_pages: (land.get(id) ?? []).sort((a, b) => b.sessions - a.sessions).slice(0, 5) } : null, gtm_published: published, budget_pacing };
};
$getWorkflowStaticData('global').last_cycle = cyc.today; // every source was read: next cycle starts 7 days from here
return $input.all().map((it, i) => {`);
rep(ak, 'budget_eligible,\n      keyword:', 'budget_eligible,\n      previous_7_days: prev.get(String(k.campaign_id)) ?? null,\n      cross_check: check(k),\n      keyword:');
rep(ak, 'negative_candidates: c.negative_candidates ?? [],', 'negative_candidates: c.negative_candidates ?? [],\n        bid_candidates: c.bid_candidates ?? [],\n        groups: c.groups ?? [],\n        median_cpc: c.median_cpc ?? null,');
rep(N('Enough Data?'), '={{ $json.budget_eligible || ($json.keyword.pause_candidates.length + $json.keyword.negative_candidates.length) > 0 }}', '={{ $json.cross_check.pass && ($json.budget_eligible || ($json.keyword.pause_candidates.length + $json.keyword.negative_candidates.length + $json.keyword.bid_candidates.length) > 0) }}');

// ---------- AI ----------
for (const n of ['Analysis Agent', 'Optimization Agent', 'Split And Validate Proposals']) rep(N(n), '30 วัน', '7 วัน', true);
rep(N('Analysis Agent'), '- ตอบเป็น JSON', '- เทียบกับ previous_7_days และอ้าง cross_check.flags ถ้ามีธงเตือน\n- keyword.groups แบ่งคำแพง/ถูก × คุ้ม/ไม่คุ้ม อย่าตัดคำแพงที่คุ้ม · organic_position คืออันดับจาก Search Console\n- ตอบเป็น JSON');
rep(N('Optimization Agent'), 'ได้ 3 ชนิด:', 'ได้ 4 ชนิด: ปรับ bid คีย์เวิร์ด (set_keyword_bid) ·');
rep(N('Optimization Agent'), '- ห้ามแตะรายการใน protected', '- bid: เลือกได้เฉพาะจาก bid_candidates ใช้ criterion_id ของรายการนั้น proposed_amount = suggested_bid (ระบบใช้ค่านี้เสมอ) search_terms = []\n- เพิ่มงบไม่ได้ถ้า cross_check.budget_pacing เป็น under_do_not_grow หรือ over_do_not_grow\n- ห้ามแตะรายการใน protected');
rep(N('Manager Agent'), '4. เรียก get_past', '   ข้อเสนอ bid: ตรวจว่า group, ROAS และ organic_position รองรับทิศทาง · ดู kpi.cross_check.flags แล้วลดคะแนน data_quality ถ้ามีธงเตือน\n4. เรียก get_past');
const ps = N('Proposal JSON Schema').parameters, sch = JSON.parse(ps.inputSchema);
sch.properties.proposals.items.properties.action.enum.push('set_keyword_bid'); sch.properties.proposals.maxItems = 8; ps.inputSchema = JSON.stringify(sch, null, 2);
const sv = N('Split And Validate Proposals');
rep(sv, 'if (!budget_eligible) item.invalid_reason', "if (item.proposed_amount > before && String(kpi.cross_check?.budget_pacing ?? '').endsWith('do_not_grow')) item.invalid_reason = 'ห้ามเพิ่มงบ: ' + kpi.cross_check.budget_pacing;\n      else if (!budget_eligible) item.invalid_reason");
rep(sv, "|| p.action === 'add_negative_keywords') {\n      if ($runIndex", "|| p.action === 'add_negative_keywords' || p.action === 'set_keyword_bid') {\n      if ($runIndex");
rep(sv, "} else if (p.action === 'add_negative_keywords') {", `} else if (p.action === 'set_keyword_bid') {
      const cand = (c.bid_candidates || []).find((x) => String(x.criterion_id) === String(p.criterion_id));
      const key = cand ? 'kw-' + cand.ad_group_id + '~' + cand.criterion_id : '';
      if (!cand) item.invalid_reason = 'criterion_id ไม่อยู่ในรายการ bid: ' + p.criterion_id;
      else if (usedKeys.has(key)) item.invalid_reason = 'ซ้ำกับข้อเสนอก่อนหน้า';
      else {
        usedKeys.add(key);
        Object.assign(item, {
          valid: true, ad_group_id: cand.ad_group_id, ad_group_name: cand.ad_group_name, criterion_id: cand.criterion_id, keyword_text: cand.text, match_type: cand.match_type,
          is_brand: isBrand(cand.text), before_amount: cand.current_bid, proposed_amount: cand.suggested_bid, change_pct: cand.change_pct,
          metrics: { clicks: cand.clicks, cost: cand.cost, conversions: cand.conversions, impressions: cand.impressions, roas: cand.roas, cpc: cand.cpc, organic_position: cand.organic_position, group: cand.group },
          before_value: '฿' + cand.current_bid, after_value: '฿' + cand.suggested_bid, target_label: 'คีย์เวิร์ด "' + cand.text + '" [' + cand.match_type + '] · ' + cand.ad_group_name, entity_key: key,
          evidence: [{ label: 'กลุ่ม', value: cand.group }, { label: 'CPC 7 วัน', value: '฿' + cand.cpc }, { label: 'ROAS 7 วัน', value: cand.roas + ' เท่า' }, { label: 'อันดับ organic', value: String(cand.organic_position ?? 'ไม่พบ') }, ...ai],
        });
      }
    } else if (p.action === 'add_negative_keywords') {`);
const C = "$('Confidence ≥ 80%?').item.json";
rep(N('Pass Business Rules?'), ": $json.change_type === 'pause_keyword' ?", `: $json.change_type === 'set_keyword_bid' ? ($json.proposed_amount > 0 && Math.abs($json.change_pct) <= ${CFG}.max_budget_change_pct && !$json.is_brand) : $json.change_type === 'pause_keyword' ?`);
rep(N('Chat Summary'), ": $json.change_type === 'pause_keyword' ?", `: $json.change_type === 'set_keyword_bid' ? 'bid ' + $json.target_label + ' ' + $json.before_value + ' → ' + $json.after_value + ' (' + $json.change_pct + '%)' : $json.change_type === 'pause_keyword' ?`);
rep(N('Create Approval Card'), `: ${C}.change_type === 'pause_keyword' ?`, `: ${C}.change_type === 'set_keyword_bid' ? { ad_group_id: ${C}.ad_group_id, target_id: ${C}.criterion_id, target_name: ${C}.keyword_text, before: { cpc_bid: ${C}.before_amount }, proposed: { cpc_bid: ${C}.proposed_amount } } : ${C}.change_type === 'pause_keyword' ?`);
rep(N('Prepare Auto Change'), "$json.change_type === 'set_campaign_budget' ?", "['set_campaign_budget','set_keyword_bid'].includes($json.change_type) ?", true);
const pa = N('Prepare Approved Change');
rep(pa, '$json.proposal.before?.amount ?? 0', '$json.proposal.before?.amount ?? $json.proposal.before?.cpc_bid ?? 0');
rep(pa, '$json.proposal.proposed?.amount ?? 0', '$json.proposal.approved?.cpc_bid ?? $json.proposal.proposed?.amount ?? $json.proposal.proposed?.cpc_bid ?? 0');
rep(pa, "($json.proposal.before?.status ?? '-')", "($json.proposal.type === 'set_keyword_bid' ? '฿' + $json.proposal.before?.cpc_bid : ($json.proposal.before?.status ?? '-'))");
rep(pa, "={{ $json.proposal.type === 'pause_keyword' ? 'PAUSED'", "={{ $json.proposal.type === 'set_keyword_bid' ? '฿' + ($json.proposal.approved?.cpc_bid ?? $json.proposal.proposed?.cpc_bid) : $json.proposal.type === 'pause_keyword' ? 'PAUSED'");

// ---------- executor (still one write node: Apply Change) ----------
rep(N('Build Read Request'), "} else if (type === 'add_negative_keywords')", `} else if (type === 'set_keyword_bid') {
  if (!isId(j.ad_group_id) || !isId(j.criterion_id)) throw new Error('ad_group_id / criterion_id ไม่ถูกต้อง');
  read_query = 'SELECT campaign.bidding_strategy_type, ad_group_criterion.criterion_id, ad_group_criterion.status, ad_group_criterion.effective_cpc_bid_micros FROM ad_group_criterion WHERE ad_group.id = ' + j.ad_group_id + ' AND ad_group_criterion.criterion_id = ' + j.criterion_id;
} else if (type === 'pause_campaign') {
  if (j.source !== 'auto' || j.decided_by !== 'Budget Guard') throw new Error('pause_campaign ใช้ได้เฉพาะ Budget Guard');
  read_query = 'SELECT campaign.id, campaign.status FROM campaign WHERE campaign.id = ' + j.campaign_id;
} else if (type === 'add_negative_keywords')`);
const cc = N('Check Current Value');
rep(cc, "} else if (type === 'add_negative_keywords')", `} else if (type === 'set_keyword_bid') {
  const row = rows[0];
  current_amount = Number(row?.adGroupCriterion?.effectiveCpcBidMicros ?? 0) / 1e6;
  current_value = '฿' + current_amount;
  const bf = Number(req.before_amount), nw = Number(req.new_amount), lim = Number(cfg.max_budget_change_pct);
  if (!row) stale_error = 'ไม่พบคีย์เวิร์ดนี้แล้ว';
  else if (row.campaign?.biddingStrategyType !== 'MANUAL_CPC') stale_error = 'แคมเปญไม่ได้ใช้ Manual CPC แล้ว';
  else if (Math.abs(current_amount - bf) >= 0.01) stale_error = 'bid ใน Google ตอนนี้ ฿' + current_amount + ' ไม่ใช่ ฿' + bf + ' แบบตอนเสนอ';
  else if (!(nw > 0) || (Math.abs(nw - bf) / bf) * 100 > lim + 0.5) stale_error = 'bid ใหม่เกินเพดาน ' + lim + '% ต่อครั้ง';
  matches = stale_error === '';
  resource_name = 'customers/' + cid + '/adGroupCriteria/' + req.ad_group_id + '~' + req.criterion_id;
  if (matches) mutate = { collection: 'adGroupCriteria', body: { operations: [{ update: { resourceName: resource_name, cpcBidMicros: String(Math.round(nw * 100) * 10000) }, updateMask: 'cpc_bid_micros' }], validateOnly: false } };
  read_back_query = 'SELECT ad_group_criterion.criterion_id, ad_group_criterion.cpc_bid_micros FROM ad_group_criterion WHERE ad_group.id = ' + req.ad_group_id + ' AND ad_group_criterion.criterion_id = ' + req.criterion_id;
} else if (type === 'pause_campaign') {
  current_value = rows[0]?.campaign?.status ?? '';
  if (current_value !== 'ENABLED') stale_error = 'แคมเปญไม่ได้เปิดอยู่แล้ว (' + (current_value || 'ไม่พบ') + ')';
  else if (cfg.guard_auto_apply !== true) stale_error = 'guard_auto_apply ปิดอยู่';
  matches = stale_error === '';
  resource_name = 'customers/' + cid + '/campaigns/' + req.campaign_id;
  if (matches) mutate = { collection: 'campaigns', body: { operations: [{ update: { resourceName: resource_name, status: 'PAUSED' }, updateMask: 'status' }], validateOnly: false } };
  read_back_query = 'SELECT campaign.id, campaign.status FROM campaign WHERE campaign.id = ' + req.campaign_id;
} else if (type === 'add_negative_keywords')`);
rep(cc, "['campaignBudgets', 'adGroupCriteria', 'campaignCriteria']", "['campaignBudgets', 'adGroupCriteria', 'campaignCriteria', 'campaigns']");
rep(N('Result: Applied'), "} else if (type === 'add_negative_keywords')", `} else if (type === 'set_keyword_bid') {
  after_amount = Number(rows[0]?.adGroupCriterion?.cpcBidMicros ?? 0) / 1e6;
  after_value = '฿' + after_amount;
  ok = Math.abs(after_amount - Number(c.new_amount)) < 0.01;
  if (!ok) error = 'อ่าน bid กลับมาไม่ตรงกับค่าที่ตั้ง';
} else if (type === 'pause_campaign') {
  after_value = rows[0]?.campaign?.status ?? '';
  ok = after_value === 'PAUSED';
  if (!ok) error = 'อ่านสถานะแคมเปญกลับมาไม่ใช่ PAUSED';
} else if (type === 'add_negative_keywords')`);
const pc = N('Post Auto Change In Chat');
rep(pc, "(Manager มั่นใจ ' + $json.confidence + '%)", "(' + ($json.decided_by === 'Budget Guard' ? 'Budget Guard คุมงบเดือน' : 'Manager มั่นใจ ' + $json.confidence + '%') + ')", true);
rep(pc, ": $json.change_type === 'pause_keyword' ?", `: $json.change_type === 'set_keyword_bid' ? '✅ ปรับ bid อัตโนมัติแล้ว (Manager มั่นใจ ' + $json.confidence + '%)\\n' + $json.target_label + '\\n' + $json.before_value + ' → ' + $json.after_value + '\\nถ้าต้องการย้อนกลับ กดอนุมัติการ์ด "ย้อนกลับ" ที่ส่งตามมา' : $json.change_type === 'pause_campaign' ? '⛔ ใช้ครบงบเดือนแล้ว Budget Guard หยุดแคมเปญ ' + $json.campaign_name + '\\nเปิดกลับเองใน Google Ads เมื่อเพิ่มงบหรือขึ้นเดือนใหม่' : $json.change_type === 'pause_keyword' ?`);
const RO = "$('Route Outcome').item.json", ou = N('Offer Undo Card');
rep(ou, `(Manager มั่นใจ ' + ${RO}.confidence + '%)`, `(' + (${RO}.decided_by === 'Budget Guard' ? 'Budget Guard' : 'Manager มั่นใจ ' + ${RO}.confidence + '%') + ')`, true);
rep(ou, "value: 'Manager Agent (GPT-6 Astra)'", `value: ${RO}.decided_by`, true);
rep(ou, `: { customer_id: ${RO}.customer_id, type: 'enable_keyword'`, `: ${RO}.change_type === 'set_keyword_bid' ? { customer_id: ${RO}.customer_id, type: 'set_keyword_bid', campaign_id: ${RO}.campaign_id, campaign_name: ${RO}.campaign_name, ad_group_id: ${RO}.ad_group_id, target_id: ${RO}.criterion_id, target_name: ${RO}.keyword_text, before: { cpc_bid: ${RO}.after_amount }, proposed: { cpc_bid: ${RO}.before_amount }, reason: 'ย้อนกลับ bid จาก ฿' + ${RO}.after_amount + ' เป็น ฿' + ${RO}.before_amount, evidence: [{ label: 'ปรับโดย', value: ${RO}.decided_by }], risk: 'low', expected_impact: 'กลับไป bid เดิม', source: 'ai' } : { customer_id: ${RO}.customer_id, type: 'enable_keyword'`);
rep(N('Can Undo?'), "!== 'add_negative_keywords'", `!== 'add_negative_keywords' && ${RO}.change_type !== 'pause_campaign'`);
rep(N('Post Auto Failure In Chat'), 'ปรับคีย์เวิร์ดอัตโนมัติไม่สำเร็จ', 'ปรับอัตโนมัติไม่สำเร็จ');
rep(N('Post Auto Stale In Chat'), 'ไม่ได้ปรับคีย์เวิร์ดอัตโนมัติ', 'ไม่ได้ปรับอัตโนมัติ');

// ---------- Budget Guard (no AI) ----------
const gy = 13760;
add('Guard Enabled?', 'if', 2.2, [5300, gy], { conditions: cond(`={{ ${CFG}.enable_budget_guard && Number(${CFG}.monthly_budget) > 0 }}`), options: {} });
ads('Guard Fetch Spend', [5540, gy], SPEND);
ads('Guard Fetch Budgets', [5780, gy], `"SELECT campaign.id, campaign.name, campaign.campaign_budget, campaign_budget.amount_micros FROM campaign WHERE campaign.status = 'ENABLED'"`);
ads('Guard Fetch Today Terms', [6020, gy], `"SELECT search_term_view.search_term, metrics.cost_micros FROM search_term_view WHERE segments.date DURING TODAY AND metrics.cost_micros > 0 ORDER BY metrics.cost_micros DESC LIMIT 5"`);
code('Guard Decide', [6260, gy], `// Fixed rules only. Guard may lower budgets, never raise them.
const cfg = $('Workflow Config').first().json;
const num = (v) => Number(v ?? 0) || 0, fmt = (n) => '฿' + Math.round(n).toLocaleString('en-US');
const now = $now.setZone('Asia/Bangkok'), day = now.toISODate(), M = num(cfg.monthly_budget);
let before = 0, today = 0;
for (const r of $('Guard Fetch Spend').first().json.results ?? []) { const v = num(r.metrics.costMicros) / 1e6; if (r.segments.date === day) today += v; else before += v; }
const budgets = new Map();
const camps = $('Guard Fetch Budgets').first().json.results ?? [];
for (const r of camps) {
  const b = r.campaign.campaignBudget;
  if (!budgets.has(b)) budgets.set(b, { campaign_id: String(r.campaign.id), campaign_name: r.campaign.name, amount: num(r.campaignBudget?.amountMicros) / 1e6, shared: 0 });
  budgets.get(b).shared++;
}
const daily = [...budgets.values()].reduce((s, b) => s + b.amount, 0);
const left = Math.max(0, M - before), days = Math.max(1, now.daysInMonth - now.day + 1), rec = left / days;
const projected = before + daily * days, auto = cfg.guard_auto_apply === true, out = [];
const push = (o) => out.push({ json: { dedupe: 'guard-' + o.key + '-' + day, ...o }, pairedItem: { item: 0 } });
const base = { source: 'auto', proposal_id: '', customer_id: String(cfg.customer_id).replace(/-/g, ''), decided_by: 'Budget Guard', confidence: 100, ad_group_id: '', criterion_id: '', keyword_text: '', negatives: [] };
if (before + today >= M) {
  push({ key: 'full', route: 'alert', text: '⛔ ใช้ครบงบเดือนแล้ว ' + fmt(before + today) + ' จาก ' + fmt(M) + (auto ? '\\nBudget Guard กำลังหยุดแคมเปญที่เปิดอยู่' : '\\nระบบยังไม่ได้หยุดแคมเปญ กรุณาหยุดเองใน Google Ads') });
  if (auto) for (const r of camps) push({ key: 'pause-' + r.campaign.id, route: 'auto', ...base, change_type: 'pause_campaign', campaign_id: String(r.campaign.id), campaign_name: r.campaign.name, before_amount: 0, new_amount: 0, before_value: 'ENABLED', after_value: 'PAUSED', target_label: 'แคมเปญ ' + r.campaign.name, reason: 'ใช้ครบงบเดือน' });
} else if (daily > 0 && projected > M * 1.03) {
  const cap = num(cfg.max_budget_change_pct) / 100;
  for (const [res, b] of budgets) {
    const target = Math.max(1, Math.ceil(Math.max(b.amount * rec / daily, b.amount * (1 - cap))));
    if (target >= b.amount) continue;
    const reason = 'คาดว่าทั้งเดือนใช้ ' + fmt(projected) + ' เกินงบ ' + fmt(M) + ' จึงลดงบรายวัน' + (b.shared > 1 ? ' (งบร่วม ' + b.shared + ' แคมเปญ)' : '');
    push({ key: 'cut-' + res, route: auto ? 'auto' : 'card', ...base, change_type: 'set_campaign_budget', campaign_id: b.campaign_id, campaign_name: b.campaign_name, before_amount: b.amount, new_amount: target, before_value: '', after_value: '', target_label: '', reason,
      evidence: [{ label: 'ใช้ถึงเมื่อวาน', value: fmt(before) }, { label: 'คาดใช้ทั้งเดือน', value: fmt(projected) }, { label: 'งบรายวันรวมที่ควรตั้ง', value: fmt(rec) }] });
  }
}
const expected = daily * (now.hour + now.minute / 60) / 24;
if (before + today < M && now.hour >= 10 && expected > 0 && today / expected > 1 + num(cfg.guard_fast_pct) / 100) {
  const terms = ($('Guard Fetch Today Terms').first().json.results ?? []).map((r) => r.searchTermView.searchTerm + ' ' + fmt(num(r.metrics.costMicros) / 1e6));
  push({ key: 'fast', route: 'alert', text: '⚠️ วันนี้ใช้เงินเร็วกว่าแผน ' + Math.round((today / expected - 1) * 100) + '%\\nใช้แล้ว ' + fmt(today) + ' / แผนถึงตอนนี้ ' + fmt(expected) + (terms.length ? '\\nคำค้นที่ใช้เงินมากสุด: ' + terms.join(', ') : '') });
}
return out;`, 'คำนวณเพดานงบเดือนและแตกเป็นหลาย item ตามงบ (กันงบร่วมนับซ้ำ)');
add('Guard Once Per Day', 'removeDuplicates', 2, [6500, gy], { operation: 'removeItemsSeenInPreviousExecutions', dedupeValue: '={{ $json.dedupe }}', options: { historySize: 5000 } });
add('Route Guard Action', 'switch', 3.2, [6740, gy - 20], { rules: { values: ['auto', 'card', 'alert'].map((k) => ({ conditions: cond('={{ $json.route }}', k, eq), renameOutput: true, outputKey: k })) }, options: {} });
add('Guard Create Card', 'httpRequest', 4.4, [7040, gy], { ...clone(N('Create Approval Card').parameters), jsonBody: "={{ JSON.stringify({ customer_id: $json.customer_id, type: 'set_campaign_budget', campaign_id: $json.campaign_id, campaign_name: $json.campaign_name, before: { amount: $json.before_amount }, proposed: { amount: $json.new_amount }, reason: 'Budget Guard: ' + $json.reason, evidence: $json.evidence, risk: 'medium', expected_impact: 'ลดโอกาสใช้เงินเกินงบเดือน', source: 'ai' }) }}" }, { ...retry, onError: 'continueRegularOutput' });
post('Guard Post Alert', [7040, gy + 200], '$json.text');
chain('Guard Enabled?', 'Guard Fetch Spend', 'Guard Fetch Budgets', 'Guard Fetch Today Terms', 'Guard Decide', 'Guard Once Per Day', 'Route Guard Action');
link('Route Guard Action', 'Kill Switch Off?', 0); link('Route Guard Action', 'Guard Create Card', 1); link('Route Guard Action', 'Guard Post Alert', 2);
note('Sticky Guard v4', [5260, gy - 260], 2080, 660, 5, '## 🟦 Budget Guard: เฝ้างบทุกชั่วโมง ไม่ใช้ AI\nใส่ `monthly_budget` ก่อน (0 = ปิด) · ลดงบได้อย่างเดียว ไม่เกิน `max_budget_change_pct` ต่อวัน\n`guard_auto_apply = false` → ส่งการ์ดให้คนอนุมัติ · `true` → ลดงบ/หยุดแคมเปญเอง ผ่าน Kill Switch (ต้องให้ Project Head อนุมัติก่อน)');

// ---------- names + notes ----------
N('Sticky Note 34a3144a').parameters.content = '## 🟦 ด่าน 1ข: ตรวจข้ามแหล่งต่อแคมเปญ\nAds 7 วัน (D-9 ถึง D-3) เทียบ 7 วันก่อนหน้า → ส่งเข้า Dashboard → KPI → เทียบ GA4 / Tag / ประวัติการแก้\nConversion ต่าง > 30% หรือเพิ่งปรับ = หยุดแคมเปญนี้ก่อนเสียค่า AI';
N('Sticky Note 34a3144a').parameters.width += 60;
rep(N('Sticky Keyword Lane'), 'ดึง keyword/search term 30 วัน → คัดกรองตามกฎ', 'ดึง keyword/search term 7 วัน → แบ่งแพง/ถูก × คุ้ม/ไม่คุ้ม + อันดับ organic');
const sc = N('Sticky Note 5616f96d');
sc.parameters.content += '\n7. v4: ใส่ `monthly_budget`, `ga4_property_id`, `search_console_site`, `gtm_account_id`, `gtm_container_id` และ credential **Google Service Account** (เปิด Set up for use in HTTP Request node · scope analytics.readonly, webmasters.readonly, tagmanager.readonly)\n8. ห้ามเปิด v3 กับ v4 พร้อมกัน';
sc.parameters.height += 100; sc.position = [sc.position[0] - 200, sc.position[1] - 340];
// ---------- API fixes: validateOnly, paging, shared budgets, change_status ----------
{
  // 1) searchStream returns every row (array of chunks), no nextPageToken needed
  for (const n of ['Fetch Campaign Metrics 30 Days', 'Fetch Keywords 30 Days', 'Fetch Month Spend', 'Guard Fetch Spend', 'Guard Fetch Budgets']) {
    rep(N(n), 'googleAds:search', 'googleAds:searchStream');
    Object.assign(N(n), { alwaysOutputData: true, executeOnce: true });
  }
  N('Fetch Search Terms 30 Days').executeOnce = true;
  rep(N('Attach Keyword Candidates'), "($('Fetch Month Spend').first().json.results ?? [])", "$('Fetch Month Spend').all().flatMap((i) => i.json.results ?? [])");
  rep(N('Guard Decide'), "$('Guard Fetch Spend').first().json.results ?? []", "$('Guard Fetch Spend').all().flatMap((i) => i.json.results ?? [])");
  rep(N('Guard Decide'), "$('Guard Fetch Budgets').first().json.results ?? []", "$('Guard Fetch Budgets').all().flatMap((i) => i.json.results ?? [])");

  // 2) a budget used by 2+ campaigns is never changed by this workflow
  for (const n of ['Fetch Campaign Metrics 30 Days', 'Guard Fetch Budgets', 'Build Read Request']) rep(N(n), 'campaign_budget.amount_micros', 'campaign_budget.amount_micros, campaign_budget.reference_count');
  rep(N('Split And Validate Proposals'), "else if (!budget_eligible)", "else if (sharedBudgets.has(kpi.budget_resource)) item.invalid_reason = 'งบนี้ใช้ร่วมหลายแคมเปญ ให้คนปรับเองใน Google Ads';\n      else if (!budget_eligible)");
  rep(N('Split And Validate Proposals'), 'const out = [];', "const sharedBudgets = new Set($('Fetch Campaign Metrics').all().flatMap((i) => i.json.results ?? []).filter((r) => num(r.campaignBudget?.referenceCount) > 1).map((r) => r.campaign.campaignBudget));\nconst out = [];");
  rep(N('Check Current Value'), "  resource_name = rows[0]?.campaign?.campaignBudget ?? '';", "  if (Number(rows[0]?.campaignBudget?.referenceCount ?? 0) > 1) { matches = false; stale_error = 'งบนี้ใช้ร่วมหลายแคมเปญ ระบบไม่แก้ให้'; }\n  resource_name = rows[0]?.campaign?.campaignBudget ?? '';");
  rep(N('Guard Decide'), 'shared: 0 });', 'shared: 0, refs: num(r.campaignBudget?.referenceCount) });');
  rep(N('Guard Decide'), '    push({ key: \'cut-\' + res,', "    if (Math.max(b.shared, b.refs) > 1) { push({ key: 'shared-' + res, route: 'alert', text: '⚠️ ' + reason + '\\nควรลด ' + fmt(b.amount) + ' → ' + fmt(target) + ' แต่ระบบไม่แก้งบร่วม กรุณาปรับเองใน Google Ads' }); continue; }\n    push({ key: 'cut-' + res, validate_body: { operations: [{ update: { resourceName: res, amountMicros: String(target * 1e6) }, updateMask: 'amount_micros' }] },");

  // 3) change_status sees Google Ads Editor and keyword edits that change_event misses
  for (const n of ['Fetch Month Spend', 'Check Sources', 'Sources Ready?', 'Post Cycle Postponed']) N(n).position[0] += 224;
  N('Sticky Sources v4').parameters.width += 224;
  ads('Fetch Changed Items', [6864, 12096], `"SELECT change_status.last_change_date_time, change_status.resource_type, change_status.campaign, change_status.campaign_budget FROM change_status WHERE change_status.last_change_date_time >= '" + $('Cycle Due?').first().json.from + "' AND change_status.last_change_date_time <= '" + $now.setZone('Asia/Bangkok').plus({ days: 1 }).toISODate() + "' AND change_status.resource_type IN ('CAMPAIGN','CAMPAIGN_BUDGET','AD_GROUP_CRITERION','CAMPAIGN_CRITERION') ORDER BY change_status.last_change_date_time DESC LIMIT 10000"`);
  rep(N('Fetch Changed Items'), 'googleAds:searchStream', 'googleAds:search');
  w.connections['Fetch Recent Changes'].main = [[]];
  chain('Fetch Recent Changes', 'Fetch Changed Items', 'Fetch Month Spend');
  rep(N('Attach Keyword Candidates'), "const changes = $('Fetch Recent Changes').first().json.results ?? [];", "const changes = [...($('Fetch Recent Changes').first().json.results ?? []), ...($('Fetch Changed Items').first().json.results ?? []).map((r) => ({ changeEvent: { changeDateTime: r.changeStatus.lastChangeDateTime, campaign: r.changeStatus.campaign, changeResourceName: r.changeStatus.campaignBudget } }))];");

  // 4) Google checks every card before a human sees it. validateOnly is hard-coded: these nodes cannot change anything.
  const C = "$('Confidence ≥ 80%?').item.json";
  for (const n of w.nodes) if (n.position[0] >= 12500) n.position[0] += 720;
  const zone = N('Sticky Note 02e0e948'); zone.parameters.width += 720;
  const vHttp = (name, pos, coll, body) => add(name, 'httpRequest', 4.4, pos, { ...clone(N('Apply Change').parameters),
    url: "=https://googleads.googleapis.com/{{ $('Workflow Config').first().json.ads_api_version }}/customers/{{ String($('Workflow Config').first().json.customer_id).replace(/-/g, '') }}/" + coll + ':mutate',
    jsonBody: '={{ JSON.stringify({ operations: ' + body + '.operations, validateOnly: true }) }}' }, { ...retry, onError: 'continueErrorOutput', notes: 'Why HTTP: ให้ Google ตรวจเท่านั้น validateOnly: true ตายตัว ไม่แก้ค่าจริง' });
  add('Build Validate Request', 'code', 2, [12620, 12112], { mode: 'runOnceForEachItem', jsCode: `// Same operation the executor would send, built only for Google's dry run.
const p = $json, cid = String($('Workflow Config').first().json.customer_id).replace(/-/g, '');
const kw = 'customers/' + cid + '/adGroupCriteria/' + p.ad_group_id + '~' + p.criterion_id;
let collection, operations;
if (p.change_type === 'set_campaign_budget') { collection = 'campaignBudgets'; operations = [{ update: { resourceName: p.budget_resource, amountMicros: String(Math.round(p.proposed_amount * 1e6)) }, updateMask: 'amount_micros' }]; }
else if (p.change_type === 'set_keyword_bid') { collection = 'adGroupCriteria'; operations = [{ update: { resourceName: kw, cpcBidMicros: String(Math.round(p.proposed_amount * 100) * 10000) }, updateMask: 'cpc_bid_micros' }]; }
else if (p.change_type === 'pause_keyword') { collection = 'adGroupCriteria'; operations = [{ update: { resourceName: kw, status: 'PAUSED' }, updateMask: 'status' }]; }
else if (p.change_type === 'add_negative_keywords') { collection = 'campaignCriteria'; operations = p.negatives.map((x) => ({ create: { campaign: 'customers/' + cid + '/campaigns/' + p.campaign_id, negative: true, keyword: { text: x.text, matchType: x.match_type } } })); }
else throw new Error('ไม่รองรับชนิดคำขอ: ' + p.change_type);
return { json: { collection, operations } };` }, { notes: 'Why Code: สร้างคำสั่งต่างกันตามชนิดข้อเสนอ' });
  vHttp('Validate With Google', [12860, 12112], '{{ $json.collection }}', '$json');
  const lg = clone(N('Log Invalid Proposal')); Object.assign(lg, { id: crypto.randomUUID(), name: 'Log Google Rejected', position: [13100, 12320] });
  lg.parameters.columns.value = { ...lg.parameters.columns.value, event: 'google_rejected', campaign_id: `={{ ${C}.campaign_id }}`, campaign_name: `={{ ${C}.campaign_name }}`, decided_by: 'Google validateOnly', note: "={{ String($json.error?.message ?? $json.error ?? '').slice(0, 500) }}" };
  w.nodes.push(lg);
  w.connections['Confidence ≥ 80%?'].main[1] = [];
  link('Confidence ≥ 80%?', 'Build Validate Request', 1);
  chain('Build Validate Request', 'Validate With Google', 'Chat Summary');
  link('Validate With Google', 'Log Google Rejected', 1);
  rep(N('Chat Summary'), '$json.', C + '.', true);
  vHttp('Guard Validate With Google', [7040, gy], 'campaignBudgets', '$json.validate_body');
  N('Guard Create Card').position = [7300, gy];
  rep(N('Guard Create Card'), '$json.', "$('Route Guard Action').item.json.", true);
  w.connections['Route Guard Action'].main[1] = [];
  link('Route Guard Action', 'Guard Validate With Google', 1);
  link('Guard Validate With Google', 'Guard Create Card', 0); link('Guard Validate With Google', 'Guard Post Alert', 1);
  rep(N('Guard Post Alert'), '$json.text', "$json.text ?? ('⚠️ Budget Guard ไม่ได้ส่งการ์ดลดงบ: Google ไม่รับคำสั่ง ' + String($json.error?.message ?? $json.error ?? '').slice(0, 200))");
  N('Guard Post Alert').position = [7300, gy + 200];
  N('Sticky Guard v4').parameters.width += 260;
}
let txt = JSON.stringify(w);
for (const [a, b] of [['Fetch Campaign Metrics 30 Days', 'Fetch Campaign Metrics'], ['Fetch Keywords 30 Days', 'Fetch Keywords 7 Days'], ['Fetch Search Terms 30 Days', 'Fetch Search Terms 7 Days']]) txt = txt.split(a).join(b);
fs.writeFileSync(path.join(__dirname, '../workflows/smartboss-ads-agent-v4.json'), JSON.stringify(JSON.parse(txt), null, 2));
console.log('ok', JSON.parse(txt).nodes.length);
