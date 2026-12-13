// Builds workflows/smartboss-ads-agent-v6.json from v5 (v5 is never modified).
// v6 = v5 + Manager Agent for Meta (scripts/v6_meta_manager.js) + TikTok Ads at Meta's level (scripts/v6_tiktok.js)
// + the remaining AI steps Google has (scripts/v6_meta_ai.js, scripts/v6_tiktok_ai.js).
// One big file (decided 2026-12-07): Main keeps one webhook, one Claim, one Kill Switch, one red zone.
// Usage: node scripts/build_v6.js [path-to-v5.json]
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const src = process.argv[2] || path.join(__dirname, '../workflows/smartboss-ads-agent-v5.json');
const w = JSON.parse(fs.readFileSync(src, 'utf8'));

// ---------- shared helpers (same meaning as in build_v5.js) ----------
const N = (n) => { const x = w.nodes.find((y) => y.name === n); if (!x) throw Error('no node ' + n); return x; };
const has = (n) => w.nodes.some((y) => y.name === n);
const rep = (o, a, b) => {
  let hits = 0;
  const go = (v) => typeof v === 'string' ? (v.includes(a) ? (hits++, v.split(a).join(b)) : v)
    : Array.isArray(v) ? v.map(go) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, go(x)])) : v;
  o.parameters = go(o.parameters); if (!hits) throw Error('no match in ' + o.name + ': ' + a);
};
const clone = (x) => JSON.parse(JSON.stringify(x));
const add = (name, type, typeVersion, position, parameters, extra = {}) => {
  if (has(name)) throw Error('duplicate ' + name);
  const n = { id: crypto.randomUUID(), name, type: type.includes('.') ? type : 'n8n-nodes-base.' + type, typeVersion, position, parameters, ...extra };
  w.nodes.push(n); return n;
};
const copy = (from, name, position, patch = {}) => { if (has(name)) throw Error('duplicate ' + name); const n = Object.assign(clone(N(from)), { id: crypto.randomUUID(), name, position }, patch); delete n.webhookId; w.nodes.push(n); return n; };
const link = (a, b, out = 0, type = 'main') => { const m = ((w.connections[a] ??= {})[type] ??= []); while (m.length <= out) m.push([]); m[out] ??= []; m[out].push({ node: b, type, index: 0 }); };
// Remove the a -> b edge on output `out` (throws if it is not there, so a v5 change is noticed).
const unlink = (a, b, out = 0, type = 'main') => {
  const m = w.connections[a]?.[type]?.[out] ?? []; const i = m.findIndex((x) => x.node === b);
  if (i < 0) throw Error('no edge ' + a + '[' + out + '] -> ' + b); m.splice(i, 1);
};
const chain = (...names) => names.reduce((a, b) => (link(a, b), b));
const note = (name, position, width, height, color, content) => add(name, 'stickyNote', 1, position, { content, width, height, color });
const cond = (leftValue) => ({ options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 }, conditions: [{ id: crypto.randomUUID(), leftValue, rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' });
const rule = (outputKey, leftValue) => ({ conditions: cond(leftValue), renameOutput: true, outputKey });
const code = (name, pos, jsCode, why, extra = {}) => add(name, 'code', 2, pos, { jsCode, ...extra }, { notes: 'Why Code: ' + why });
const config = (values, prefix) => {
  const as = N('Workflow Config').parameters.assignments.assignments;
  for (const [name, value] of Object.entries(values)) { if (as.some((a) => a.name === name)) throw Error('config exists ' + name); as.push({ id: prefix + name, name, value, type: typeof value }); }
};
const CFG = "$('Workflow Config').first().json";
const retry = { retryOnFail: true, maxTries: 3, waitBetweenTries: 3000 };
const q = (pairs) => ({ sendQuery: true, queryParameters: { parameters: Object.entries(pairs).map(([name, value]) => ({ name, value })) } });
const ctx = { w, N, has, rep, clone, add, copy, link, unlink, chain, note, cond, rule, code, config, CFG, retry, q, crypto };

Object.assign(w, { name: 'Smartboss Ads Agent v6 - Production', active: false, pinData: {} });
for (const k of ['id', 'versionId']) delete w[k];
N('Smartboss Webhook').webhookId = crypto.randomUUID();
N('Smartboss Webhook').parameters.path = 'smartboss-ads-agent-v6';
rep(N('Send Heartbeat'), '"version": "5.0", "workflow": "ads-agent-manager-v5"', '"version": "6.0", "workflow": "ads-agent-manager-v6"');

// ---------- modules (order matters: Meta Manager first, then TikTok which may move nodes to make room) ----------
require('./v6_meta_manager')(ctx);
require('./v6_tiktok')(ctx);
// AI parity with Google (2026-12-07): Analysis Agent + Chat Summary for Meta; Analysis + Manager + Chat Summary for TikTok.
require('./v6_meta_ai')(ctx);
require('./v6_tiktok_ai')(ctx);

const out = path.join(__dirname, '../workflows/smartboss-ads-agent-v6.json');
fs.writeFileSync(out, JSON.stringify(w, null, 2));
console.log('wrote', out, w.nodes.length, 'nodes');
