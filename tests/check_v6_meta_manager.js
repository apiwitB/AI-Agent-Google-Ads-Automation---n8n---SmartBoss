// Offline checks of the v6 Meta Manager Agent: wiring, reject/revise branches, revision limit, AI vs red zone, input counts, Code nodes with fake data. No network.
// Run: node scripts/build_v6.js && node tests/check_v6_meta_manager.js [workflows/smartboss-ads-agent-v6.json]
const fs = require('fs'), path = require('path'), assert = require('assert');
const w = JSON.parse(fs.readFileSync(process.argv[2] || path.join(__dirname, '../workflows/smartboss-ads-agent-v6.json'), 'utf8'));
const node = (n) => { const x = w.nodes.find((y) => y.name === n); assert(x, 'missing node ' + n); return x; };
const out = (n, type = 'main') => (w.connections[n]?.[type] ?? []).map((o) => (o ?? []).map((x) => x.node));
const incoming = (n, type = 'main') => Object.entries(w.connections).flatMap(([s, o]) => (o[type] ?? []).flatMap((b, i) => (b ?? []).filter((x) => x.node === n).map(() => s + '[' + i + ']')));

// --- wiring ---
const NEW = ['Meta Manager Agent', 'GPT-6 Astra (Meta Manager)', 'get_past_proposals (Meta)', 'Meta Review JSON Schema', 'JSON Fixer (Meta Manager)', 'Attach Meta Review', 'Meta Review Decision', 'Log Meta Manager Rejected'];
for (const n of NEW) node(n);
assert.deepEqual(out('Meta Proposal Valid?'), [['Meta Manager Agent'], ['Log Meta Invalid Proposal']], 'valid? true must go to the manager, not straight to Validate With Meta');
assert(!incoming('Validate With Meta').some((s) => s.startsWith('Meta Proposal Valid?')), 'bypass around the manager');
assert.deepEqual(incoming('Validate With Meta'), ['Meta Review Decision[0]']);
assert.deepEqual(out('Meta Manager Agent'), [['Attach Meta Review']]);
assert.deepEqual(out('Attach Meta Review'), [['Meta Review Decision']]);
assert.deepEqual(out('Meta Review Decision'), [['Validate With Meta'], ['Meta Optimization Agent'], ['Log Meta Manager Rejected']]);
assert.deepEqual(node('Meta Review Decision').parameters.rules.values.map((r) => r.outputKey), ['pass', 'send_back', 'reject']);
assert.deepEqual(out('GPT-6 Astra (Meta Manager)', 'ai_languageModel'), [['Meta Manager Agent']]);
assert.deepEqual(out('get_past_proposals (Meta)', 'ai_tool'), [['Meta Manager Agent']]);
assert.deepEqual(out('Meta Review JSON Schema', 'ai_outputParser'), [['Meta Manager Agent']]);
assert.deepEqual(out('JSON Fixer (Meta Manager)', 'ai_languageModel'), [['Meta Review JSON Schema']]);
// the only way to the card / validate_only is through the decision; the only loop is send_back -> Meta Optimization Agent
assert.deepEqual(incoming('Meta Optimization Agent').sort(), ['Meta Analysis Agent[0]', 'Meta Review Decision[1]']); // v6_meta_ai: Build Candidates -> Meta Enough Data? -> Meta Analysis Agent -> Optimization
assert.deepEqual(incoming('Create Meta Approval Card'), ['Meta Chat Summary[0]']); // v6_meta_ai: Validate With Meta[0] -> Meta Chat Summary -> card
// inputs <= 3 on every Meta node (+ the new ones)
const inputs = new Map();
for (const [, o] of Object.entries(w.connections)) for (const b of o.main ?? []) for (const x of b ?? []) inputs.set(x.node, (inputs.get(x.node) ?? 0) + 1);
for (const [n, c] of inputs) if (n !== 'Workflow Config' && (n.startsWith('Meta') || NEW.includes(n))) assert(c <= 3, n + ' has ' + c + ' inputs');

