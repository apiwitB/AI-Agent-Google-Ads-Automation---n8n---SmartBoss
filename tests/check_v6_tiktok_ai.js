// Offline checks of the v6 TikTok AI steps (scripts/v6_tiktok_ai.js): TikTok Analysis Agent (+ Enough Data? gate), TikTok Manager Agent
// (approve / send back / reject, revision limit, hard checks), TikTok Chat Summary (line 2 from code, card fallback).
// Wiring, AI vs red zone, inputs <= 3, layout inside the TikTok stickies, Code nodes / expressions with fake data. No network.
// Run: node scripts/build_v6.js && node tests/check_v6_tiktok_ai.js [workflows/smartboss-ads-agent-v6.json]
const fs = require('fs'), path = require('path'), assert = require('assert');
const w = JSON.parse(fs.readFileSync(process.argv[2] || path.join(__dirname, '../workflows/smartboss-ads-agent-v6.json'), 'utf8'));
const node = (n) => { const x = w.nodes.find((y) => y.name === n); assert(x, 'missing node ' + n); return x; };
const out = (n, type = 'main') => (w.connections[n]?.[type] ?? []).map((o) => (o ?? []).map((x) => x.node));
const incoming = (n, type = 'main') => Object.entries(w.connections).flatMap(([s, o]) => (o[type] ?? []).flatMap((b, i) => (b ?? []).filter((x) => x.node === n).map(() => s + '[' + i + ']')));

// --- wiring ---
const NEW = ['TikTok Enough Data?', 'TikTok Analysis Agent', 'GPT-6.1 Sol (TikTok Analysis)', 'TikTok Analysis JSON Schema', 'JSON Fixer (TikTok Analysis)',
  'TikTok Manager Agent', 'GPT-6 Astra (TikTok Manager)', 'get_past_proposals (TikTok)', 'TikTok Review JSON Schema', 'JSON Fixer (TikTok Manager)',
  'Attach TikTok Review', 'TikTok Review Decision', 'Log TikTok Manager Rejected', 'TikTok Chat Summary', 'GPT-6 Luna (TikTok Chat Summary)'];
for (const n of NEW) node(n);
// analysis
assert.deepEqual(out('TikTok Build Candidates'), [['TikTok Enough Data?']], 'candidates must go through the gate');
assert.deepEqual(out('TikTok Enough Data?'), [['TikTok Analysis Agent']], 'false branch must not call any AI');
assert.deepEqual(out('TikTok Analysis Agent'), [['TikTok Optimization Agent']]);
assert.deepEqual(incoming('TikTok Optimization Agent').sort(), ['TikTok Analysis Agent[0]', 'TikTok Review Decision[1]']);
assert.deepEqual(out('GPT-6.1 Sol (TikTok Analysis)', 'ai_languageModel'), [['TikTok Analysis Agent']]);
assert.deepEqual(out('TikTok Analysis JSON Schema', 'ai_outputParser'), [['TikTok Analysis Agent']]);
assert.deepEqual(out('JSON Fixer (TikTok Analysis)', 'ai_languageModel'), [['TikTok Analysis JSON Schema']]);
// manager
assert.deepEqual(out('TikTok Optimization Agent'), [['TikTok Validate Proposals']]);
assert.deepEqual(out('TikTok Proposal Valid?'), [['TikTok Manager Agent'], ['Log TikTok Invalid Proposal']], 'valid? true must go to the manager');
assert.deepEqual(incoming('TikTok Read Live Before Card'), ['TikTok Review Decision[0]'], 'no bypass around the manager');
assert.deepEqual(out('TikTok Manager Agent'), [['Attach TikTok Review']]);
assert.deepEqual(out('Attach TikTok Review'), [['TikTok Review Decision']]);
assert.deepEqual(out('TikTok Review Decision'), [['TikTok Read Live Before Card'], ['TikTok Optimization Agent'], ['Log TikTok Manager Rejected']]);
assert.deepEqual(node('TikTok Review Decision').parameters.rules.values.map((r) => r.outputKey), ['pass', 'send_back', 'reject']);
assert.deepEqual(out('GPT-6 Astra (TikTok Manager)', 'ai_languageModel'), [['TikTok Manager Agent']]);
assert.deepEqual(out('get_past_proposals (TikTok)', 'ai_tool'), [['TikTok Manager Agent']]);
assert.deepEqual(out('TikTok Review JSON Schema', 'ai_outputParser'), [['TikTok Manager Agent']]);
assert.deepEqual(out('JSON Fixer (TikTok Manager)', 'ai_languageModel'), [['TikTok Review JSON Schema']]);
// chat summary
assert.deepEqual(out('TikTok Still Valid Before Card?'), [['TikTok Chat Summary'], ['Log TikTok Stale Before Card']], 'summary only on the live-ok output');
assert.deepEqual(out('TikTok Chat Summary'), [['Create TikTok Approval Card']]);
assert.deepEqual(incoming('Create TikTok Approval Card'), ['TikTok Chat Summary[0]']);
assert.deepEqual(out('GPT-6 Luna (TikTok Chat Summary)', 'ai_languageModel'), [['TikTok Chat Summary']]);
// only the manager has a tool, and it is the GET-only past-proposals tool
const toolsOf = (a) => Object.entries(w.connections).filter(([, o]) => (o.ai_tool ?? []).some((b) => b.some((x) => x.node === a))).map(([s]) => s);
assert.deepEqual(toolsOf('TikTok Manager Agent'), ['get_past_proposals (TikTok)']);
for (const a of ['TikTok Analysis Agent', 'TikTok Optimization Agent', 'TikTok Chat Summary']) assert.deepEqual(toolsOf(a), [], a + ' must have no tools');
const tool = node('get_past_proposals (TikTok)').parameters;
assert.equal(tool.method, 'GET');
assert.deepEqual(tool.queryParameters.parameters.find((p) => p.name === 'platform').value, 'tiktok');
assert(/tiktok_advertiser_id/.test(tool.queryParameters.parameters.find((p) => p.name === 'customer_id').value));
assert(!/tiktok_api_base|business-api\.tiktok/.test(tool.url), 'manager tool talks to Smartboss, not TikTok');
// <= 3 main inputs everywhere
const inputs = new Map();
for (const [, o] of Object.entries(w.connections)) for (const b of o.main ?? []) for (const x of b ?? []) inputs.set(x.node, (inputs.get(x.node) ?? 0) + 1);
for (const [n, c] of inputs) if (n !== 'Workflow Config') assert(c <= 3, n + ' has ' + c + ' main inputs');

