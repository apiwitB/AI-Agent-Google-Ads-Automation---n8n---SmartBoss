// Offline checks of the v6 Meta AI steps (Meta Analysis Agent + Meta Chat Summary): wiring, enough-data skip, red zone, inputs <= 3,
// card fallback, layout, prompts and Code/expression behaviour with fake data. No network.
// Run: node scripts/build_v6.js && node tests/check_v6_meta_ai.js [workflows/smartboss-ads-agent-v6.json]
const fs = require('fs'), path = require('path'), assert = require('assert');
const w = JSON.parse(fs.readFileSync(process.argv[2] || path.join(__dirname, '../workflows/smartboss-ads-agent-v6.json'), 'utf8'));
const node = (n) => { const x = w.nodes.find((y) => y.name === n); assert(x, 'missing node ' + n); return x; };
const out = (n, type = 'main') => (w.connections[n]?.[type] ?? []).map((o) => (o ?? []).map((x) => x.node));
const incoming = (n, type = 'main') => Object.entries(w.connections).flatMap(([s, o]) => (o[type] ?? []).flatMap((b, i) => (b ?? []).filter((x) => x.node === n).map(() => s + '[' + i + ']')));

// --- wiring ---
const NEW = ['Meta Enough Data?', 'Meta Analysis Agent', 'GPT-6.1 Sol (Meta Analysis)', 'Meta Analysis JSON Schema', 'JSON Fixer (Meta Analysis)', 'Meta Chat Summary', 'GPT-6 Luna (Meta Chat Summary)'];
for (const n of NEW) node(n);
assert.deepEqual(out('Meta Build Candidates'), [['Meta Enough Data?']], 'candidates must go through the gate');
assert.deepEqual(out('Meta Enough Data?'), [['Meta Analysis Agent']], 'false branch must not call any AI');
assert.deepEqual(out('Meta Analysis Agent'), [['Meta Optimization Agent']]);
assert.deepEqual(incoming('Meta Optimization Agent').sort(), ['Meta Analysis Agent[0]', 'Meta Review Decision[1]']);
assert.deepEqual(out('GPT-6.1 Sol (Meta Analysis)', 'ai_languageModel'), [['Meta Analysis Agent']]);
assert.deepEqual(out('Meta Analysis JSON Schema', 'ai_outputParser'), [['Meta Analysis Agent']]);
assert.deepEqual(out('JSON Fixer (Meta Analysis)', 'ai_languageModel'), [['Meta Analysis JSON Schema']]);
assert(!Object.entries(w.connections).some(([, o]) => (o.ai_tool ?? []).some((b) => b.some((x) => x.node === 'Meta Analysis Agent' || x.node === 'Meta Chat Summary'))), 'analysis / summary have no tools');
assert.deepEqual(out('Validate With Meta'), [['Meta Chat Summary'], ['Log Meta Rejected']], 'summary only on the success output');
assert.deepEqual(out('Meta Chat Summary'), [['Create Meta Approval Card']]);
assert.deepEqual(out('GPT-6 Luna (Meta Chat Summary)', 'ai_languageModel'), [['Meta Chat Summary']]);
assert.deepEqual(incoming('Create Meta Approval Card'), ['Meta Chat Summary[0]']);
assert.deepEqual(incoming('Meta Chat Summary'), ['Validate With Meta[0]']);
assert.deepEqual(incoming('Meta Enough Data?'), ['Meta Build Candidates[0]']);
// the Meta Manager path is intact
assert.deepEqual(out('Meta Optimization Agent'), [['Meta Validate Proposals']]);
assert.deepEqual(incoming('Validate With Meta'), ['Meta Review Decision[0]']);
const inputs = new Map();
for (const [, o] of Object.entries(w.connections)) for (const b of o.main ?? []) for (const x of b ?? []) inputs.set(x.node, (inputs.get(x.node) ?? 0) + 1);
for (const [n, c] of inputs) if (n !== 'Workflow Config' && (n.startsWith('Meta') || NEW.includes(n))) assert(c <= 3, n + ' has ' + c + ' inputs');

// --- AI never reaches the red zone ---
const edges = new Map();
for (const [s, o] of Object.entries(w.connections)) for (const bs of Object.values(o)) for (const b of bs) for (const x of b ?? []) (edges.get(s) ?? edges.set(s, []).get(s)).push(x.node);
const reach = (from) => { const seen = new Set([from]), q = [from]; while (q.length) for (const n of edges.get(q.shift()) ?? []) if (!seen.has(n)) { seen.add(n); q.push(n); } return seen; };
for (const ai of ['Meta Analysis Agent', 'Meta Chat Summary', 'GPT-6 Luna (Meta Chat Summary)']) for (const red of ['Route Execute By Platform', 'Apply Meta Change', 'Apply Change', 'Apply TikTok Change']) assert(!reach(ai).has(red), ai + ' reaches ' + red);
const metaPosts = w.nodes.filter((n) => n.type.includes('httpRequest') && /graph\.facebook\.com/.test(n.parameters.url ?? '') && n.parameters.method === 'POST').map((n) => n.name).sort();
assert.deepEqual(metaPosts, ['Apply Meta Change', 'Validate With Meta']);
for (const n of ['Meta Analysis Agent', 'Meta Chat Summary']) assert(!/mutate|execution_options/.test(JSON.stringify(node(n).parameters)), n + ' must not carry a write body');