// --- AI never reaches the red zone (manager is a read-only AI too) ---
const edges = new Map();
for (const [s, o] of Object.entries(w.connections)) for (const bs of Object.values(o)) for (const b of bs) for (const x of b ?? []) (edges.get(s) ?? edges.set(s, []).get(s)).push(x.node);
const reach = (from) => { const seen = new Set([from]), q = [from]; while (q.length) for (const n of edges.get(q.shift()) ?? []) if (!seen.has(n)) { seen.add(n); q.push(n); } return seen; };
for (const ai of ['Meta Optimization Agent', 'Meta Manager Agent']) for (const red of ['Route Execute By Platform', 'Apply Meta Change', 'Apply Change']) assert(!reach(ai).has(red), ai + ' reaches ' + red);
// the manager has no write tool: only get_past_proposals (GET)
const tools = Object.entries(w.connections).filter(([, o]) => (o.ai_tool ?? []).some((b) => b.some((x) => x.node === 'Meta Manager Agent'))).map(([s]) => s);
assert.deepEqual(tools, ['get_past_proposals (Meta)']);
assert.notEqual(node('get_past_proposals (Meta)').parameters.method, 'POST');
const metaPosts = w.nodes.filter((n) => n.type.includes('httpRequest') && /graph\.facebook\.com/.test(n.parameters.url ?? '') && n.parameters.method === 'POST').map((n) => n.name).sort();
assert.deepEqual(metaPosts, ['Apply Meta Change', 'Validate With Meta']);

// --- config + paired-item expressions ---
const CFG = Object.fromEntries(node('Workflow Config').parameters.assignments.assignments.map((a) => [a.name, a.value]));
assert.equal(CFG.meta_manager_max_revisions, 1);
for (const n of ['Create Meta Approval Card', 'Log Meta Rejected']) {
  const s = JSON.stringify(node(n).parameters);
  assert(!s.includes("$('Meta Proposal Valid?')"), n + ' still reads through the agent/loop');
  assert(s.includes("$('Attach Meta Review').item.json"), n);
}
assert(!JSON.stringify(node('Meta Optimization Agent').parameters).includes('$json.account_id'), 'agent prompt must read account info from Meta Build Candidates (round 2 input is a review item)');
// sticky colors stay in 2..6 and the Meta AI note covers the manager band
for (const n of w.nodes.filter((x) => x.type.endsWith('stickyNote'))) assert([2, 3, 4, 5, 6].includes(n.parameters.color) || n.parameters.color == null, n.name);
const n2 = node('Note 2 Meta AI');
assert(/Manager/.test(n2.parameters.content) && /Manager/.test(node('Note 3 Meta').parameters.content));
for (const n of ['Meta Manager Agent', 'Attach Meta Review', 'Meta Review Decision', 'GPT-6 Astra (Meta Manager)', 'JSON Fixer (Meta Manager)']) {
  const [x, y] = node(n).position;
  assert(x >= n2.position[0] && x <= n2.position[0] + n2.parameters.width && y >= n2.position[1] && y <= n2.position[1] + n2.parameters.height, n + ' outside Note 2 Meta AI');
}
// layout: Meta row mirrors the Google Manager x positions; sub-nodes under the agent; left-to-right order
assert.equal(node('Meta Manager Agent').position[0], node('Manager Agent').position[0]);
assert.equal(node('Attach Meta Review').position[0], node('Attach Review').position[0]);
assert.equal(node('Meta Manager Agent').position[1], node('Meta Optimization Agent').position[1]);
for (const [a, b] of [['Meta Optimization Agent', 'Meta Validate Proposals'], ['Meta Validate Proposals', 'Meta Proposal Valid?'], ['Meta Proposal Valid?', 'Meta Manager Agent'], ['Meta Manager Agent', 'Attach Meta Review'], ['Attach Meta Review', 'Meta Review Decision'], ['Meta Review Decision', 'Validate With Meta'], ['Validate With Meta', 'Create Meta Approval Card']]) assert(node(a).position[0] < node(b).position[0], a + ' -> ' + b + ' must go left to right');
for (const n of ['GPT-6 Astra (Meta Manager)', 'get_past_proposals (Meta)', 'Meta Review JSON Schema', 'JSON Fixer (Meta Manager)']) assert(node(n).position[1] > node('Meta Manager Agent').position[1], n + ' must sit under the agent');
const seen = new Set();
for (const n of w.nodes) { const k = n.position.join(','); assert(!seen.has(k), 'two nodes at ' + k + ' (' + n.name + ')'); seen.add(k); }

