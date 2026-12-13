// Offline checks of the v5 Meta additions: wiring, write points, canvas rules, and the Meta Code nodes with fake data. No network.
// Run v4's checks on v5 too: node tests/check_v4.js workflows/smartboss-ads-agent-v5.json
const fs = require('fs'), path = require('path'), assert = require('assert');
const w = JSON.parse(fs.readFileSync(process.argv[2] || path.join(__dirname, '../workflows/smartboss-ads-agent-v5.json'), 'utf8'));
const node = (n) => { const x = w.nodes.find((y) => y.name === n); assert(x, 'missing node ' + n); return x; };

// --- wiring rules ---
const inputs = new Map(), edges = new Map();
for (const [s, o] of Object.entries(w.connections)) for (const [type, outs] of Object.entries(o)) for (const b of outs) for (const x of b || []) {
  if (type === 'main') inputs.set(x.node, (inputs.get(x.node) ?? 0) + 1);
  (edges.get(s) ?? edges.set(s, []).get(s)).push(x.node);
}
for (const [n, c] of inputs) if (n !== 'Workflow Config' && n.startsWith('Meta') ) assert(c <= 3, n + ' has ' + c + ' inputs');
for (const n of ['Route Execute By Platform', 'Route Daily By Platform', 'Meta Outcome', 'Google Outcome', 'Write Meta Audit Log', 'Report Meta Result To Smartboss']) assert((inputs.get(n) ?? 0) <= 3, n);
const reach = (from) => { const seen = new Set([from]), q = [from]; while (q.length) for (const n of edges.get(q.shift()) ?? []) if (!seen.has(n)) { seen.add(n); q.push(n); } return seen; };
// AI must never reach the red zone; Meta writes only after Claim + Kill Switch.
for (const red of ['Route Execute By Platform', 'Apply Meta Change', 'Apply Change']) assert(!reach('Meta Optimization Agent').has(red), 'Meta AI reaches ' + red);
assert(reach('Claim Proposal').has('Apply Meta Change'));
assert(reach('Kill Switch Off?').has('Apply Meta Change'));
assert.deepEqual(w.connections['Kill Switch Off?'].main[0].map((x) => x.node), ['Route Execute By Platform']);
assert.deepEqual(w.connections['Route Execute By Platform'].main[1].map((x) => x.node), ['Build Read Request']);
// Meta write points: only Apply Meta Change writes; Validate With Meta must be validate_only.
const metaPosts = w.nodes.filter((n) => n.type.includes('httpRequest') && /graph\.facebook\.com/.test(n.parameters.url ?? '') && n.parameters.method === 'POST').map((n) => n.name).sort();
assert.deepEqual(metaPosts, ['Apply Meta Change', 'Validate With Meta']);
assert(/execution_options: \['validate_only'\]/.test(node('Validate With Meta').parameters.jsonBody));
assert(!/validate_only/.test(node('Apply Meta Change').parameters.jsonBody));
for (const n of w.nodes) if (n.type.includes('httpRequest') && /graph\.facebook\.com/.test(n.parameters.url ?? '')) assert.equal(n.parameters.nodeCredentialType, 'facebookGraphApi', n.name);
const json = JSON.stringify(w);
assert(!/sbads_[A-Za-z0-9]{8}|EAA[A-Za-z0-9]{20}/.test(json), 'secret in workflow');
for (const n of w.nodes.filter((x) => x.type.endsWith('stickyNote'))) assert([2, 3, 4, 5, 6].includes(n.parameters.color) || n.parameters.color == null, n.name + ' color');

// --- code harness (same luxon stand-in as check_v4) ---
class DT { constructor(t) { this.t = t; } static fromISO(s) { return new DT(Date.parse(s + (s.length === 10 ? 'T00:00:00Z' : ''))); }
  setZone() { return this; } startOf() { return DT.fromISO(this.toISODate()); } minus({ days }) { return new DT(this.t - days * 864e5); } plus({ days }) { return new DT(this.t + days * 864e5); }
  toISODate() { return new Date(this.t).toISOString().slice(0, 10); } diff(o) { return { days: (this.t - o.t) / 864e5 }; } }