// --- AI never reaches the red zone ---
const edges = new Map();
for (const [s, o] of Object.entries(w.connections)) for (const bs of Object.values(o)) for (const b of bs) for (const x of b ?? []) (edges.get(s) ?? edges.set(s, []).get(s)).push(x.node);
const reach = (from) => { const seen = new Set([from]), q = [from]; while (q.length) for (const n of edges.get(q.shift()) ?? []) if (!seen.has(n)) { seen.add(n); q.push(n); } return seen; };
const RED = ['Route Execute By Platform', 'Apply TikTok Change', 'Apply Meta Change', 'Apply Change', 'TikTok Read Current Value', 'Claim Proposal', 'Kill Switch Off?'];
const tiktokAI = w.nodes.filter((n) => n.type.includes('langchain') && /TikTok/.test(n.name)).map((n) => n.name).concat(['get_past_proposals (TikTok)', 'TikTok Enough Data?', 'Attach TikTok Review', 'TikTok Review Decision']);
for (const ai of tiktokAI) for (const r of RED) assert(!reach(ai).has(r), ai + ' reaches ' + r);
assert.deepEqual(w.nodes.filter((n) => n.type.includes('httpRequest') && /tiktok_api_base/.test(n.parameters.url ?? '') && n.parameters.method === 'POST').map((n) => n.name), ['Apply TikTok Change']);

// --- config ---
const CFG = Object.fromEntries(node('Workflow Config').parameters.assignments.assignments.map((a) => [a.name, a.value]));
assert.equal(CFG.tiktok_manager_max_revisions, 1);
assert.equal(CFG.tiktok_analysis_min_days, 3);