// --- code harness ---
const run = (name, { data = {}, input = [], runIndex = 0, cfg = {} } = {}) => {
  data = { 'Workflow Config': [{ ...CFG, ...cfg }], ...data };
  const $ = (n) => { const a = (data[n] || []).map((json) => ({ json })); return { first: () => a[0], all: () => a, item: a[0] }; };
  return new Function('$', '$input', '$json', '$runIndex', node(name).parameters.jsCode)($, { all: () => input.map((json) => ({ json })) }, input[0], runIndex);
};
// Meta Validate Proposals now takes every agent output item (one per sent-back proposal)
const cand = (id, extra = {}) => ({ candidate_id: id, action: 'meta_set_adset_budget', level: 'adset', target_id: id.split('-')[1], target_name: 'S' + id, campaign_id: '10', campaign_name: 'C10', before_amount: 1000, proposed_amount: 1200, change_pct: 20, before_value: '', after_value: '', why: '', metrics: {}, previous_7_days: {}, evidence: [{ label: 'ใช้ไป', value: '฿100' }], ...extra });
const bcData = { account_id: 'act_1', candidates: [cand('budget-1-up'), cand('budget-3-down', { change_pct: -20, proposed_amount: 800 }), cand('pause-2', { action: 'meta_pause_adset', change_pct: 0, proposed_amount: 0 })], protected: [] };
const pick = (id) => ({ output: { proposals: [{ candidate_id: id, reason: 'r', expected_impact: 'x', risk: 'low' }] } });
const vp = run('Meta Validate Proposals', { input: [pick('budget-1-up'), pick('budget-3-down')], data: { 'Meta Build Candidates': [bcData] } }).map((x) => x.json);
assert.deepEqual(vp.map((x) => [x.candidate_id, x.valid]), [['budget-1-up', true], ['budget-3-down', true]]);