const CFG = Object.fromEntries(node('Workflow Config').parameters.assignments.assignments.map((a) => [a.name, a.value]));
const run = (name, { data = {}, input = [], now = '2026-12-20T05:00:00Z', sd = {}, cfg = {} } = {}) => {
  data = { 'Workflow Config': [{ ...CFG, meta_ad_account_id: 'act_555', ...cfg }], ...data };
  const $ = (n) => { const a = (data[n] || []).map((j) => ({ json: j })); return { first: () => a[0], all: () => a, item: a[0], isExecuted: n in data }; };
  return new Function('$', '$input', '$json', '$now', 'DateTime', '$getWorkflowStaticData', node(name).parameters.jsCode)($, { all: () => input.map((j) => ({ json: j })), first: () => ({ json: input[0] }) }, input[0], new DT(Date.parse(now)), DT, () => sd);
};
assert.equal(CFG.enable_meta, false, 'Meta must ship switched off');

// fake account: campaign 10 (ad set budgets) with 3 ad sets, campaign 20 (campaign budget) with 2 ad sets
const day = (d) => '2026-12-' + String(d).padStart(2, '0');
const ins = (adset, camp, d, spend, res, val = 0) => ({ adset_id: adset, adset_name: 'S' + adset, campaign_id: camp, campaign_name: 'C' + camp, date_start: day(d), impressions: 1000, clicks: 30, inline_link_clicks: 20, spend: String(spend),
  actions: res ? [{ action_type: 'purchase', value: String(res) }, { action_type: 'link_click', value: '20' }] : [], action_values: val ? [{ action_type: 'purchase', value: String(val) }] : [] });
const rows = [];
for (let d = 11; d <= 17; d++) { rows.push(ins('1', '10', d, 300, 3, 1500)); rows.push(ins('2', '10', d, 200, 0)); rows.push(ins('3', '10', d, 200, 1, 50)); rows.push(ins('4', '20', d, 500, 2, 2500)); rows.push(ins('5', '20', d, 500, 2, 2500)); rows.push(ins('6', '10', d, 400, 4, 4000)); }
for (let d = 4; d <= 10; d++) rows.push(ins('1', '10', d, 250, 2, 1000));
const old = '2026-10-01T10:00:00+0700';
const adsets = [
  { id: '1', name: 'Good', campaign_id: '10', effective_status: 'ACTIVE', daily_budget: '100000', created_time: old, learning_stage_info: { status: 'SUCCESS' } },
  { id: '2', name: 'Zero', campaign_id: '10', effective_status: 'ACTIVE', daily_budget: '50000', created_time: old, learning_stage_info: { status: 'SUCCESS' } },
  { id: '3', name: 'Bad', campaign_id: '10', effective_status: 'ACTIVE', daily_budget: '30000', created_time: old, learning_stage_info: { status: 'SUCCESS' } },
  { id: '4', name: 'CBO-a', campaign_id: '20', effective_status: 'ACTIVE', daily_budget: '0', created_time: old, learning_stage_info: { status: 'SUCCESS' } },
  { id: '5', name: 'CBO-b', campaign_id: '20', effective_status: 'ACTIVE', created_time: old, learning_stage_info: { status: 'SUCCESS' } },
  { id: '6', name: 'Learning', campaign_id: '10', effective_status: 'ACTIVE', daily_budget: '80000', created_time: old, learning_stage_info: { status: 'LEARNING', conversions: 12 } },
];
const camps = [{ id: '10', name: 'Pool Villa', effective_status: 'ACTIVE' }, { id: '20', name: 'Retarget', effective_status: 'ACTIVE', daily_budget: '200000' }];
const D = (sets = adsets) => ({ 'Meta Fetch Campaigns': [{ data: camps }], 'Meta Fetch Ad Sets': [{ data: sets.slice(0, 3) }, { data: sets.slice(3) }], 'Meta Fetch Insights 30 Days': [{ data: rows.slice(0, 20) }, { data: rows.slice(20) }] });

// sync rows
const br = run('Meta Build Rows', { data: D() });
assert.equal(br.length, 1); assert.equal(br[0].json.rows.length, rows.length);
const r1 = br[0].json.rows.find((r) => r.adset_id === '1');
assert.deepEqual([r1.results, r1.results_value, r1.daily_budget, r1.budget_level, r1.link_clicks], [3, 1500, 1000, 'adset', 20]);
assert.equal(br[0].json.rows.find((r) => r.adset_id === '4').budget_level, 'campaign');

