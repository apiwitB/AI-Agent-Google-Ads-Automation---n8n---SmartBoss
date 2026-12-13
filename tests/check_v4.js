// Offline checks of v4: wiring, syntax, and the new Code nodes with fake data. No network.
const fs = require('fs'), path = require('path'), assert = require('assert');
const w = JSON.parse(fs.readFileSync(process.argv[2] || path.join(__dirname, '../workflows/smartboss-ads-agent-v4.json'), 'utf8'));
const names = new Set(w.nodes.map((n) => n.name));
assert.equal(names.size, w.nodes.length, 'duplicate names');
for (const [s, o] of Object.entries(w.connections)) { assert(names.has(s), s); for (const a of Object.values(o)) for (const b of a) for (const x of b || []) assert(names.has(x.node), x.node); }
const all = JSON.stringify(w.nodes.map((n) => n.parameters));
for (const m of all.matchAll(/\$\('([^']+)'\)/g)) assert(names.has(m[1]), 'missing ref ' + m[1]);
const writers = w.nodes.filter((n) => /:mutate/.test(JSON.stringify(n.parameters)) && n.type.includes('httpRequest'));
assert.deepEqual(writers.map((n) => n.name).filter((n) => !/Validate/.test(n)), ['Apply Change']);
for (const n of writers.filter((x) => x.name !== 'Apply Change')) assert(n.parameters.jsonBody.endsWith('validateOnly: true }) }}'), n.name);
let ex = 0;
const walk = (v, name) => { if (typeof v === 'string' && v.startsWith('=')) for (const m of v.matchAll(/\{\{([\s\S]*?)\}\}(?!\s*[,)}\]])/g)) { ex++; try { new Function('return (' + m[1] + ')'); } catch (e) { throw Error(name + ': ' + e.message + '\n' + m[1].slice(0, 300)); } } else if (v && typeof v === 'object') Object.values(v).forEach((x) => walk(x, name)); };
for (const n of w.nodes) { if (n.type.endsWith('.code')) new Function('return async function(){' + n.parameters.jsCode + '}'); else if (!n.type.endsWith('stickyNote')) walk(n.parameters, n.name); }

// minimal luxon stand-in (UTC based)
class DT { constructor(t) { this.t = t; } static fromISO(s) { return new DT(Date.parse(s + (s.length === 10 ? 'T00:00:00Z' : ''))); } static fromMillis(m) { return new DT(m); }
  setZone() { return this; } startOf() { return DT.fromISO(this.toISODate()); } minus({ days }) { return new DT(this.t - days * 864e5); } plus({ days }) { return new DT(this.t + days * 864e5); }
  toISODate() { return new Date(this.t).toISOString().slice(0, 10); } diff(o) { return { days: (this.t - o.t) / 864e5 }; } get day() { return new Date(this.t).getUTCDate(); } get hour() { return new Date(this.t).getUTCHours(); } get minute() { return 0; }
  get daysInMonth() { const d = new Date(this.t); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(); } }
