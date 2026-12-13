// Offline checks of the v6 TikTok additions: wiring, write points, credential, canvas rules, and the TikTok Code nodes with fake data. No network.
// Also run: node tests/check_v5.js workflows/smartboss-ads-agent-v6.json  and  node tests/check_v4.js workflows/smartboss-ads-agent-v6.json
const fs = require('fs'), path = require('path'), assert = require('assert');
const w = JSON.parse(fs.readFileSync(process.argv[2] || path.join(__dirname, '../workflows/smartboss-ads-agent-v6.json'), 'utf8'));
const node = (n) => { const x = w.nodes.find((y) => y.name === n); assert(x, 'missing node ' + n); return x; };
const isTT = (n) => n.type.includes('httpRequest') && /tiktok_api_base|business-api\.tiktok\.com|sandbox-ads\.tiktok\.com/.test(n.parameters.url ?? '');

// --- wiring rules ---
const inputs = new Map(), edges = new Map(), mainEdges = [];
for (const [s, o] of Object.entries(w.connections)) for (const [type, outs] of Object.entries(o)) outs.forEach((b, oi) => { for (const x of b || []) {
  if (type === 'main') { inputs.set(x.node, (inputs.get(x.node) ?? 0) + 1); mainEdges.push([s, x.node, oi]); }
  (edges.get(s) ?? edges.set(s, []).get(s)).push(x.node);
} });
for (const [n, c] of inputs) if (n !== 'Workflow Config') assert(c <= 3, n + ' has ' + c + ' main inputs');
const reach = (from) => { const seen = new Set([from]), q = [from]; while (q.length) for (const n of edges.get(q.shift()) ?? []) if (!seen.has(n)) { seen.add(n); q.push(n); } return seen; };
const RED = ['Route Execute By Platform', 'Apply TikTok Change', 'Apply Meta Change', 'Apply Change', 'TikTok Read Current Value'];
// (Google's v4 auto-apply path goes Optimization/Manager → Kill Switch by design; TikTok and Meta AI must never reach the red zone)
for (const ai of w.nodes.filter((n) => n.type.includes('langchain') && /TikTok|Meta/.test(n.name)).map((n) => n.name)) for (const r of RED) assert(!reach(ai).has(r), ai + ' reaches ' + r);
assert(!reach('TikTok Optimization Agent').has('Apply TikTok Change'));
assert(reach('Claim Proposal').has('Apply TikTok Change'));
assert(reach('Kill Switch Off?').has('Apply TikTok Change'));
for (const r of RED) assert(!reach('TikTok Fetch Campaigns').has(r), 'TikTok daily path must not reach ' + r);
// every path into Apply TikTok Change goes through Kill Switch Off?: remove it and the write must be unreachable from Claim
{ const saved = edges.get('Kill Switch Off?'); edges.set('Kill Switch Off?', []); assert(!reach('Claim Proposal').has('Apply TikTok Change')); edges.set('Kill Switch Off?', saved); }
assert.deepEqual(w.connections['Route Execute By Platform'].main.map((o) => o.map((x) => x.node).join()), ['Meta Read Current Value', 'Build Read Request', 'TikTok Read Current Value']);
assert.deepEqual(node('Route Execute By Platform').parameters.rules.values.map((r) => r.outputKey), ['meta', 'google', 'tiktok']);
assert.deepEqual(w.connections['Route Daily By Platform'].main.map((o) => o.map((x) => x.node).join()), ['Cycle Due?', 'Meta Fetch Campaigns', 'TikTok Fetch Campaigns']);
assert(/enable_tiktok === true/.test(node('Route Daily By Platform').parameters.rules.values[2].conditions.conditions[0].leftValue));
assert.deepEqual(w.connections['TikTok Optimization Agent'].main[0].map((x) => x.node), ['TikTok Validate Proposals']);
assert.deepEqual(w.connections['TikTok Still Valid Before Card?'].main.map((o) => o.map((x) => x.node).join()), ['TikTok Chat Summary', 'Log TikTok Stale Before Card']); // v6_tiktok_ai: Chat Summary sits before the card