// candidates: 7-day gate, rules, learning protection, CBO
const sd = {};
const bc = run('Meta Build Candidates', { data: D(), sd })[0].json;
assert.equal(sd.meta_last_cycle, '2026-12-20');
assert.deepEqual([bc.from, bc.to, bc.prev_from], ['2026-12-11', '2026-12-17', '2026-12-04']);
const ids = bc.candidates.map((c) => c.candidate_id).sort();
assert.deepEqual(ids, ['budget-1-up', 'budget-3-down', 'cbudget-20-up', 'pause-2']);
const up = bc.candidates.find((c) => c.candidate_id === 'budget-1-up');
assert.deepEqual([up.before_amount, up.proposed_amount, up.change_pct, up.metrics.results, up.metrics.roas, up.previous_7_days.spend], [1000, 1200, 20, 21, 5, 1750]);
assert.equal(bc.candidates.find((c) => c.candidate_id === 'cbudget-20-up').proposed_amount, 2400);
assert(bc.protected.some((p) => p.target_id === '6' && /Learning/.test(p.reason)));
assert(!ids.some((x) => x.includes('-6')));
assert.equal(run('Meta Build Candidates', { data: D(), sd: { meta_last_cycle: '2026-12-16' } }).length, 0);
assert.equal(run('Meta Build Candidates', { data: D(), sd: { meta_last_cycle: '2026-12-16' }, cfg: { trigger_source: 'analysis.force' } }).length, 1);
// last active ad set is never a pause candidate; a learning ad set in a CBO campaign blocks its campaign budget
const lone = run('Meta Build Candidates', { data: D([adsets[1]]) });
assert.equal(lone.length, 0);
const cboLearn = run('Meta Build Candidates', { data: D([...adsets.slice(0, 4), { ...adsets[4], learning_stage_info: { status: 'LEARNING' } }]) })[0].json;
assert(!cboLearn.candidates.some((c) => c.level === 'campaign'));
// a significant edit inside the window protects the ad set
const edited = run('Meta Build Candidates', { data: D([{ ...adsets[0], learning_stage_info: { status: 'SUCCESS', last_sig_edited_ts: Date.parse('2026-12-14T00:00:00Z') / 1000 } }, ...adsets.slice(1)]) })[0].json;
assert(!edited.candidates.some((c) => c.target_id === '1'));
// CPA target mode
const cpa = run('Meta Build Candidates', { data: D(), cfg: { meta_target_cpa: 150 } })[0].json;
assert(cpa.candidates.some((c) => c.candidate_id === 'budget-1-up'));

// AI picks -> validation
const V = (proposals, cfg) => run('Meta Validate Proposals', { input: [{ output: { proposals } }], data: { 'Meta Build Candidates': [bc] }, cfg }).map((x) => x.json);
const p = (candidate_id, risk = 'low') => ({ candidate_id, reason: 'ROAS 5 เท่า', expected_impact: 'x', risk });
const v = V([p('budget-1-up'), p('pause-2'), p('budget-1-up'), p('made-up'), p('budget-6-up')]);
assert.deepEqual(v.map((x) => x.valid), [true, true, false, false, false]);
assert.deepEqual(v[0].validate_body, { daily_budget: 120000 });
assert.deepEqual([v[1].validate_body, v[1].risk], [{ status: 'PAUSED' }, 'medium']);
assert.equal(V([p('budget-1-up'), p('pause-2')], { meta_max_cards_per_run: 1 })[1].invalid_reason.startsWith('เกินจำนวน'), true);
assert(/เพดาน/.test(V([p('budget-1-up')], { max_budget_change_pct: 10 })[0].invalid_reason));