// --- config ---
const CFG = Object.fromEntries(node('Workflow Config').parameters.assignments.assignments.map((a) => [a.name, a.value]));
assert.equal(CFG.meta_analysis_min_days, 3);

// --- expression harness: render "={{ ... }}" templates and evaluate single expressions with fake data ---
const mk = (data, json, cfg = {}) => {
  data = { 'Workflow Config': [{ ...CFG, ...cfg }], ...data };
  const $ = (n) => { const a = (data[n] || []).map((j) => ({ json: j })); return { first: () => a[0], all: () => a, item: a[0] }; };
  const now = { toFormat: () => '2026-12-07' };
  return (src) => {
    const body = String(src).replace(/^=/, '');
    const f = (e) => new Function('$', '$json', '$now', 'return (' + e + ')')($, json, now);
    if (!/^=/.test(src)) return body;
    if (/^\{\{[\s\S]*\}\}$/.test(body) && body.indexOf('}}') === body.length - 2) return f(body.slice(2, -2));
    return body.replace(/\{\{([\s\S]*?)\}\}(?!\})/g, (_, e) => { const v = f(e); return typeof v === 'string' ? v : v === undefined ? '' : String(v); });
  };
};
const cand = (id, extra = {}) => ({ candidate_id: id, action: 'meta_set_adset_budget', level: 'adset', target_id: id.split('-')[1], target_name: 'ชุด' + id, campaign_id: '10', campaign_name: 'C10', before_amount: 1000, proposed_amount: 1200, change_pct: 20, why: 'ผลดี', metrics: { spend: 5000, results: 50, cpa: 100 }, previous_7_days: { spend: 4000, results: 30 }, evidence: [{ label: 'ใช้ไป', value: '฿5,000' }], ...extra });
const bc = { platform: 'meta', account_id: '1', from: '2026-11-28', to: '2026-12-04', prev_from: '2026-11-21', prev_to: '2026-11-27', target: 'CPA เป้า ฿150', account_totals: { spend: 9000, results: 70, days_with_spend: 7 }, candidates: [cand('budget-1-up')], protected: [{ level: 'adset', target_id: '9', target_name: 'ใหม่', reason: 'อยู่ในช่วง Learning (10 ผลลัพธ์)' }] };

// --- Enough-data gate ---
const gateExpr = node('Meta Enough Data?').parameters.conditions.conditions[0].leftValue;
const gate = (json, cfg) => mk({}, json, cfg)(gateExpr);
assert.equal(gate(bc), true);
assert.equal(gate({ ...bc, candidates: [] }), false, 'no candidates -> skip AI');
assert.equal(gate({ ...bc, account_totals: { spend: 0, days_with_spend: 7 } }), false, 'no spend -> skip AI');
assert.equal(gate({ ...bc, account_totals: { spend: 900, days_with_spend: 2 } }), false, 'too few days -> skip AI');
assert.equal(gate({ ...bc, account_totals: { spend: 900, days_with_spend: 2 } }, { meta_analysis_min_days: 2 }), true);
assert.equal(typeof gate({ ...bc, account_totals: undefined }), 'boolean', 'strict boolean even with missing totals');
assert.equal(node('Meta Enough Data?').parameters.conditions.options.typeValidation, 'strict');

// --- analysis prompt: only input data, no evidence duplication, protected items present ---
const ap = mk({}, bc)(node('Meta Analysis Agent').parameters.text);
for (const k of ['CPA เป้า ฿150', 'budget-1-up', 'previous_7_days', 'อยู่ในช่วง Learning']) assert(ap.includes(k), 'analysis prompt missing ' + k);
assert(!ap.includes('"evidence"'), 'evidence rows are duplicates of metrics');
const sysA = node('Meta Analysis Agent').parameters.options.systemMessage;
for (const k of ['ห้ามแต่งตัวเลข', 'ไม่ได้เสนอการเปลี่ยนแปลง', 'ห้ามแตะ']) assert(sysA.includes(k), 'analysis system prompt missing ' + k);
assert.equal(node('Meta Analysis Agent').parameters.hasOutputParser, true);
const sch = JSON.parse(node('Meta Analysis JSON Schema').parameters.inputSchema);
assert.deepEqual(sch.required, ['summary', 'findings']);
assert(!JSON.stringify(sch).match(/proposed_amount|proposals/), 'analysis schema must not carry proposals');