// Attach Meta Review
const prop = (id, extra = {}) => ({ ...vp[0], candidate_id: id, valid: true, ...extra });
const rv = (verdict, extra = {}) => ({ output: { verdict, confidence: 90, scores: { data_quality: 90, evidence_support: 90, change_risk: 90, past_similarity: 50 }, why: 'ตัวเลขตรง', revision_notes: '', ...extra } });
const A = (props, revs, runIndex = 0, cfg) => run('Attach Meta Review', { input: revs, data: { 'Meta Proposal Valid?': props }, runIndex, cfg }).map((x) => x.json);
let r = A([prop('a', { campaign_id: '1' })], [rv('approve')]);
assert.deepEqual([r[0].decision, r[0].verdict, r[0].proposed_amount, r[0].validate_body], ['pass', 'approve', 1200, vp[0].validate_body], 'numbers must stay from code');
assert.equal(r[0].evidence.at(-1).label, 'Manager AI');
assert.equal(r[0].evidence.length, vp[0].evidence.length + 1);
// reject
r = A([prop('a')], [rv('reject', { why: 'ตัวเลขผิด' })]);
assert.deepEqual([r[0].decision, /ตัวเลขผิด/.test(r[0].reject_reason)], ['reject', true]);
assert(!r[0].evidence.some((e) => e.label === 'Manager AI'));
// revise: round 0 -> send back with notes; round 1 (limit 1) -> rejected, never loops again
r = A([prop('a')], [rv('revise', { why: 'reason แต่งตัวเลข', revision_notes: 'ใช้ ROAS 5' })], 0);
assert.deepEqual([r[0].decision, r[0].revision_notes, r[0].revision_round], ['revise', 'ใช้ ROAS 5', 0]);
r = A([prop('a')], [rv('revise', { revision_notes: 'ยังผิด' })], 1);
assert.equal(r[0].decision, 'reject'); assert(/ครบ 1 รอบ/.test(r[0].reject_reason));
// limit comes from config: 0 = never send back, 2 = still sends back in round 1
assert.equal(A([prop('a')], [rv('revise')], 0, { meta_manager_max_revisions: 0 })[0].decision, 'reject');
assert.equal(A([prop('a')], [rv('revise')], 1, { meta_manager_max_revisions: 2 })[0].decision, 'revise');
assert.equal(A([prop('a')], [rv('revise')], 2, { meta_manager_max_revisions: 2 })[0].decision, 'reject');
// malformed review fails closed
r = A([prop('a')], [{ output: { verdict: 'maybe' } }]);
assert.deepEqual([r[0].decision, r[0].verdict], ['reject', 'reject']);
assert.equal(A([prop('a')], [{}])[0].decision, 'reject');
// hard checks even if the manager approves: step cap, conflicts in one campaign
r = A([prop('a', { change_pct: 25 })], [rv('approve')]);
assert.equal(r[0].decision, 'reject'); assert(/เกินขั้น/.test(r[0].reject_reason));
assert.equal(A([prop('a', { change_pct: 30 })], [rv('approve')], 0, { meta_budget_step_pct: 30, max_budget_change_pct: 30 })[0].decision, 'pass');
const pause = (id, camp) => prop(id, { campaign_id: camp, change_type: 'meta_pause_adset', change_pct: 0, level: 'adset' });
r = A([pause('p1', '7'), pause('p2', '7'), pause('p3', '8')], [rv('approve'), rv('approve'), rv('approve')]);
assert.deepEqual(r.map((x) => x.decision), ['pass', 'reject', 'pass']); assert(/ขัดกับ/.test(r[1].reject_reason));
r = A([prop('b', { campaign_id: '9', level: 'campaign' }), pause('p', '9')], [rv('approve'), rv('approve')]);
assert.deepEqual(r.map((x) => x.decision), ['pass', 'reject']);
r = A([prop('b', { campaign_id: '9' }), pause('p', '9')], [rv('approve'), rv('approve')]);
assert.deepEqual(r.map((x) => x.decision), ['pass', 'pass'], 'ad set budget + pause of another ad set is not a conflict');
// a proposal the manager rejected does not block a later one
r = A([pause('p1', '7'), pause('p2', '7')], [rv('reject'), rv('approve')]);
assert.deepEqual(r.map((x) => x.decision), ['reject', 'pass']);
// mismatch between proposals and reviews stops the flow instead of attaching reviews to the wrong card
assert.throws(() => A([prop('a'), prop('b')], [rv('approve')]), /returned 1 reviews for 2/);

// decision switch: each decision hits exactly one rule
const rules = node('Meta Review Decision').parameters.rules.values.map((v) => v.conditions.conditions[0].leftValue.replace(/^=\{\{ |\}\}$/g, ''));
for (const d of ['pass', 'revise', 'reject']) assert.deepEqual(rules.map((e) => new Function('$json', 'return ' + e)({ decision: d })), [d === 'pass', d === 'revise', d === 'reject']);

// end-to-end loop bound: at most (max_revisions + 1) manager rounds, then the item is either passed or rejected, never looped
let item = prop('a'), rounds = 0, final;
for (let i = 0; i < 10; i++) { const d = A([item], [rv('revise', { revision_notes: 'n' })], i)[0]; rounds++; if (d.decision !== 'revise') { final = d; break; } }
assert.equal(rounds, CFG.meta_manager_max_revisions + 1); assert.equal(final.decision, 'reject');

// rejected log row + prompt sanity
const logv = node('Log Meta Manager Rejected').parameters.columns.value;
assert.equal(logv.event, 'meta_manager_rejected'); assert.equal(logv.status, 'dropped');
assert.equal(node('Log Meta Manager Rejected').parameters.dataTableId.value, node('Log Meta Invalid Proposal').parameters.dataTableId.value);
const sys = node('Meta Manager Agent').parameters.options.systemMessage;
for (const k of ['Learning', 'ห้ามแต่งตัวเลข', 'ห้ามแก้ตัวเลข', 'ad set สุดท้าย', 'ขัดกัน', 'get_past_proposals']) assert(sys.includes(k), 'prompt missing ' + k);
console.log('PASS v6 Meta Manager checks,', w.nodes.length, 'nodes');