const CFG = Object.fromEntries(w.nodes.find((n) => n.name === 'Workflow Config').parameters.assignments.assignments.map((a) => [a.name, a.value]));
const run = (name, { data = {}, input = [], now = '2026-12-20T12:00:00Z', sd = {}, cfg = {}, runIndex = 0 } = {}) => {
  data = { 'Workflow Config': [{ ...CFG, ...cfg }], ...data };
  const $ = (n) => { const a = (data[n] || []).map((json) => ({ json })); return { first: () => a[0], all: () => a, item: a[0], itemMatching: (i) => a[i], isExecuted: n in data }; };
  return new Function('$', '$input', '$json', '$now', 'DateTime', '$getWorkflowStaticData', '$runIndex', w.nodes.find((n) => n.name === name).parameters.jsCode)($, { all: () => input.map((json) => ({ json })), first: () => ({ json: input[0] }) }, input[0], new DT(Date.parse(now)), DT, () => sd, runIndex);
};
// cycle gate
const cyc = run('Cycle Due?')[0].json;
assert.deepEqual([cyc.from, cyc.to, cyc.prev_from], ['2026-12-11', '2026-12-17', '2026-12-04']);
assert.equal(run('Cycle Due?', { sd: { last_cycle: '2026-12-16' } }).length, 0);
assert.equal(run('Cycle Due?', { sd: { last_cycle: '2026-12-13' } }).length, 1);
assert.equal(run('Cycle Due?', { sd: { last_cycle: '2026-12-16' }, cfg: { trigger_source: 'analysis.force', data: { user_name: 'x' } } })[0].json.forced, true);
// sources
const S = (gsDate, ga = { reports: [] }) => run('Check Sources', { data: { 'Cycle Due?': [cyc], 'Fetch GA4': [ga], 'Fetch Search Console': [{ rows: [{ keys: [gsDate, 'a'] }] }], 'Fetch GTM Live Version': [{ containerVersionId: '1' }] } })[0].json;
assert(S('2026-12-17').ready); assert(!S('2026-12-16').ready); assert(!S('2026-12-17', { error: { message: 'x' } }).ready);
// keywords
const kw = (id, t, cl, cpc, cv, val) => ({ campaign: { id: '1', name: 'C', advertisingChannelType: 'SEARCH', biddingStrategyType: 'MANUAL_CPC' }, adGroup: { id: '9', name: 'G' }, adGroupCriterion: { criterionId: id, keyword: { text: t, matchType: 'EXACT' }, status: 'ENABLED', effectiveCpcBidMicros: '10000000' }, metrics: { clicks: cl, costMicros: String(cl * cpc * 1e6), conversions: cv, conversionsValue: val } });
const kwRows = [kw('1', 'cheapgood', 100, 5, 10, 5000), kw('2', 'expbad', 100, 30, 2, 3000), kw('3', 'organic', 100, 6, 20, 9000), kw('4', 'zero', 100, 20, 0, 0), kw('5', 'few', 5, 99, 0, 0)];
const kd = { 'Cycle Due?': [cyc], 'Fetch Keywords 7 Days': [{ results: kwRows }], 'Fetch Search Console': [{ rows: [{ keys: ['2026-12-12', 'organic'], impressions: 10, position: 1.2 }] }] };
const bk = run('Build Keyword Candidates', { data: kd, input: [{ results: [] }] });
assert.deepEqual(bk[0].json.bid_candidates.map((b) => [b.text, b.suggested_bid]), [['expbad', 8], ['organic', 8.5], ['cheapgood', 11.5]]);
assert.deepEqual(bk[0].json.pause_candidates.map((b) => b.text), ['zero']);
// cross check
const kpi = { campaign_id: '1', campaign_name: 'C', budget_resource: 'customers/1/campaignBudgets/7', budget_amount: 1500, days_with_data: 7, conversions: 34, cost: 10480, clicks: 1125, roas: 6.2 };
const A = (keyEv, sess, chg = [], cfg = {}, sd = {}, st = []) => run('Attach Keyword Candidates', { sd, cfg, input: [kpi], data: { ...kd, 'Build Keyword Candidates': bk.map((x) => x.json), 'Fetch GA4': [{ reports: [{ rows: [{ dimensionValues: [{ value: '1' }], metricValues: [{ value: sess }, { value: 0.61 }, { value: keyEv }] }] }, { rows: [] }] }], 'Fetch GTM Live Version': [{ fingerprint: String(Date.parse('2026-12-01')) }], 'Fetch Recent Changes': [{ results: chg }], 'Fetch Changed Items': [{ results: st }], 'Flatten Daily Rows': [], 'Fetch Month Spend': [{ results: [] }] } })[0].json;
const sd = {}; assert(A(31, 962, [], {}, sd).cross_check.pass); assert.equal(sd.last_cycle, '2026-12-20');
assert.equal(A(3, 962).cross_check.stop_kind, 'tag'); assert.equal(A(31, 300).cross_check.flags.length, 1);
assert.equal(A(31, 962, [{ changeEvent: { changeDateTime: '2026-12-17 10:00:00', changeResourceName: kpi.budget_resource } }]).cross_check.stop_kind, 'cooldown');
assert.equal(A(31, 962, [], { monthly_budget: 50000 }).cross_check.budget_pacing, 'under_can_grow');
// split: bid and blocked growth
const att = A(31, 962, [], { monthly_budget: 10000 });
const P = (p, refs = 1) => run('Split And Validate Proposals', { input: [{ output: { proposals: p } }], data: { 'Attach Keyword Candidates': [att], 'Analysis Agent': [{ output: {} }], 'Fetch Campaign Metrics': [{ results: [] }, { results: [{ campaign: { campaignBudget: kpi.budget_resource }, campaignBudget: { referenceCount: String(refs) } }] }] } }).map((x) => x.json);
const base = { proposed_amount: 999, criterion_id: '2', search_terms: [], reason: 'r', evidence: [], expected_impact: '', risk: 'low' };
const bid = P([{ ...base, action: 'set_keyword_bid' }])[0]; assert(bid.valid && bid.proposed_amount === 8 && bid.before_amount === 10);
assert(!P([{ ...base, action: 'set_keyword_bid', criterion_id: '77' }])[0].valid);
assert(/ห้ามเพิ่มงบ/.test(P([{ ...base, action: 'set_campaign_budget', proposed_amount: 1800 }])[0].invalid_reason));
// executor: bid + pause_campaign
const req = { change_type: 'set_keyword_bid', source: 'human', customer_id: '1', campaign_id: '1', ad_group_id: '9', criterion_id: '2', before_amount: 10, new_amount: 8 };
const X = (r, rows, cfg) => run('Check Current Value', { cfg, input: [{ results: rows }], data: { 'Build Read Request': [r] } }).json;
const live = (b) => [{ campaign: { biddingStrategyType: 'MANUAL_CPC' }, adGroupCriterion: { effectiveCpcBidMicros: String(b * 1e6) } }];
assert.equal(X(req, live(10)).mutate.body.operations[0].update.cpcBidMicros, '8000000'); assert(!X(req, live(12)).matches); assert(!X({ ...req, new_amount: 2 }, live(10)).matches);
const pz = { change_type: 'pause_campaign', source: 'auto', decided_by: 'Budget Guard', customer_id: '1', campaign_id: '1' };
assert(!X(pz, [{ campaign: { status: 'ENABLED' } }]).matches); assert(X(pz, [{ campaign: { status: 'ENABLED' } }], { guard_auto_apply: true }).matches);
assert.throws(() => run('Build Read Request', { input: [{ ...pz, source: 'human' }] }));
// API fixes
assert.equal(A(31, 962, [], {}, {}, [{ changeStatus: { lastChangeDateTime: '2026-12-17 10:00:00', campaign: 'customers/1/campaigns/1' } }]).cross_check.stop_kind, 'cooldown');
assert(P([{ ...base, action: 'set_campaign_budget', proposed_amount: 1400 }])[0].valid);
assert(/งบนี้ใช้ร่วม/.test(P([{ ...base, action: 'set_campaign_budget', proposed_amount: 1400 }], 2)[0].invalid_reason));
const bq = { change_type: 'set_campaign_budget', customer_id: '1', campaign_id: '1', before_amount: 10, new_amount: 8 };
const br = (c) => [{ campaign: { campaignBudget: 'b' }, campaignBudget: { amountMicros: '10000000', referenceCount: c } }];
assert(X(bq, br('1')).mutate); assert(!X(bq, br('2')).mutate);
for (const p of [{ change_type: 'set_campaign_budget', budget_resource: 'b', proposed_amount: 8 }, { change_type: 'set_keyword_bid', proposed_amount: 8 }, { change_type: 'pause_keyword' }, { change_type: 'add_negative_keywords', negatives: [{ text: 'x', match_type: 'EXACT' }] }]) assert.equal(run('Build Validate Request', { input: [p] }).json.operations.length, 1);
// guard, same numbers as the HTML demo
const G = (before, dl, today, cfg = {}) => run('Guard Decide', { cfg: { monthly_budget: 50000, ...cfg }, data: { 'Guard Fetch Spend': [{ results: [{ segments: { date: '2026-12-10' }, metrics: { costMicros: before * 1e6 } }, { segments: { date: '2026-12-20' }, metrics: { costMicros: today * 1e6 } }] }], 'Guard Fetch Budgets': [{ results: [{ campaign: { id: '1', name: 'C', campaignBudget: 'b' }, campaignBudget: { amountMicros: dl * 1e6 } }] }], 'Guard Fetch Today Terms': [{ results: [] }] } }).map((x) => x.json);
const f = G(38500, 2000, 1700); assert.deepEqual(f.map((x) => x.route), ['card', 'alert']); assert.equal(f[0].new_amount, 1400);
assert.equal(G(38500, 2000, 1700, { guard_auto_apply: true })[0].route, 'auto');
assert.equal(G(21000, 1500, 600).length, 0); assert.equal(G(33000, 1400, 700).length, 0);
assert.deepEqual(G(50000, 1500, 0).map((x) => x.route), ['alert']);
assert.deepEqual(G(50000, 1500, 0, { guard_auto_apply: true }).map((x) => x.change_type), [undefined, 'pause_campaign']);
assert.equal(f[0].validate_body.operations[0].update.amountMicros, '1400000000');
console.log('PASS', w.nodes.length, 'nodes,', ex, 'expressions');