// --- write points: only Apply TikTok Change POSTs to TikTok; reads are GET ---
const ttNodes = w.nodes.filter(isTT);
assert.deepEqual(ttNodes.filter((n) => n.parameters.method === 'POST').map((n) => n.name), ['Apply TikTok Change']);
for (const n of ttNodes) if (n.name !== 'Apply TikTok Change') { assert.equal(n.parameters.method, 'GET', n.name); assert(/\/get\/'?/.test(n.parameters.url), n.name + ' must be a get/ endpoint'); }
const apply = node('Apply TikTok Change').parameters;
assert(/\['adgroup\/update\/', 'campaign\/update\/', 'adgroup\/status\/update\/'\]\.includes\(\$json\.tiktok_path\)/.test(apply.url), 'write path whitelist in URL');
assert.equal(node('Apply TikTok Change').onError, 'continueErrorOutput');
// one credential for every TikTok HTTP node, Header Auth, and no TikTok node uses the Smartboss credential
assert.equal(ttNodes.length, 7, 'TikTok HTTP nodes: Fetch x3, Read Live Before Card, Read Current, Apply, Read Back');
for (const n of ttNodes) {
  assert.equal(n.parameters.authentication, 'genericCredentialType', n.name);
  assert.equal(n.parameters.genericAuthType, 'httpHeaderAuth', n.name);
  assert.deepEqual(n.credentials, { httpHeaderAuth: { name: 'TikTok Business API' } }, n.name);
}
for (const n of w.nodes.filter((x) => x.credentials?.httpHeaderAuth?.name === 'TikTok Business API')) assert(isTT(n), n.name + ' uses the TikTok credential but is not a TikTok call');
const json = JSON.stringify(w);
assert(!/sbads_[A-Za-z0-9]{8}|EAA[A-Za-z0-9]{20}|Access-Token"\s*:\s*"[A-Za-z0-9]/.test(json), 'secret in workflow');
assert(!/[0-9a-f]{40}/.test(JSON.stringify(ttNodes)), 'token-like string in a TikTok node');
for (const n of w.nodes.filter((x) => x.type.endsWith('stickyNote'))) assert([2, 3, 4, 5, 6].includes(n.parameters.color), n.name + ' color');
for (const n of w.nodes.filter((x) => /TikTok/.test(x.name) && (x.type.endsWith('.code') || x.type.includes('httpRequest')))) assert(n.notes, n.name + ' needs notes');

// --- layout: TikTok bands sit right under the Meta bands; red row under Google; no crossing wires around the new rows ---
const nb = (n) => node(n).position[1] + node(n).parameters.height;
for (const [m, t] of [['Note 1 Meta', 'Note 1 TikTok'], ['Note 2 Meta Rules', 'Note 2 TikTok Rules'], ['Note 2 Meta AI', 'Note 2 TikTok AI'], ['Note 3 Meta', 'Note 3 TikTok']]) {
  assert.equal(node(t).position[0], node(m).position[0], t + ' x'); assert(node(t).position[1] >= nb(m), t + ' must be below ' + m);
}
const inBox = (n, b) => { const [x, y] = node(n).position, [bx, by] = node(b).position; return x >= bx && x + 100 <= bx + node(b).parameters.width && y >= by && y + 80 <= by + node(b).parameters.height; };
for (const n of ['TikTok Fetch Campaigns', 'TikTok Build Rows', 'TikTok Mark Sync Complete']) assert(inBox(n, 'Note 1 TikTok'), n);
assert(inBox('TikTok Build Candidates', 'Note 2 TikTok Rules'));
for (const n of ['TikTok Optimization Agent', 'GPT-6.1 Sol (TikTok)', 'TikTok Proposal JSON Schema', 'JSON Fixer (TikTok)', 'TikTok Validate Proposals']) assert(inBox(n, 'Note 2 TikTok AI'), n); // Validate moved left by v6_tiktok_ai (Manager row)
for (const n of ['TikTok Read Live Before Card', 'Create TikTok Approval Card', 'Log TikTok Stale Before Card']) assert(inBox(n, 'Note 3 TikTok'), n);
for (const n of ['TikTok Read Current Value', 'Apply TikTok Change', 'TikTok Outcome', 'Report TikTok Result To Smartboss', 'Report Kill Switch Block']) assert(inBox(n, 'Note 4 Execute'), n);
assert(node('TikTok Read Current Value').position[1] > node('Build Read Request').position[1], 'TikTok red row below Google row (router output order meta, google, tiktok)');
// overlapping nodes
const real = w.nodes.filter((n) => !n.type.endsWith('stickyNote'));
for (const a of real) for (const b of real) if (a !== b && /TikTok/.test(a.name)) assert(Math.abs(a.position[0] - b.position[0]) >= 100 || Math.abs(a.position[1] - b.position[1]) >= 100, a.name + ' overlaps ' + b.name);
// straight-line approximation of wires (out = right edge, in = left edge); a TikTok wire must not cross any other main wire
const P = (n, out) => { const [x, y] = node(n).position; return out ? [x + 100, y + 40] : [x, y + 40]; };
const cross = ([a, b], [c, d]) => { const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])); return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0; };
const seg = ([s, t]) => [P(s, true), P(t, false)];
const ttE = mainEdges.filter(([s, t]) => /TikTok/.test(s + t) || ['Log Kill Switch Block', 'Blocked After Claim?'].includes(t));
for (const e of ttE) for (const f of mainEdges) if (e !== f && !new Set([e[0], e[1]]).has(f[0]) && !new Set([e[0], e[1]]).has(f[1])) assert(!cross(seg(e), seg(f)), 'wire ' + e.slice(0, 2).join('→') + ' crosses ' + f.slice(0, 2).join('→'));