// --- optimization prompt: candidates from Meta Build Candidates + analysis by node name, in round 1 AND in a round-2 review item ---
const analysis = { output: { summary: 'ชุดโฆษณาดี', findings: [{ kind: 'opportunity', level: 'adset', target_name: 'ชุดbudget-1-up', title: 'CPA ต่ำกว่าเป้า', metric: 'CPA', value: '฿100', candidate_id: 'budget-1-up' }] } };
const D = { 'Meta Build Candidates': [bc], 'Meta Analysis Agent': [analysis] };
const optText = node('Meta Optimization Agent').parameters.text;
const r1 = mk(D, analysis)(optText);
assert(r1.includes('CPA ต่ำกว่าเป้า') && r1.includes('budget-1-up') && r1.includes('ไม่มี (รอบแรก)'));
const review = { candidate_id: 'budget-1-up', revision_notes: 'แก้ reason', decision: 'revise' };
const r2 = mk(D, review)(optText);
assert(r2.includes('CPA ต่ำกว่าเป้า'), 'round 2 must still see the analysis');
assert(r2.includes('"candidate_id": "budget-1-up"') && r2.includes('แก้ reason'));
assert(!optText.includes('$json.output') && !optText.includes('$json.candidates'), 'must not read analysis/candidates from $json');
assert(node('Meta Optimization Agent').parameters.options.systemMessage.includes('ยึด metrics'), 'optimization prompt: metrics win over analysis');

// --- Chat Summary: line 2 is exact text from code, no extra numbers; card fallback ---
const attach = (extra = {}) => ({ ...cand('budget-1-up'), change_type: 'meta_set_adset_budget', target_label: 'ad set "ชุด"', confidence: 88, why: 'ตัวเลขตรง', reason: 'เหตุผลเดิมจาก AI', expected_impact: 'x', risk: 'low', ...extra });
const sumText = (p) => mk({ 'Attach Meta Review': [p] }, {})(node('Meta Chat Summary').parameters.text);
let t = sumText(attach());
assert(t.includes('บรรทัด 2 (ใช้ข้อความนี้ตามตัวอักษร): งบ ฿1,000 → ฿1,200/วัน (+20%) ·'), t);
assert(sumText(attach({ before_amount: 2000, proposed_amount: 1600, change_pct: -20 })).includes('งบ ฿2,000 → ฿1,600/วัน (-20%)'));
assert(sumText(attach({ level: 'campaign', target_name: 'แคมเปญ A' })).includes('งบแคมเปญ "แคมเปญ A" ฿1,000 → ฿1,200/วัน (+20%)'));
assert(sumText(attach({ change_type: 'meta_pause_adset', target_name: 'ชุดX', before_amount: 0, proposed_amount: 0, change_pct: 0 })).includes('หยุด ad set "ชุดX" (กลับมาเปิดได้)'));
assert(t.includes('Manager มั่นใจ 88%') && t.includes('ตัวเลขตรง') && t.includes('"cpa":100'));
assert(/ห้ามแต่งตัวเลขเพิ่ม/.test(t));
const sm = node('Meta Chat Summary');
assert.equal(sm.onError, 'continueRegularOutput', 'LLM failure must not stop the card');
assert.equal(sm.type, node('Chat Summary').type);
assert.equal(node('GPT-6 Luna (Meta Chat Summary)').parameters.model.value, node('GPT-6 Luna (Chat Summary)').parameters.model.value);
// card: uses the summary text, falls back to the original reason when the LLM output is missing / empty / errored
const body = (json, p = attach()) => JSON.parse(mk({ 'Attach Meta Review': [p] }, json)(node('Create Meta Approval Card').parameters.jsonBody));
assert.equal(body({ text: 'บรรทัด1\nบรรทัด2\nบรรทัด3' }).reason, 'บรรทัด1\nบรรทัด2\nบรรทัด3');
for (const bad of [{}, { text: '' }, { text: '  \n ' }, { error: 'LLM down' }, { text: null }]) assert.equal(body(bad).reason, 'เหตุผลเดิมจาก AI', JSON.stringify(bad));
const b = body({ text: 'x' });
assert.deepEqual([b.platform, b.type, b.target_id, b.proposed.amount, b.before.amount, b.source], ['meta', 'meta_set_adset_budget', '1', 1200, 1000, 'ai'], 'card numbers still come from Attach Meta Review, not from the LLM');
assert.equal(b.evidence.length, 1);
assert(JSON.stringify(node('Create Meta Approval Card').parameters).includes("$('Attach Meta Review').item.json"));
assert(!JSON.stringify(node('Create Meta Approval Card').parameters).includes("$('Meta Chat Summary')"));
assert.equal(node('Create Meta Approval Card').onError, 'continueRegularOutput');

