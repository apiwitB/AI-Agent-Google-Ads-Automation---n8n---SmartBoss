// แทรกขั้น AI Recommend ระหว่าง node วิเคราะห์ (rules) กับ node บันทึก /analyses
//   Analyze → Build AI Input → Use AI Recommend? ─true→ AI Recommend (+ OpenAI Model, JSON Schema) → Check AI Output → Save
//                                               └false────────────────────────────────────────────┘
// AI ไม่มี tool และไม่มีเส้นไป node ที่เขียน Ads (Step 1 ไม่มี node เขียนอยู่แล้ว) · เรียกซ้ำได้: ลบของเดิมแล้วใส่ใหม่ โดยเก็บ id และ credential เดิมไว้
// ใช้โดย scripts/build-step1-workflow.js, scripts/build-step1-tiktok-workflow.js และ scripts/add-ai-recommend.js
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { isLabel } = require('./step1-node-notes');

const ROOT = path.join(__dirname, '..', '..');
const AI_MODEL = 'gpt-6.1-sol';
const moduleCode = () => fs.readFileSync(path.join(ROOT, 'workflows', 'code', 'ad-recommend.js'), 'utf8').replace(/^if \(typeof module[^\n]*\n?/m, '');
const prompt = () => fs.readFileSync(path.join(ROOT, 'prompts', 'ad-recommend.md'), 'utf8').trim();
const schema = () => JSON.stringify(JSON.parse(fs.readFileSync(path.join(ROOT, 'schemas', 'ad-recommend-output.json'), 'utf8')), null, 2);

function aiNames(suffix = '') {
  return {
    build: 'Build AI Input' + suffix, gate: 'Use AI Recommend?' + suffix, chain: 'AI Recommend' + suffix,
    model: 'OpenAI Model (Recommend' + (suffix ? ' ' + suffix.trim().replace(/[()]/g, '') : '') + ')', parser: 'Recommend JSON Schema' + suffix,
    check: 'Check AI Output' + suffix, note: 'Note AI Recommend' + suffix
  };
}

// wf: { nodes, connections } · opts: { analyze, save, cfg, suffix, idSeed }
function addAiRecommend(wf, opts) {
  const { analyze, save, cfg, suffix = '', idSeed = 'ai-recommend' } = opts;
  const N = aiNames(suffix);
  const byName = n => wf.nodes.find(x => x.name === n);
  const A = byName(analyze), S = byName(save), C = byName(cfg);
  if (!A || !S || !C) throw new Error(`ไม่พบ node: ${[!A && analyze, !S && save, !C && cfg].filter(Boolean).join(', ')}`);
  if (/\$\(\s*['"]Pipeline Config/.test(prompt())) throw new Error('prompt ห้ามมี expression');

  // ---------- ลบของเดิม (ถ้ามี) เก็บ id / credential ไว้ ----------
  const ours = new Set(Object.values(N));
  const keep = {};
  for (const n of wf.nodes) if (ours.has(n.name)) keep[n.name] = { id: n.id, credentials: n.credentials };
  wf.nodes = wf.nodes.filter(n => !ours.has(n.name));
  for (const k of Object.keys(wf.connections)) {
    if (ours.has(k)) { delete wf.connections[k]; continue; }
    for (const type of Object.keys(wf.connections[k])) wf.connections[k][type] = wf.connections[k][type].map(outs => (outs || []).filter(t => !ours.has(t.node)));
  }
  const newId = name => keep[name]?.id || crypto.createHash('md5').update(idSeed + ':' + name).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*/, '$1-$2-$3-$4-$5');
  const add = (name, type, typeVersion, position, parameters, extra = {}) => {
    const n = { parameters, id: newId(name), name, type, typeVersion, position, ...extra };
    if (keep[name]?.credentials) n.credentials = keep[name].credentials;
    wf.nodes.push(n);
  };

  // ---------- config ----------
  const list = C.parameters.assignments.assignments;
  if (!list.some(a => a.name === 'enable_ai_recommend')) list.push({ id: 'ai-recommend-enable', name: 'enable_ai_recommend', value: true, type: 'boolean' });

  // ---------- nodes ----------
  const [x, y] = A.position;
  const code = moduleCode();
  const head = '// ขั้น AI Recommend · โค้ดสร้างจาก workflows/code/ad-recommend.js ด้วย scripts/lib/ai-recommend-nodes.js ห้ามแก้ตรงนี้ ให้แก้ที่ไฟล์ต้นทางแล้ว build ใหม่\n';
  add(N.build, 'n8n-nodes-base.code', 2, [x + 224, y], { jsCode: `${head}${code}
const cfg = $('${cfg}').first().json;
const off = cfg.enable_ai_recommend === false || String(cfg.enable_ai_recommend) === 'false';
return [{ json: off ? { skip_reason: 'ปิดไว้ใน Pipeline Config (enable_ai_recommend = false)' } : buildRecommendInput($input.first().json) }];` });
  add(N.gate, 'n8n-nodes-base.if', 2.2, [x + 448, y], {
    conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 }, conditions: [{ id: 'ai-go', leftValue: '={{ !$json.skip_reason }}', rightValue: true, operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {}
  });
  add(N.chain, '@n8n/n8n-nodes-langchain.chainLlm', 1.9, [x + 672, y], {
    promptType: 'define', text: '=' + prompt() + '\n\nข้อมูล (JSON):\n{{ JSON.stringify($json.ai_input) }}', hasOutputParser: true, batching: {}
  }, { onError: 'continueRegularOutput', retryOnFail: true, maxTries: 2, waitBetweenTries: 3000 });
  add(N.model, '@n8n/n8n-nodes-langchain.lmChatOpenAi', 1.3, [x + 600, y + 300], { model: { __rl: true, mode: 'id', value: AI_MODEL }, responsesApiEnabled: false, options: {} }); // ห้ามตั้ง temperature: gpt-6.1-sol รับแค่ค่าเริ่มต้น (1) ตั้งค่าอื่นจะได้ 400 Unsupported value
  add(N.parser, '@n8n/n8n-nodes-langchain.outputParserStructured', 1.3, [x + 800, y + 300], { schemaType: 'manual', inputSchema: schema(), autoFix: false });
  add(N.check, 'n8n-nodes-base.code', 2, [x + 1000, y], { jsCode: `${head}${code}
const analysis = $('${analyze}').first().json;
const input = $('${N.build}').first().json;
return [{ json: applyRecommendations(analysis, input, $input.first().json, { model: '${AI_MODEL}', now: $now.toISO() }) }];` });
  S.position = [x + 1224, y];

  // ---------- connections ----------
  const link = (from, to, output = 0, type = 'main') => {
    const c = wf.connections[from] = wf.connections[from] || {};
    c[type] = c[type] || [];
    while (c[type].length <= output) c[type].push([]);
    c[type][output].push({ node: to, type, index: 0 });
  };
  if (wf.connections[analyze]?.main?.[0]) wf.connections[analyze].main[0] = wf.connections[analyze].main[0].filter(t => t.node !== save);
  link(analyze, N.build); link(N.build, N.gate); link(N.gate, N.chain, 0); link(N.gate, N.check, 1); link(N.chain, N.check); link(N.check, save);
  link(N.model, N.chain, 0, 'ai_languageModel'); link(N.parser, N.chain, 0, 'ai_outputParser');

  // ---------- sticky (ม่วง 6 = AI) และขยับ sticky อื่นไม่ให้ทับ ----------
  const rect = { x: x + 190, y: y - 150, w: 1010, h: 740 }; // สูงพอให้ป้ายใต้ sub-node อยู่ในกล่อง
  for (const n of wf.nodes) {
    if (n.type !== 'n8n-nodes-base.stickyNote' || isLabel(n)) continue; // ป้ายใต้ node วางใหม่ทีหลัง
    const [sx, sy] = n.position, sw = n.parameters.width || 240, sh = n.parameters.height || 160;
    const overlap = sx < rect.x + rect.w && sx + sw > rect.x && sy < rect.y + rect.h && sy + sh > rect.y;
    if (!overlap) continue;
    if (sx < rect.x) n.parameters.width = Math.max(300, rect.x - 20 - sx);
    else n.position = [x + 1224 + 280, sy]; // ถัดจาก node Save ที่ย้ายไป
  }
  add(N.note, 'n8n-nodes-base.stickyNote', 1, [rect.x, rect.y], {
    content: `## AI Recommend (อ่านอย่างเดียว)\nAI เขียน **executive summary + คำแนะนำ 3–5 ข้อ** จากผลวิเคราะห์ · ไม่มี tool · ไม่สร้าง proposal · ไม่แตะ Ads\n\`Check AI Output\` ทิ้งข้อที่มีตัวเลขไม่อยู่ในข้อมูล/อ้าง id ที่ไม่มี (บันทึกที่ \`ai.rejected\`) · AI ล้มเหลว → ยังบันทึก analysis พร้อม flag \`AI_FAILED\`\nปิดได้ที่ \`enable_ai_recommend\` · ผูก credential OpenAI ที่ node โมเดล · prompt: \`prompts/ad-recommend.md\``,
    width: rect.w, height: rect.h, color: 6
  });
  return N;
}

module.exports = { addAiRecommend, aiNames, AI_MODEL };