// --- code harness (same luxon stand-in as check_v5) ---
class DT { constructor(t) { this.t = t; } static fromISO(s) { return new DT(Date.parse(s + (s.length === 10 ? 'T00:00:00Z' : ''))); }
  setZone() { return this; } startOf() { return DT.fromISO(this.toISODate()); } minus({ days }) { return new DT(this.t - days * 864e5); } plus({ days }) { return new DT(this.t + days * 864e5); }
  toISODate() { return new Date(this.t).toISOString().slice(0, 10); } diff(o) { return { days: (this.t - o.t) / 864e5 }; } }
const CFG = Object.fromEntries(node('Workflow Config').parameters.assignments.assignments.map((a) => [a.name, a.value]));
assert.equal(CFG.enable_tiktok, false, 'TikTok must ship switched off');
assert.equal(CFG.tiktok_advertiser_id, '');
assert(CFG.tiktok_budget_step_pct <= 30);
const run = (name, { data = {}, input = [], now = '2026-12-20T05:00:00Z', sd = {}, cfg = {} } = {}) => {
  data = { 'Workflow Config': [{ ...CFG, tiktok_advertiser_id: '7000', ...cfg }], ...data };
  const $ = (n) => { const a = (data[n] || []).map((j) => ({ json: j })); return { first: () => a[0], all: () => a, item: a[0], isExecuted: n in data }; };
  return new Function('$', '$input', '$json', '$now', 'DateTime', '$getWorkflowStaticData', node(name).parameters.jsCode)($, { all: () => input.map((j) => ({ json: j })), first: () => ({ json: input[0] }) }, input[0], new DT(Date.parse(now)), DT, () => sd);
};
const ok = (list, extra = {}) => ({ code: 0, message: 'OK', data: { list, page_info: { page: 1, total_page: 1 } }, ...extra });