// --- layout ---
for (const n of w.nodes.filter((x) => x.type.endsWith('stickyNote'))) assert([2, 3, 4, 5, 6].includes(n.parameters.color) || n.parameters.color == null, n.name);
const inBox = (n, note) => { const [x, y] = node(n).position, s = node(note); return x >= s.position[0] && x <= s.position[0] + s.parameters.width && y >= s.position[1] && y <= s.position[1] + s.parameters.height; };
for (const n of ['Meta Enough Data?']) assert(inBox(n, 'Note 2 Meta Rules'), n + ' outside Note 2 Meta Rules');
for (const n of ['Meta Analysis Agent', 'GPT-6.1 Sol (Meta Analysis)', 'Meta Analysis JSON Schema', 'JSON Fixer (Meta Analysis)']) assert(inBox(n, 'Note 2 Meta AI'), n + ' outside Note 2 Meta AI');
for (const n of ['Meta Chat Summary', 'GPT-6 Luna (Meta Chat Summary)', 'Create Meta Approval Card', 'Validate With Meta']) assert(inBox(n, 'Note 3 Meta'), n + ' outside Note 3 Meta');
assert.equal(node('Meta Analysis Agent').position[0], node('Analysis Agent').position[0]);
assert.equal(node('Meta Enough Data?').position[0], node('Enough Data?').position[0]);
assert.equal(node('Meta Chat Summary').position[0], node('Chat Summary').position[0]);
assert.equal(node('Create Meta Approval Card').position[0], node('Create Approval Card').position[0]);
const Y = node('Meta Optimization Agent').position[1];
for (const n of ['Meta Enough Data?', 'Meta Analysis Agent', 'Meta Chat Summary']) assert.equal(node(n).position[1], Y);
for (const n of ['GPT-6.1 Sol (Meta Analysis)', 'Meta Analysis JSON Schema', 'JSON Fixer (Meta Analysis)']) assert(node(n).position[1] > node('Meta Analysis Agent').position[1], n + ' under the agent');
assert(node('GPT-6 Luna (Meta Chat Summary)').position[1] > node('Meta Chat Summary').position[1]);
assert.equal(node('GPT-6 Luna (Meta Chat Summary)').position[0], node('Meta Chat Summary').position[0]);
const order = ['Meta Build Candidates', 'Meta Enough Data?', 'Meta Analysis Agent', 'Meta Optimization Agent', 'Meta Validate Proposals', 'Meta Proposal Valid?', 'Meta Manager Agent', 'Attach Meta Review', 'Meta Review Decision', 'Validate With Meta', 'Meta Chat Summary', 'Create Meta Approval Card'];
for (let i = 1; i < order.length; i++) assert(node(order[i - 1]).position[0] < node(order[i]).position[0], order[i - 1] + ' -> ' + order[i] + ' must go left to right');
// Google / TikTok rows did not move
for (const [a, x] of [['Analysis Agent', 6200], ['Enough Data?', 5780], ['Chat Summary', 9380], ['Create Approval Card', 9600], ['Optimization Agent', 6600]]) assert.equal(node(a).position[0], x, a + ' moved');
// no overlaps inside the Meta band (same row closer than 120px, or identical position)
const band = w.nodes.filter((n) => !n.type.endsWith('stickyNote') && n.position[1] >= 1060 && n.position[1] <= 1820 && n.position[0] >= 4880 && n.position[0] <= 9980);
for (let i = 0; i < band.length; i++) for (let j = i + 1; j < band.length; j++) { const a = band[i], c = band[j]; if (a.position[1] === c.position[1]) assert(Math.abs(a.position[0] - c.position[0]) >= 120, 'overlap ' + a.name + ' / ' + c.name); }
const seen = new Set();
for (const n of w.nodes) { const k = n.position.join(','); assert(!seen.has(k), 'two nodes at ' + k + ' (' + n.name + ')'); seen.add(k); }
// Meta stickies stay clear of the TikTok stickies and the section below
const mn = ['Note 2 Meta Rules', 'Note 2 Meta AI', 'Note 3 Meta'].map(node), tn = node('Note 2 TikTok AI');
for (const s of mn) assert(s.position[1] + s.parameters.height <= tn.position[1], s.name + ' overlaps TikTok row');
assert(node('Note 2 Meta AI').position[0] + node('Note 2 Meta AI').parameters.width <= node('Note 3 Meta').position[0]);
assert(/Analysis/.test(node('Note 2 Meta AI').parameters.content) && /Chat Summary/.test(node('Note 3 Meta').parameters.content) && /Meta Enough Data\?/.test(node('Note 2 Meta Rules').parameters.content));
console.log('PASS v6 Meta AI checks,', w.nodes.length, 'nodes');