// executor: live value checks and the write body
const req = (type, extra = {}) => ({ platform: 'meta', source: 'human', proposal_id: 'p1', customer_id: '555', campaign_id: '10', change_type: type, target_id: '1', before_amount: 1000, new_amount: 1200, ...extra });
const X = (r, live, cfg) => run('Meta Check Current Value', { input: [live], data: { 'Route Execute By Platform': [r] }, cfg }).json;
const L = (extra = {}) => ({ id: '1', name: 'Good', account_id: '555', status: 'ACTIVE', daily_budget: '100000', ...extra });
assert.deepEqual(X(req('meta_set_adset_budget'), L()).meta_body, { daily_budget: 120000 });
assert(/ตอนนี้ ฿1,100/.test(X(req('meta_set_adset_budget'), L({ daily_budget: '110000' })).stale_error));
assert(/ไม่อยู่ในบัญชี/.test(X(req('meta_set_adset_budget'), L({ account_id: '999' })).stale_error));
assert(/เพดาน/.test(X(req('meta_set_adset_budget', { new_amount: 2000 }), L()).stale_error));
assert(/ไม่ได้ตั้งงบรายวัน/.test(X(req('meta_set_adset_budget'), L({ daily_budget: '0' })).stale_error));
const sib = (n) => ({ campaign: { id: '10', adsets: { data: Array.from({ length: n }, () => ({ status: 'ACTIVE' })) } } });
assert.deepEqual(X(req('meta_pause_adset'), L(sib(2))).meta_body, { status: 'PAUSED' });
assert(/ไม่เหลือ ad set/.test(X(req('meta_pause_adset'), L(sib(1))).stale_error));
assert(/ตรวจจำนวน/.test(X(req('meta_pause_adset'), L()).stale_error));
assert(/PAUSED อยู่แล้ว/.test(X(req('meta_pause_adset'), L({ status: 'PAUSED', ...sib(3) })).stale_error));
assert.throws(() => X(req('meta_delete_adset'), L()));
assert.throws(() => X(req('meta_set_adset_budget', { target_id: '1/../me' }), L()));
assert.equal(X(req('meta_set_campaign_budget', { target_id: '20', before_amount: 2000, new_amount: 2400 }), L({ id: '20', daily_budget: '200000' })).meta_body.daily_budget, 240000);

// results
const chk = X(req('meta_set_adset_budget'), L());
const R = (name, input, apply = { success: true }) => run(name, { input: [input], data: { 'Meta Check Current Value': [chk], 'Apply Meta Change': [apply] } }).json;
assert.equal(R('Meta Result: Applied', { id: '1', daily_budget: '120000' }).status, 'applied');
assert.equal(R('Meta Result: Applied', { id: '1', daily_budget: '100000' }).status, 'failed');
assert.equal(R('Meta Result: Applied', { id: '1', daily_budget: '120000' }, { success: false }).status, 'failed');
assert.deepEqual(R('Meta Result: Applied', { id: '1', daily_budget: '120000' }).resource_names, ['1']);
assert.equal(R('Meta Result: Failed', { error: { message: 'boom' } }).error, 'boom');
const st = R('Meta Result: Stale', X(req('meta_set_adset_budget'), L({ daily_budget: '110000' })));
assert.deepEqual([st.status, st.resource_names.length], ['stale', 0]);
console.log('PASS v5 Meta checks,', w.nodes.length, 'nodes');
// routing: job router order matches rows top→bottom; daily splits per platform; execute splits per platform
assert.deepEqual(node('Route Trigger').parameters.rules.values.map((r) => r.outputKey), ['daily', 'analysis.force', 'approved', 'budget_guard', 'rejected', 'heartbeat']);
assert.deepEqual(w.connections['Route Trigger'].main.map((o) => o.map((x) => x.node).join()), ['Route Daily By Platform', 'Route Daily By Platform', 'Claim Proposal', 'Guard Enabled?', 'Close Rejected Proposal', 'Send Heartbeat']);
assert.deepEqual(w.connections['Route Daily By Platform'].main.map((o) => o.map((x) => x.node).join()), ['Cycle Due?', 'Meta Fetch Campaigns']);
assert.equal(node('Route Daily By Platform').parameters.options.allMatchingOutputs, true);
assert.deepEqual(w.connections['Route Execute By Platform'].main.map((o) => o.map((x) => x.node).join()), ['Meta Read Current Value', 'Build Read Request']);
assert(node('Fetch Keywords 7 Days').position[1] < node('Fetch Campaign Metrics').position[1], 'keyword row must be above campaign row (execution order v1)');
console.log('PASS routing + layout');