// fake account: campaign 10 (ad group budgets) with 4 ad groups, campaign 20 (CBO, campaign daily budget) with 2 ad groups
const day = (d) => '2026-12-' + String(d).padStart(2, '0');
const rep = (ag, camp, d, spend, res, val = 0) => ({ dimensions: { adgroup_id: ag, stat_time_day: day(d) + ' 00:00:00' }, metrics: { campaign_id: camp, campaign_name: 'C' + camp, adgroup_name: 'G' + ag, spend: String(spend), impressions: '1000', clicks: '30', reach: '800', frequency: '1.25', conversion: String(res), total_complete_payment_rate: String(val) } });
const rows = [];
for (let d = 11; d <= 17; d++) { rows.push(rep('1', '10', d, 300, 3, 1500)); rows.push(rep('2', '10', d, 200, 0)); rows.push(rep('3', '10', d, 200, 1, 50)); rows.push(rep('4', '20', d, 500, 2, 2500)); rows.push(rep('5', '20', d, 500, 2, 2500)); rows.push(rep('6', '10', d, 400, 4, 4000)); }
for (let d = 4; d <= 10; d++) { rows.push(rep('1', '10', d, 250, 8, 1000)); for (const g of ['2', '3', '4', '5']) rows.push(rep(g, g < '4' ? '10' : '20', d, 10, 8, 10)); }
const old = '2026-10-01 03:00:00', mod = '2026-11-01 03:00:00';
const G = (id, camp, extra = {}) => ({ adgroup_id: id, adgroup_name: 'G' + id, advertiser_id: '7000', campaign_id: camp, operation_status: 'ENABLE', secondary_status: 'ADGROUP_STATUS_DELIVERY_OK', budget_mode: 'BUDGET_MODE_DAY', create_time: old, modify_time: mod, ...extra });
const groups = [G('1', '10', { budget: 1000 }), G('2', '10', { budget: 500 }), G('3', '10', { budget: 300 }),
  G('4', '20', { budget: 0, budget_mode: 'BUDGET_MODE_INFINITE' }), G('5', '20', { budget: 0, budget_mode: 'BUDGET_MODE_INFINITE' }),
  G('6', '10', { budget: 800, create_time: '2026-12-05 03:00:00', modify_time: '2026-12-05 03:00:00' })];
const camps = [{ campaign_id: '10', campaign_name: 'Pool Villa', advertiser_id: '7000', operation_status: 'ENABLE', budget_mode: 'BUDGET_MODE_INFINITE', budget: 0 },
  { campaign_id: '20', campaign_name: 'Retarget', advertiser_id: '7000', operation_status: 'ENABLE', budget_mode: 'BUDGET_MODE_DAY', budget: 2000, budget_optimize_on: true }];
const D = (gs = groups, extra = {}) => ({ 'TikTok Fetch Campaigns': [ok(camps)], 'TikTok Fetch Ad Groups': [ok(gs.slice(0, 3)), ok(gs.slice(3))], 'TikTok Fetch Report 30 Days': [ok(rows.slice(0, 20)), ok(rows.slice(20))], ...extra });

// sync rows
const br = run('TikTok Build Rows', { data: D() });
assert.equal(br.length, 1); assert.equal(br[0].json.rows.length, rows.length); assert.equal(br[0].json.api_error, '');
const r1 = br[0].json.rows.find((r) => r.adgroup_id === '1' && r.date === '2026-12-11');
assert.deepEqual([r1.results, r1.results_value, r1.daily_budget, r1.budget_level, r1.spend, r1.campaign_name], [3, 1500, 1000, 'adgroup', 300, 'Pool Villa']);
assert.equal(br[0].json.rows.find((r) => r.adgroup_id === '4').budget_level, 'campaign');
assert.equal(br[0].json.rows.find((r) => r.adgroup_id === '4').daily_budget, 2000);
assert(/Access token/.test(run('TikTok Build Rows', { data: D(groups, { 'TikTok Fetch Ad Groups': [{ code: 40105, message: 'Access token is incorrect' }] }) })[0].json.api_error));