// --- layout: inside the TikTok stickies, Google x mirrored, sub-nodes under agents, no overlaps, nothing else moved in ---
const box = (b) => { const n = node(b); return [n.position[0], n.position[1], n.position[0] + n.parameters.width, n.position[1] + n.parameters.height]; };
const inBox = (n, b) => { const [x, y] = node(n).position, [x0, y0, x1, y1] = box(b); return x >= x0 && x + 100 <= x1 && y >= y0 && y + 80 <= y1; };
assert(inBox('TikTok Enough Data?', 'Note 2 TikTok Rules'));
for (const n of ['TikTok Analysis Agent', 'GPT-6.1 Sol (TikTok Analysis)', 'TikTok Analysis JSON Schema', 'JSON Fixer (TikTok Analysis)', 'TikTok Validate Proposals', 'TikTok Proposal Valid?', 'Log TikTok Invalid Proposal',
  'TikTok Manager Agent', 'GPT-6 Astra (TikTok Manager)', 'get_past_proposals (TikTok)', 'TikTok Review JSON Schema', 'JSON Fixer (TikTok Manager)', 'Attach TikTok Review', 'TikTok Review Decision']) assert(inBox(n, 'Note 2 TikTok AI'), n + ' outside Note 2 TikTok AI');
for (const n of ['Log TikTok Manager Rejected', 'TikTok Read Live Before Card', 'TikTok Check Live Before Card', 'TikTok Still Valid Before Card?', 'TikTok Chat Summary', 'GPT-6 Luna (TikTok Chat Summary)', 'Create TikTok Approval Card', 'Log TikTok Stale Before Card']) assert(inBox(n, 'Note 3 TikTok'), n + ' outside Note 3 TikTok');
for (const [t, g] of [['TikTok Enough Data?', 'Enough Data?'], ['TikTok Analysis Agent', 'Analysis Agent'], ['TikTok Optimization Agent', 'Optimization Agent'], ['TikTok Manager Agent', 'Manager Agent'], ['Attach TikTok Review', 'Attach Review']]) assert.equal(node(t).position[0], node(g).position[0], t + ' x mirrors ' + g);
const Y = node('TikTok Optimization Agent').position[1];
for (const n of ['TikTok Enough Data?', 'TikTok Analysis Agent', 'TikTok Validate Proposals', 'TikTok Proposal Valid?', 'TikTok Manager Agent', 'Attach TikTok Review', 'TikTok Review Decision', 'TikTok Read Live Before Card', 'TikTok Check Live Before Card', 'TikTok Still Valid Before Card?', 'TikTok Chat Summary', 'Create TikTok Approval Card']) assert.equal(node(n).position[1], Y, n + ' on the TikTok row');
const order = ['TikTok Build Candidates', 'TikTok Enough Data?', 'TikTok Analysis Agent', 'TikTok Optimization Agent', 'TikTok Validate Proposals', 'TikTok Proposal Valid?', 'TikTok Manager Agent', 'Attach TikTok Review', 'TikTok Review Decision', 'TikTok Read Live Before Card', 'TikTok Check Live Before Card', 'TikTok Still Valid Before Card?', 'TikTok Chat Summary', 'Create TikTok Approval Card'];
for (let i = 1; i < order.length; i++) assert(node(order[i - 1]).position[0] < node(order[i]).position[0], order[i - 1] + ' -> ' + order[i] + ' must go left to right');
for (const [sub, a] of [['GPT-6.1 Sol (TikTok Analysis)', 'TikTok Analysis Agent'], ['TikTok Analysis JSON Schema', 'TikTok Analysis Agent'], ['JSON Fixer (TikTok Analysis)', 'TikTok Analysis JSON Schema'], ['GPT-6 Astra (TikTok Manager)', 'TikTok Manager Agent'], ['get_past_proposals (TikTok)', 'TikTok Manager Agent'], ['TikTok Review JSON Schema', 'TikTok Manager Agent'], ['JSON Fixer (TikTok Manager)', 'TikTok Review JSON Schema'], ['GPT-6 Luna (TikTok Chat Summary)', 'TikTok Chat Summary']]) assert(node(sub).position[1] > node(a).position[1], sub + ' must sit under ' + a);
const real = w.nodes.filter((n) => !n.type.endsWith('stickyNote'));
for (const a of real) for (const b of real) if (a !== b && /TikTok/.test(a.name)) assert(Math.abs(a.position[0] - b.position[0]) >= 100 || Math.abs(a.position[1] - b.position[1]) >= 100, a.name + ' overlaps ' + b.name);
// no Google / Meta node was moved into the TikTok band, and the TikTok band stays under the Meta band
const ttNotes = ['Note 1 TikTok', 'Note 2 TikTok Rules', 'Note 2 TikTok AI', 'Note 3 TikTok'];
for (const n of real.filter((x) => !/TikTok/.test(x.name))) for (const b of ttNotes) { const [x, y] = n.position, [x0, y0, x1, y1] = box(b); assert(!(x >= x0 && x < x1 && y >= y0 && y < y1), n.name + ' is inside ' + b); }
const metaBottom = Math.max(...['Note 1 Meta', 'Note 2 Meta Rules', 'Note 2 Meta AI', 'Note 3 Meta'].map((n) => box(n)[3]));
for (const b of ttNotes) assert(node(b).position[1] >= metaBottom, b + ' must stay under the Meta band');
for (const b of ttNotes) assert([2, 3, 4, 5, 6].includes(node(b).parameters.color), b + ' color');
assert.equal(node('Note 2 TikTok AI').parameters.color, 6, 'AI note is purple');
assert(/Analysis/.test(node('Note 2 TikTok AI').parameters.content) && /Manager/.test(node('Note 2 TikTok AI').parameters.content) && /Chat Summary/.test(node('Note 3 TikTok').parameters.content));
const seen = new Set();
for (const n of w.nodes) { const k = n.position.join(','); assert(!seen.has(k), 'two nodes at ' + k + ' (' + n.name + ')'); seen.add(k); }
for (const n of ['Attach TikTok Review', 'get_past_proposals (TikTok)']) assert(node(n).notes, n + ' needs notes');