// candidates: cycle gate, rules, learning proxies, CBO
const sd = {};
const bc = run('TikTok Build Candidates', { data: D(), sd })[0].json;
assert.equal(sd.tiktok_last_cycle, '2026-12-20');
assert.deepEqual([bc.platform, bc.account_id, bc.from, bc.to, bc.prev_from], ['tiktok', '7000', '2026-12-11', '2026-12-17', '2026-12-04']);
const ids = bc.candidates.map((c) => c.candidate_id).sort();
assert.deepEqual(ids, ['budget-1-up', 'budget-3-down', 'cbudget-20-up', 'pause-2']);
const up = bc.candidates.find((c) => c.candidate_id === 'budget-1-up');
assert.deepEqual([up.action, up.before_amount, up.proposed_amount, up.change_pct, up.metrics.results, up.metrics.roas, up.previous_7_days.spend], ['tiktok_set_adgroup_budget', 1000, 1200, 20, 21, 5, 1750]);
const cb = bc.candidates.find((c) => c.candidate_id === 'cbudget-20-up');
assert.deepEqual([cb.action, cb.proposed_amount, cb.level], ['tiktok_set_campaign_budget', 2400, 'campaign']);
assert.equal(bc.candidates.find((c) => c.candidate_id === 'pause-2').action, 'tiktok_pause_adgroup');
assert(bc.protected.some((p) => p.target_id === '6' && /Learning \(อายุ 14 วัน ผลลัพธ์ 28\/50\)/.test(p.reason)), 'learning proxy: 14 days old, 28 of 50 results');
assert(run('TikTok Build Candidates', { data: D([{ ...groups[0], create_time: '2026-12-16 03:00:00' }, ...groups.slice(1)]) })[0].json.protected.some((p) => p.target_id === '1' && /เพิ่งสร้าง 3 วัน/.test(p.reason)), 'too young');
assert(!ids.some((x) => x.includes('-6')));
// API error on any source: no candidates and the cycle is not marked done
const sdErr = {};
assert.equal(run('TikTok Build Candidates', { data: D(groups, { 'TikTok Fetch Report 30 Days': [{ code: 50000, message: 'busy' }] }), sd: sdErr }).length, 0);
assert.equal(sdErr.tiktok_last_cycle, undefined);
assert.equal(run('TikTok Build Candidates', { data: D(), sd: { tiktok_last_cycle: '2026-12-16' } }).length, 0);
assert.equal(run('TikTok Build Candidates', { data: D(), sd: { tiktok_last_cycle: '2026-12-16' }, cfg: { trigger_source: 'analysis.force' } }).length, 1);
// last delivering ad group is never a pause candidate
assert.equal(run('TikTok Build Candidates', { data: D([groups[1]]) }).length, 0);
// learning proxy: young (< 30 days) with fewer results than tiktok_learning_conversions
const young = run('TikTok Build Candidates', { data: D([{ ...groups[0], create_time: '2026-11-25 03:00:00' }, ...groups.slice(1)]), cfg: { tiktok_learning_conversions: 100 } })[0].json; // 77 results in 30 days < 100
assert(!run('TikTok Build Candidates', { data: D([{ ...groups[0], create_time: '2026-11-25 03:00:00' }, ...groups.slice(1)]) })[0].json.protected.some((p) => p.target_id === '1'), '77 results ≥ 50: out of learning');
assert(young.protected.some((p) => p.target_id === '1' && /Learning/.test(p.reason)));
assert(!young.candidates.some((c) => c.target_id === '1'));
// edited inside the window (modify_time) → protected
const edited = run('TikTok Build Candidates', { data: D([{ ...groups[0], modify_time: '2026-12-14 02:00:00' }, ...groups.slice(1)]) })[0].json;
assert(edited.protected.some((p) => p.target_id === '1' && /เพิ่งแก้/.test(p.reason)));
// a protected ad group inside a CBO campaign blocks the campaign budget; Smart+ is left alone
const cboLearn = run('TikTok Build Candidates', { data: D([...groups.slice(0, 4), { ...groups[4], modify_time: '2026-12-15 00:00:00' }, groups[5]]) })[0].json;
assert(!cboLearn.candidates.some((c) => c.level === 'campaign'));
const smart = run('TikTok Build Candidates', { data: D([{ ...groups[0], is_smart_performance_campaign: true }, ...groups.slice(1)]) })[0].json;
assert(smart.protected.some((p) => p.target_id === '1' && /Smart\+/.test(p.reason)));
// paused / not delivering ad groups are ignored
const off = run('TikTok Build Candidates', { data: D([{ ...groups[0], operation_status: 'DISABLE' }, { ...groups[2], secondary_status: 'ADGROUP_STATUS_AUDIT' }, ...groups.slice(3)]) })[0].json;
assert(!off.candidates.some((c) => ['1', '3'].includes(c.target_id)));
// CPA target mode
assert(run('TikTok Build Candidates', { data: D(), cfg: { tiktok_target_cpa: 150 } })[0].json.candidates.some((c) => c.candidate_id === 'budget-1-up'));
// step is capped at 30% even if config says more
assert.equal(run('TikTok Build Candidates', { data: D(), cfg: { tiktok_budget_step_pct: 50 } })[0].json.candidates.find((c) => c.candidate_id === 'budget-1-up').proposed_amount, 1300);

// AI picks -> validation (numbers from candidates, not the AI)
const V = (proposals, cfg) => run('TikTok Validate Proposals', { input: [{ output: { proposals } }], data: { 'TikTok Build Candidates': [bc] }, cfg }).map((x) => x.json);
const p = (candidate_id, risk = 'low') => ({ candidate_id, reason: 'ROAS 5 เท่า', expected_impact: 'x', risk, proposed_amount: 99999 });
const v = V([p('budget-1-up'), p('pause-2'), p('budget-1-up'), p('made-up'), p('budget-6-up')]);
assert.deepEqual(v.map((x) => x.valid), [true, true, false, false, false]);
assert.deepEqual([v[0].proposed_amount, v[0].change_type, v[0].platform], [1200, 'tiktok_set_adgroup_budget', 'tiktok']);
assert.equal(v[1].risk, 'medium');
assert(V([p('budget-1-up'), p('pause-2')], { tiktok_max_cards_per_run: 1 })[1].invalid_reason.startsWith('เกินจำนวน'));
assert(/เพดาน/.test(V([p('budget-1-up')], { max_budget_change_pct: 10 })[0].invalid_reason));

// live check before the card (stand-in for validate-only)
const L = (extra = {}) => ({ adgroup_id: '1', adgroup_name: 'G1', advertiser_id: '7000', campaign_id: '10', operation_status: 'ENABLE', budget_mode: 'BUDGET_MODE_DAY', budget: 1000, ...extra });
const sib = (n) => Array.from({ length: n }, (_, i) => L({ adgroup_id: String(100 + i) }));
const C = (item, res) => run('TikTok Check Live Before Card', { input: [res], data: { 'Attach TikTok Review': [item] } }).json; // v6_tiktok_ai: reads the proposal from Attach TikTok Review
assert.equal(C(v[0], ok([L()])).live_ok, true);
assert(/ตอนนี้ ฿1,100/.test(C(v[0], ok([L({ budget: 1100 })])).live_error));
assert(/อ่านค่าจาก TikTok ไม่ได้/.test(C(v[0], { code: 40001, message: 'no permission' }).live_error));
assert.equal(C(v[1], ok([L({ adgroup_id: '2' }), ...sib(1)])).live_ok, true);
assert(/ไม่เหลือ/.test(C(v[1], ok([L({ adgroup_id: '2' })])).live_error));

// executor: live value checks and the write body
const req = (type, extra = {}) => ({ platform: 'tiktok', source: 'human', proposal_id: 'p1', customer_id: '7000', campaign_id: '10', change_type: type, target_id: '1', before_amount: 1000, new_amount: 1200, ...extra });
const X = (r, res, cfg) => run('TikTok Check Current Value', { input: [res], data: { 'Route Execute By Platform': [r] }, cfg }).json;
const x1 = X(req('tiktok_set_adgroup_budget'), ok([L()]));
assert.deepEqual([x1.matches, x1.tiktok_path, x1.tiktok_body], [true, 'adgroup/update/', { advertiser_id: '7000', adgroup_id: '1', budget: 1200 }]);
assert(/ตอนนี้ ฿1,100/.test(X(req('tiktok_set_adgroup_budget'), ok([L({ budget: 1100 })])).stale_error), 'stale budget');
assert.equal(X(req('tiktok_set_adgroup_budget'), ok([L({ budget: 1100 })])).tiktok_body, null);
assert(/ไม่อยู่ในบัญชี/.test(X(req('tiktok_set_adgroup_budget'), ok([L({ advertiser_id: '9999' })])).stale_error));
assert(/ยังไม่ได้ตั้ง/.test(X(req('tiktok_set_adgroup_budget'), ok([L()]), { tiktok_advertiser_id: '' }).stale_error));
assert(/เพดาน/.test(X(req('tiktok_set_adgroup_budget', { new_amount: 2000 }), ok([L()])).stale_error), '>30% refused');
assert(/เพดาน/.test(X(req('tiktok_set_adgroup_budget', { new_amount: 1350 }), ok([L()])).stale_error), '35% refused even if max_budget_change_pct allows more');
assert(/ไม่ได้ตั้งงบรายวัน/.test(X(req('tiktok_set_adgroup_budget'), ok([L({ budget_mode: 'BUDGET_MODE_TOTAL' })])).stale_error));
assert(/ไม่พบ/.test(X(req('tiktok_set_adgroup_budget'), ok([])).stale_error));
assert(/อ่านค่าจาก TikTok ไม่ได้/.test(X(req('tiktok_set_adgroup_budget'), { code: 40100, message: 'rate limit' }).stale_error));
assert(/อ่านค่าจาก TikTok ไม่ได้/.test(X(req('tiktok_set_adgroup_budget'), { error: { message: 'ECONNRESET' } }).stale_error));
const px = X(req('tiktok_pause_adgroup', { before_amount: 0, new_amount: 0 }), ok([L(), ...sib(1)]));
assert.deepEqual([px.tiktok_path, px.tiktok_body], ['adgroup/status/update/', { advertiser_id: '7000', adgroup_ids: ['1'], operation_status: 'DISABLE' }]);
assert(/ไม่เหลือ ad group/.test(X(req('tiktok_pause_adgroup'), ok([L()])).stale_error));
assert(/DISABLE อยู่แล้ว/.test(X(req('tiktok_pause_adgroup'), ok([L({ operation_status: 'DISABLE' }), ...sib(2)])).stale_error));
const cx = X(req('tiktok_set_campaign_budget', { target_id: '20', campaign_id: '20', before_amount: 2000, new_amount: 2400 }), ok([{ campaign_id: '20', campaign_name: 'Retarget', advertiser_id: '7000', budget_mode: 'BUDGET_MODE_DAY', budget: 2000 }]));
assert.deepEqual([cx.tiktok_path, cx.tiktok_body, cx.tiktok_level], ['campaign/update/', { advertiser_id: '7000', campaign_id: '20', budget: 2400 }, 'campaign']);
assert.throws(() => X(req('tiktok_delete_adgroup'), ok([L()])), /ไม่รองรับ/);
assert.throws(() => X(req('tiktok_set_adgroup_budget', { target_id: '1/../x' }), ok([L()])));