// --- expression harness: render "={{ ... }}" templates / single expressions with fake data ---
const mk = (data, json, cfg = {}) => {
  data = { 'Workflow Config': [{ ...CFG, tiktok_advertiser_id: '7000', ...cfg }], ...data };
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
// --- code harness ---
class DT { constructor(t) { this.t = t; } static fromISO(s) { return new DT(Date.parse(s + (s.length === 10 ? 'T00:00:00Z' : ''))); }
  setZone() { return this; } startOf() { return DT.fromISO(this.toISODate()); } minus({ days }) { return new DT(this.t - days * 864e5); } plus({ days }) { return new DT(this.t + days * 864e5); }
  toISODate() { return new Date(this.t).toISOString().slice(0, 10); } diff(o) { return { days: (this.t - o.t) / 864e5 }; } }
const run = (name, { data = {}, input = [], runIndex = 0, cfg = {}, sd = {}, now = '2026-12-20T05:00:00Z' } = {}) => {
  data = { 'Workflow Config': [{ ...CFG, tiktok_advertiser_id: '7000', ...cfg }], ...data };
  const $ = (n) => { const a = (data[n] || []).map((json) => ({ json })); return { first: () => a[0], all: () => a, item: a[0] }; };
  return new Function('$', '$input', '$json', '$runIndex', '$now', 'DateTime', '$getWorkflowStaticData', node(name).parameters.jsCode)($, { all: () => input.map((json) => ({ json })), first: () => ({ json: input[0] }) }, input[0], runIndex, new DT(Date.parse(now)), DT, () => sd);
};
const ok = (list) => ({ code: 0, message: 'OK', data: { list, page_info: { page: 1, total_page: 1 } } });

// Build Candidates now also emits per-campaign / per-ad-group KPI for the analysis (same fake account idea as check_v6_tiktok)
const day = (d) => '2026-12-' + String(d).padStart(2, '0');
const rp = (ag, camp, d, spend, res, val = 0) => ({ dimensions: { adgroup_id: ag, stat_time_day: day(d) + ' 00:00:00' }, metrics: { campaign_id: camp, campaign_name: 'C' + camp, adgroup_name: 'G' + ag, spend: String(spend), impressions: '1000', clicks: '30', reach: '800', frequency: '1.25', conversion: String(res), total_complete_payment_rate: String(val) } });
const rows = [];
for (let d = 11; d <= 17; d++) { rows.push(rp('1', '10', d, 300, 3, 1500)); rows.push(rp('2', '10', d, 200, 0)); }
for (let d = 4; d <= 10; d++) { rows.push(rp('1', '10', d, 250, 8, 1000)); rows.push(rp('2', '10', d, 10, 8, 10)); }
const G = (id, extra = {}) => ({ adgroup_id: id, adgroup_name: 'G' + id, advertiser_id: '7000', campaign_id: '10', operation_status: 'ENABLE', secondary_status: 'ADGROUP_STATUS_DELIVERY_OK', budget_mode: 'BUDGET_MODE_DAY', budget: 1000, create_time: '2026-10-01 03:00:00', modify_time: '2026-11-01 03:00:00', ...extra });
const bcOut = run('TikTok Build Candidates', { data: { 'TikTok Fetch Campaigns': [ok([{ campaign_id: '10', campaign_name: 'Pool Villa', advertiser_id: '7000', operation_status: 'ENABLE', budget_mode: 'BUDGET_MODE_INFINITE', budget: 0 }])], 'TikTok Fetch Ad Groups': [ok([G('1'), G('2', { budget: 500 })])], 'TikTok Fetch Report 30 Days': [ok(rows)] } })[0].json;
assert.deepEqual(bcOut.candidates.map((c) => c.candidate_id).sort(), ['budget-1-up', 'pause-2']);
assert.deepEqual([bcOut.account_totals.spend, bcOut.account_totals_prev.spend], [3500, 1820]);
assert.deepEqual([bcOut.campaigns_kpi.length, bcOut.campaigns_kpi[0].campaign_name, bcOut.campaigns_kpi[0].adgroups_live, bcOut.campaigns_kpi[0].current.spend, bcOut.campaigns_kpi[0].previous_7_days.results], [1, 'Pool Villa', 2, 3500, 112]);
assert.deepEqual(bcOut.adgroups_kpi.map((a) => [a.adgroup_id, a.current.spend, a.previous_7_days.spend, a.daily_budget]), [['1', 2100, 1750, 1000], ['2', 1400, 70, 500]]);

// Enough-data gate
const gateExpr = node('TikTok Enough Data?').parameters.conditions.conditions[0].leftValue;
const gate = (json, cfg) => mk({}, json, cfg)(gateExpr);
assert.equal(gate(bcOut), true);
assert.equal(gate({ ...bcOut, candidates: [] }), false, 'no candidates -> skip AI');
assert.equal(gate({ ...bcOut, account_totals: { spend: 0, days_with_spend: 7 } }), false, 'no spend -> skip AI');
assert.equal(gate({ ...bcOut, account_totals: { spend: 900, days_with_spend: 2 } }), false, 'too few days -> skip AI');
assert.equal(gate({ ...bcOut, account_totals: { spend: 900, days_with_spend: 2 } }, { tiktok_analysis_min_days: 2 }), true);
assert.equal(typeof gate({ ...bcOut, account_totals: undefined }), 'boolean');
assert.equal(node('TikTok Enough Data?').parameters.conditions.options.typeValidation, 'strict');

// analysis prompt + schema
const ap = mk({}, bcOut)(node('TikTok Analysis Agent').parameters.text);
for (const k of ['budget-1-up', 'previous_7_days', 'Pool Villa', '"adgroup_id": "2"', '"spend": 1820']) assert(ap.includes(k), 'analysis prompt missing ' + k);
assert(!ap.includes('"evidence"'), 'evidence rows are duplicates of metrics');
const sysA = node('TikTok Analysis Agent').parameters.options.systemMessage;
for (const k of ['ห้ามแต่งตัวเลข', 'ไม่ได้เสนอการเปลี่ยนแปลง', 'ห้ามแตะ', 'Learning']) assert(sysA.includes(k), 'analysis system prompt missing ' + k);
const sch = JSON.parse(node('TikTok Analysis JSON Schema').parameters.inputSchema);
assert.deepEqual(sch.required, ['summary', 'findings']);
assert.deepEqual(sch.properties.findings.items.properties.level.enum, ['account', 'campaign', 'adgroup']);
assert(!/proposed_amount|proposals/.test(JSON.stringify(sch)), 'analysis schema must not carry proposals');
assert.equal(node('JSON Fixer (TikTok Analysis)').parameters.options.temperature, 0);

// optimization prompt: analysis by node name + candidates from Build Candidates, round 1 and round 2
const analysis = { output: { summary: 'G1 ROAS ดี', findings: [{ kind: 'opportunity', level: 'adgroup', target_name: 'G1', title: 'ROAS สูงกว่าเป้า', metric: 'ROAS', value: '5 เท่า', candidate_id: 'budget-1-up' }] } };
const D = { 'TikTok Build Candidates': [bcOut], 'TikTok Analysis Agent': [analysis] };
const optText = node('TikTok Optimization Agent').parameters.text;
const o1 = mk(D, analysis)(optText);
assert(o1.includes('ROAS สูงกว่าเป้า') && o1.includes('budget-1-up') && o1.includes('pause-2') && o1.includes('ไม่มี (รอบแรก)') && o1.includes('บัญชี TikTok Ads 7000'));
const o2 = mk(D, { candidate_id: 'pause-2', revision_notes: 'reason แต่งตัวเลข', decision: 'revise' })(optText);
assert(o2.includes('ROAS สูงกว่าเป้า'), 'round 2 must still see the analysis');
assert(o2.includes('"candidate_id": "pause-2"') && !o2.includes('tiktok_set_adgroup_budget'), 'round 2 sees only the sent-back candidate');
assert(o2.includes('reason แต่งตัวเลข') && o2.includes('บัญชี TikTok Ads 7000'));
assert(!/\$json\.(output|candidates|account_id|account_totals|protected)/.test(optText), 'must not read analysis/candidates from $json');
const sysO = node('TikTok Optimization Agent').parameters.options.systemMessage;
assert(sysO.includes('ยึด metrics') && sysO.includes('ข้อติจาก Manager') && sysO.includes('candidate_id'));

// Validate Proposals: one output item per sent-back proposal (round 2) is merged
const pick = (id) => ({ output: { proposals: [{ candidate_id: id, reason: 'r', expected_impact: 'x', risk: 'low', proposed_amount: 99999 }] } });
const vp = run('TikTok Validate Proposals', { input: [pick('budget-1-up'), pick('pause-2')], data: { 'TikTok Build Candidates': [bcOut] } }).map((x) => x.json);
assert.deepEqual(vp.map((x) => [x.candidate_id, x.valid, x.proposed_amount]), [['budget-1-up', true, 1200], ['pause-2', true, 0]]);

// manager prompt
const sysM = node('TikTok Manager Agent').parameters.options.systemMessage;
for (const k of ['validate-only', 'Learning', 'ห้ามแต่งตัวเลข', 'ห้ามแก้ตัวเลข', 'ad group สุดท้าย', 'ขัดกัน', 'get_past_proposals (TikTok)']) assert(sysM.includes(k), 'manager prompt missing ' + k);
const mp = mk({ ...D, 'TikTok Validate Proposals': vp }, vp[0])(node('TikTok Manager Agent').parameters.text);
assert(mp.includes('"candidate_id": "budget-1-up"') && mp.includes('"pause-2"') && mp.includes('Pool Villa') && mp.includes('"spend": 2100'), 'manager sees proposal, source candidate, other proposals and campaign KPI');

// Attach TikTok Review
const prop = (id, extra = {}) => ({ ...vp[0], candidate_id: id, valid: true, ...extra });
const rv = (verdict, extra = {}) => ({ output: { verdict, confidence: 90, scores: { data_quality: 90, evidence_support: 90, change_risk: 90, past_similarity: 50 }, why: 'ตัวเลขตรง', revision_notes: '', ...extra } });
const A = (props, revs, runIndex = 0, cfg) => run('Attach TikTok Review', { input: revs, data: { 'TikTok Proposal Valid?': props }, runIndex, cfg }).map((x) => x.json);
let r = A([prop('a')], [rv('approve')]);
assert.deepEqual([r[0].decision, r[0].verdict, r[0].proposed_amount, r[0].before_amount, r[0].target_id], ['pass', 'approve', 1200, 1000, '1'], 'numbers stay from code');
assert.equal(r[0].evidence.at(-1).label, 'Manager AI'); assert.equal(r[0].evidence.length, vp[0].evidence.length + 1);
assert.equal(A([prop('a')], [rv('approve', { confidence: 250 })])[0].confidence, 100);
r = A([prop('a')], [rv('reject', { why: 'ตัวเลขผิด' })]);
assert.deepEqual([r[0].decision, /ตัวเลขผิด/.test(r[0].reject_reason)], ['reject', true]);
assert(!r[0].evidence.some((e) => e.label === 'Manager AI'));
// revise: round 0 -> send back; round 1 (limit 1) -> reject, never loops again
r = A([prop('a')], [rv('revise', { revision_notes: 'ใช้ ROAS 5' })], 0);
assert.deepEqual([r[0].decision, r[0].revision_notes, r[0].revision_round], ['revise', 'ใช้ ROAS 5', 0]);
r = A([prop('a')], [rv('revise', { revision_notes: 'ยังผิด' })], 1);
assert.equal(r[0].decision, 'reject'); assert(/ครบ 1 รอบ/.test(r[0].reject_reason));
assert.equal(A([prop('a')], [rv('revise')], 0, { tiktok_manager_max_revisions: 0 })[0].decision, 'reject');
assert.equal(A([prop('a')], [rv('revise')], 1, { tiktok_manager_max_revisions: 2 })[0].decision, 'revise');
assert.equal(A([prop('a')], [rv('revise')], 2, { tiktok_manager_max_revisions: 2 })[0].decision, 'reject');
assert.equal(A([prop('a')], [rv('revise')], 0, { tiktok_manager_max_revisions: 'x' })[0].decision, 'reject', 'bad config = no send back');
// malformed review fails closed
assert.deepEqual(A([prop('a')], [{ output: { verdict: 'maybe' } }]).map((x) => [x.decision, x.verdict]), [['reject', 'reject']]);
assert.equal(A([prop('a')], [{}])[0].decision, 'reject');
// hard checks even if the manager approves: step cap (≤ 30 even if config says more), unknown type, conflicts in one campaign
r = A([prop('a', { change_pct: 25 })], [rv('approve')]);
assert.equal(r[0].decision, 'reject'); assert(/เกินขั้น/.test(r[0].reject_reason));
assert.equal(A([prop('a', { change_pct: 30 })], [rv('approve')], 0, { tiktok_budget_step_pct: 30, max_budget_change_pct: 30 })[0].decision, 'pass');
assert.equal(A([prop('a', { change_pct: 40 })], [rv('approve')], 0, { tiktok_budget_step_pct: 50, max_budget_change_pct: 50 })[0].decision, 'reject', '30% ceiling');
assert.equal(A([prop('a', { change_pct: 'NaN' })], [rv('approve')])[0].decision, 'reject');
assert(/ไม่รองรับ/.test(A([prop('a', { change_type: 'tiktok_delete_adgroup' })], [rv('approve')])[0].reject_reason));
const pause = (id, campaign_id) => prop(id, { campaign_id, change_type: 'tiktok_pause_adgroup', change_pct: 0, level: 'adgroup' });
r = A([pause('p1', '7'), pause('p2', '7'), pause('p3', '8')], [rv('approve'), rv('approve'), rv('approve')]);
assert.deepEqual(r.map((x) => x.decision), ['pass', 'reject', 'pass']); assert(/ขัดกับ/.test(r[1].reject_reason));
assert.deepEqual(A([prop('b', { campaign_id: '9', level: 'campaign', change_type: 'tiktok_set_campaign_budget' }), pause('p', '9')], [rv('approve'), rv('approve')]).map((x) => x.decision), ['pass', 'reject']);
assert.deepEqual(A([prop('b', { campaign_id: '9' }), pause('p', '9')], [rv('approve'), rv('approve')]).map((x) => x.decision), ['pass', 'pass'], 'ad group budget + pause of another ad group is not a conflict');
assert.deepEqual(A([pause('p1', '7'), pause('p2', '7')], [rv('reject'), rv('approve')]).map((x) => x.decision), ['reject', 'pass']);
assert.throws(() => A([prop('a'), prop('b')], [rv('approve')]), /returned 1 reviews for 2/);
// decision switch: each decision hits exactly one rule
const rules = node('TikTok Review Decision').parameters.rules.values.map((v) => v.conditions.conditions[0].leftValue.replace(/^=\{\{ |\}\}$/g, ''));
for (const d of ['pass', 'revise', 'reject']) assert.deepEqual(rules.map((e) => new Function('$json', 'return ' + e)({ decision: d })), [d === 'pass', d === 'revise', d === 'reject']);
// loop bound: at most (max_revisions + 1) manager rounds, then passed or rejected
let rounds = 0, final;
for (let i = 0; i < 10; i++) { const d = A([prop('a')], [rv('revise', { revision_notes: 'n' })], i)[0]; rounds++; if (d.decision !== 'revise') { final = d; break; } }
assert.equal(rounds, CFG.tiktok_manager_max_revisions + 1); assert.equal(final.decision, 'reject');
// rejected log row
const logv = node('Log TikTok Manager Rejected').parameters.columns.value;
assert.deepEqual([logv.event, logv.status, logv.decided_by], ['tiktok_manager_rejected', 'dropped', 'TikTok Manager Agent']);
assert.equal(node('Log TikTok Manager Rejected').parameters.dataTableId.value, node('Log TikTok Invalid Proposal').parameters.dataTableId.value);

// paired items: nothing after the agent/loop reads TikTok Proposal Valid? by .item
for (const n of w.nodes.filter((x) => /TikTok/.test(x.name) && x.name !== 'Attach TikTok Review')) assert(!JSON.stringify(n.parameters).includes("$('TikTok Proposal Valid?').item"), n.name + ' reads through the agent/loop');
assert(node('TikTok Check Live Before Card').parameters.jsCode.includes("$('Attach TikTok Review').item.json"));
const passed = A([prop('a')], [rv('approve')])[0];
const live = run('TikTok Check Live Before Card', { input: [ok([{ adgroup_id: '1', adgroup_name: 'G1', advertiser_id: '7000', campaign_id: '10', operation_status: 'ENABLE', budget_mode: 'BUDGET_MODE_DAY', budget: 1000 }])], data: { 'Attach TikTok Review': [passed] } }).json;
assert.deepEqual([live.live_ok, live.confidence, live.decision], [true, 90, 'pass']);

// --- Chat Summary: line 2 exact from code; card forces line 2 and falls back to the original reason ---
const sumText = (p) => mk({}, p)(node('TikTok Chat Summary').parameters.text);
const L = { ...live, reason: 'เหตุผลเดิมจาก AI', target_name: 'G1' };
let t = sumText(L);
assert(t.includes('บรรทัด 2 (ใช้ข้อความนี้ตามตัวอักษร): งบรายวัน ad group "G1" ฿1,000 → ฿1,200/วัน (+20%) ·'), t);
assert(sumText({ ...L, level: 'campaign', target_name: 'Retarget', before_amount: 2000, proposed_amount: 1600, change_pct: -20 }).includes('งบรายวันแคมเปญ "Retarget" ฿2,000 → ฿1,600/วัน (-20%)'));
assert(sumText({ ...L, change_type: 'tiktok_pause_adgroup', target_name: 'G2' }).includes('หยุด ad group "G2" (กลับมาเปิดได้)'));
assert(t.includes('Manager มั่นใจ 90%') && t.includes('ห้ามแต่งตัวเลขเพิ่ม') && t.includes('"ai_reason":"เหตุผลเดิมจาก AI"'));
const sm = node('TikTok Chat Summary');
assert.equal(sm.type, node('Chat Summary').type);
assert.equal(sm.onError, 'continueRegularOutput', 'LLM failure must not stop the card');
assert.equal(node('GPT-6 Luna (TikTok Chat Summary)').parameters.model.value, node('GPT-6 Luna (Chat Summary)').parameters.model.value);
const card = node('Create TikTok Approval Card').parameters.jsonBody;
assert(card.includes("$('TikTok Check Live Before Card').item.json") && !card.includes('))($json))'), 'card reads the proposal by name, not from the summary item');
const body = (json, p = L) => JSON.parse(mk({ 'TikTok Check Live Before Card': [p] }, json)(card));
assert.equal(body({ text: 'ROAS 5 เท่า\nบรรทัดที่ LLM แต่งเอง ฿9,999\nManager มั่นใจ 90%' }).reason, 'ROAS 5 เท่า\nงบรายวัน ad group "G1" ฿1,000 → ฿1,200/วัน (+20%)\nManager มั่นใจ 90%', 'line 2 always from code');
assert.equal(body({ text: 'a\n\n b \nc\n' }).reason, 'a\nงบรายวัน ad group "G1" ฿1,000 → ฿1,200/วัน (+20%)\nc');
for (const bad of [{}, { text: '' }, { text: '  \n ' }, { error: 'LLM down' }, { text: null }, { text: 'one line' }, { text: '1\n2\n3\n4' }]) assert.equal(body(bad).reason, 'เหตุผลเดิมจาก AI', JSON.stringify(bad));
const b = body({ text: 'x' });
assert.deepEqual([b.platform, b.type, b.target_id, b.before.amount, b.proposed.amount, b.customer_id, b.source], ['tiktok', 'tiktok_set_adgroup_budget', '1', 1000, 1200, '7000', 'ai'], 'card numbers come from code, not the LLM');
assert.equal(b.evidence.at(-1).label, 'Manager AI');
assert.deepEqual(body({ text: 'x' }, { ...L, change_type: 'tiktok_pause_adgroup' }).proposed, { status: 'DISABLE' });
console.log('PASS v6 TikTok AI checks,', w.nodes.length, 'nodes');