// results
const R = (name, input, apply = { code: 0, message: 'OK' }, chk = x1) => run(name, { input: [input], data: { 'TikTok Check Current Value': [chk], 'Apply TikTok Change': [apply] } }).json;
assert.equal(R('TikTok Result: Applied', ok([L({ budget: 1200 })])).status, 'applied');
assert.deepEqual(R('TikTok Result: Applied', ok([L({ budget: 1200 })])).resource_names, ['1']);
assert.equal(R('TikTok Result: Applied', ok([L({ budget: 1000 })])).status, 'failed');
const refused = R('TikTok Result: Applied', ok([L({ budget: 1200 })]), { code: 40002, message: 'budget too low' });
assert.deepEqual([refused.status, /40002/.test(refused.error)], ['failed', true], 'HTTP 200 with code != 0 is a failure');
assert.equal(R('TikTok Result: Applied', ok([L({ operation_status: 'DISABLE' })]), undefined, px).status, 'applied');
assert.equal(R('TikTok Result: Failed', { error: { message: 'boom' } }).error, 'boom');
const st = R('TikTok Result: Stale', X(req('tiktok_set_adgroup_budget'), ok([L({ budget: 1100 })])));
assert.deepEqual([st.status, st.resource_names.length, st.platform], ['stale', 0, 'tiktok']);

// routing expression in Prepare Approved Change
const plat = node('Prepare Approved Change').parameters.assignments.assignments.find((a) => a.name === 'platform').value.replace(/^=\{\{|\}\}$/g, '');
const pf = (type) => new Function('$json', 'return ' + plat)({ proposal: { type } });
assert.deepEqual(['meta_pause_adset', 'tiktok_pause_adgroup', 'set_campaign_budget', undefined].map(pf), ['meta', 'tiktok', 'google', 'google']);
const rx = node('Route Execute By Platform').parameters.rules.values.map((r) => r.conditions.conditions[0].leftValue.replace(/^=\{\{|\}\}$/g, ''));
for (const [platform, want] of [['meta', [true, false, false]], ['google', [false, true, false]], ['tiktok', [false, false, true]]]) assert.deepEqual(rx.map((e) => new Function('$json', 'return ' + e)({ platform })), want, platform);
console.log('PASS v6 TikTok checks,', w.nodes.length, 'nodes,', ttNodes.length, 'TikTok HTTP nodes');
