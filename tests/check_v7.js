// ทดสอบ v7 แบบ offline (ไม่เรียก Google / OpenAI / n8n)
// 1) รันชุดตรวจของ v4 (กฎ Google ทั้งหมด) กับสำเนา v7 ที่เปิด GA4 / Search Console / GTM เพื่อให้ตรวจตรรกะเดิมได้ครบ
// 2) ตรวจสิ่งที่ v7 เปลี่ยน: ไม่มี Meta/TikTok, credential, ค่า mock, ไม่มี temperature, AI ไปไม่ถึงโซนแดง, execute_mode, แถว Step 1
// 3) ส่ง payload ที่ v7 สร้างจริง (analysis + AI) เข้า smartboss-mock
// ใช้: node tests/check_v7.js
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert/strict');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const FILE = path.join(ROOT, 'workflows/smartboss-ads-agent-v7.json');
const w = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const p2 = JSON.parse(fs.readFileSync(path.join(ROOT, 'workflows/Smartboss-Ads-Step1-Sync + Analyze-2platform.json'), 'utf8'));
const N = (n) => { const x = w.nodes.find((y) => y.name === n); assert.ok(x, 'ไม่พบ node ' + n); return x; };
const CFG = Object.fromEntries(N('Workflow Config').parameters.assignments.assignments.map((a) => [a.name, a.value]));
const isSticky = (n) => n.type === 'n8n-nodes-base.stickyNote';
const outs = (from, type = 'main') => (w.connections[from]?.[type] || []).map((o) => (o || []).map((t) => t.node));
let pass = 0;
const step = async (name, fn) => { await fn(); pass++; console.log('  ✓', name); };

(async () => {
  await step('ชุดตรวจ v4 (กฎ Google เดิม) ผ่านกับ v7 เมื่อเปิดแหล่งข้อมูลเสริม', async () => {
    const copy = JSON.parse(JSON.stringify(w));
    for (const a of copy.nodes.find((n) => n.name === 'Workflow Config').parameters.assignments.assignments) if (/^enable_(ga4|search_console|gtm)$/.test(a.name)) a.value = true;
    const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'v7-')), 'v7.json');
    fs.writeFileSync(tmp, JSON.stringify(copy));
    const out = execFileSync(process.execPath, [path.join(ROOT, 'tests/check_v4.js'), tmp], { encoding: 'utf8' });
    assert.match(out, /^PASS/m);
  });

  await step('ไม่เหลือ Meta / TikTok (node, sticky, config)', async () => {
    assert.deepEqual(w.nodes.filter((n) => /\bMeta\b|TikTok/.test(n.name)).map((n) => n.name), []);
    assert.deepEqual(w.nodes.filter((n) => isSticky(n) && /\bMeta\b|TikTok/.test(n.parameters.content || '')).map((n) => n.name), []);
    assert.deepEqual(Object.keys(CFG).filter((k) => /meta|tiktok/i.test(k)), []);
    assert.ok(!w.nodes.some((n) => /Route (Daily|Execute) By Platform/.test(n.name)));
  });

  await step('ค่าเริ่มต้นชี้ smartboss-mock · webhook path v7 · ปิด GA4/SC/GTM', async () => {
    assert.equal(CFG.smartboss_base_url, 'http://smartboss-mock:8080');
    assert.equal(N('Smartboss Webhook').parameters.path, 'smartboss-ads-agent-v7');
    assert.equal(CFG.enable_ga4, false); assert.equal(CFG.enable_search_console, false); assert.equal(CFG.enable_gtm, false);
    assert.equal(CFG.customer_id, '', 'ห้ามใส่บัญชีจริงในไฟล์ (กฎเหล็กข้อ 9)');
    assert.match(N('Send Heartbeat').parameters.jsonBody, /ads-agent-v7-google/);
  });

  await step('credential: Google Ads ทุก node ใช้ Service Account ตัวเดียวกับ 2platform · Smartboss ใช้ Header Auth เดิม', async () => {
    const g = p2.nodes.find((n) => n.name === 'Fetch Account').credentials.googleApi, sb = p2.nodes.find((n) => n.name === 'Send Account').credentials.httpHeaderAuth;
    const ads = w.nodes.filter((n) => /googleads\.googleapis\.com/.test(String(n.parameters.url)));
    assert.ok(ads.length >= 15, 'node Google Ads ' + ads.length);
    for (const n of ads) { assert.equal(n.parameters.nodeCredentialType, 'googleApi', n.name); assert.deepEqual(n.credentials, { googleApi: g }, n.name); }
    assert.ok(!JSON.stringify(w).includes('googleAdsOAuth2Api'));
    for (const n of w.nodes.filter((x) => x.parameters.genericAuthType === 'httpHeaderAuth')) assert.deepEqual(n.credentials, { httpHeaderAuth: sb }, n.name);
    assert.ok(!/sk-[A-Za-z0-9]{10}|sbads_[A-Za-z0-9]{6}/.test(JSON.stringify(w)), 'ห้ามมี secret ในไฟล์');
  });

  await step('OpenAI: ไม่มี node ไหนตั้ง temperature', async () => {
    const llm = w.nodes.filter((n) => n.type.includes('lmChatOpenAi'));
    assert.ok(llm.length >= 7);
    assert.deepEqual(llm.filter((n) => n.parameters.options && 'temperature' in n.parameters.options).map((n) => n.name), []);
  });

  await step('AI ไปไม่ถึงโซนแดง (ไม่มีทางปรับเอง) · เขียน Ads ได้ที่ Apply Change จุดเดียว', async () => {
    const ai = w.nodes.filter((n) => /langchain\.(agent|chainLlm)/.test(n.type)).map((n) => n.name);
    assert.ok(ai.includes('Optimization Agent') && ai.includes('Manager Agent') && ai.includes('AI Recommend'));
    const seen = new Set(), queue = [...ai];
    while (queue.length) { const x = queue.shift(); if (seen.has(x)) continue; seen.add(x); for (const o of outs(x)) queue.push(...o); }
    for (const red of ['Kill Switch Off?', 'Build Read Request', 'Apply Change']) assert.ok(!seen.has(red), 'AI ไปถึง ' + red);
    assert.ok(!w.nodes.some((n) => n.name === 'Prepare Auto Change' || n.name === 'Once Per Change Per Day'));
    assert.deepEqual(outs('Confidence ≥ 80%?'), [['Build Validate Request'], ['Build Validate Request']]);
    assert.ok(!('auto_apply_types' in CFG));
    const writers = w.nodes.filter((n) => n.type.includes('httpRequest') && /:mutate/.test(JSON.stringify(n.parameters)));
    for (const n of writers.filter((x) => x.name !== 'Apply Change')) assert.match(n.parameters.jsonBody, /validateOnly: true/, n.name);
  });

  // ---------- execute_mode ----------
  const runCode = (name, { input, data, cfg = {} }) => {
    const all = { 'Workflow Config': [{ ...CFG, ...cfg }], ...data };
    const $ = (n) => { const a = (all[n] || []).map((json) => ({ json })); return { first: () => a[0], all: () => a, item: a[0], isExecuted: n in all }; };
    return new Function('$', '$input', '$json', N(name).parameters.jsCode)($, { all: () => input.map((json) => ({ json })), first: () => ({ json: input[0] }) }, input[0]);
  };
  const req = { change_type: 'set_campaign_budget', source: 'human', customer_id: '1234567890', campaign_id: '1', before_amount: 10, new_amount: 8 };
  const rows = [{ campaign: { campaignBudget: 'customers/1234567890/campaignBudgets/7' }, campaignBudget: { amountMicros: '10000000', referenceCount: '1' } }];
  const check = (cfg) => runCode('Check Current Value', { cfg, input: [{ results: rows }], data: { 'Build Read Request': [req] } }).json;
  await step('execute_mode = validate_only (ค่าเริ่มต้น) → ส่ง validateOnly: true และ dry_run', async () => {
    assert.equal(CFG.execute_mode, 'validate_only');
    const c = check({}); assert.equal(c.mutate.body.validateOnly, true); assert.equal(c.dry_run, true);
  });
  await step('live แต่บัญชีไม่อยู่ใน allowed_customer_ids → ยังไม่แก้จริง · อยู่ในรายการ → แก้จริง', async () => {
    assert.equal(check({ execute_mode: 'live', allowed_customer_ids: '111-222-3333' }).mutate.body.validateOnly, true);
    const c = check({ execute_mode: 'live', allowed_customer_ids: '999-999-9999, 123-456-7890' });
    assert.equal(c.mutate.body.validateOnly, false); assert.equal(c.dry_run, false);
  });
  await step('Result: Applied รายงาน dry run เป็น failed พร้อมบอกว่าเป็นการทดสอบ (ไม่รายงานว่าสำเร็จปลอม)', async () => {
    const c = check({});
    const r = runCode('Result: Applied', { input: [{ results: [{ campaignBudget: { amountMicros: '8000000' } }] }], data: { 'Check Current Value': [c], 'Apply Change': [{ results: [] }] } }).json;
    assert.equal(r.status, 'failed'); assert.match(r.error, /ทดสอบเท่านั้น/);
    const live = check({ execute_mode: 'live', allowed_customer_ids: '1234567890' });
    assert.equal(runCode('Result: Applied', { input: [{ results: [{ campaignBudget: { amountMicros: '8000000' } }] }], data: { 'Check Current Value': [live], 'Apply Change': [{ results: [] }] } }).json.status, 'applied');
  });

  // ---------- แถว Step 1 ----------
  await step('แถว Step 1: ครบทุก node จาก 2platform (Google) · เริ่มจาก Route Trigger daily · ค่าร่วมอ่านจาก Workflow Config', async () => {
    for (const n of ['Sync Settings', 'Run Context', 'Fetch Account', 'Send Search Term Rows', 'Complete Sync', 'Get Google Report', 'Analyze Ad Performance', 'Build AI Input', 'AI Recommend', 'Check AI Output', 'Save Analysis']) N(n);
    assert.ok(outs('Route Trigger')[0].includes('Sync Settings')); assert.ok(!outs('Route Trigger')[1].includes('Sync Settings'));
    const s = Object.fromEntries(N('Sync Settings').parameters.assignments.assignments.map((a) => [a.name, a.value]));
    assert.equal(s.customer_id, "={{ $('Workflow Config').first().json.customer_id }}");
    assert.equal(s.smartboss_base_url, "={{ $('Workflow Config').first().json.smartboss_base_url }}");
    assert.ok(!JSON.stringify(w).includes("$('Pipeline Config')"));
    assert.ok(!w.nodes.some((n) => n.name === 'Send Rows To Smartboss'), 'ไม่ส่งแถวแคมเปญซ้ำ');
    assert.deepEqual(outs('Manual Run'), [['Workflow Config']]);
  });
  await step('แถว Step 1 อยู่เหนือผัง v6 ไม่ทับกัน และทุก node ของแถวนี้มีป้าย', async () => {
    const laneNames = new Set(['Sync Settings', ...p2.nodes.filter((n) => !isSticky(n) && !/TikTok|Pipeline Config|Run Context1|Manual Run|Daily /.test(n.name)).map((n) => n.name)]);
    const lane = w.nodes.filter((n) => laneNames.has(n.name)), rest = w.nodes.filter((n) => !isSticky(n) && !laneNames.has(n.name));
    assert.ok(Math.max(...lane.map((n) => n.position[1])) < Math.min(...rest.map((n) => n.position[1])) - 150);
    for (const n of lane) assert.ok(w.nodes.some((l) => l.name === 'Label: ' + n.name), 'ไม่มีป้าย ' + n.name);
  });

  // ---------- smartboss-mock รับ /analyses ที่ v7 สร้าง ----------
  await step('smartboss-mock: endpoint ทุกตัวที่ v7 เรียกมีอยู่ใน mock', async () => {
    const paths = new Set();
    for (const n of w.nodes) { const u = String(n.parameters.url || ''); const m = u.match(/smartboss_base_url \}\}(\/api\/agent\/ads\/[a-z\-/]+)/); if (m) paths.add(m[1].replace(/\/$/, '')); }
    const server = fs.readFileSync(path.join(ROOT, 'smartboss-mock/server.js'), 'utf8');
    const missing = [...paths].map((p) => p.replace('/api/agent/ads', '')).filter((p) => !server.includes(`'${p}'`) && !/^\/proposals\/?$/.test(p) && !/^\/proposals$/.test(p) && !server.includes(p.split('/').slice(0, 2).join('/')));
    assert.deepEqual(missing, []);
    assert.ok(paths.size >= 10, [...paths].join(', '));
  });

  await step('smartboss-mock รับการ์ดที่ Create Approval Card สร้างจริงครบ 4 ชนิด (งบ, bid, หยุดคีย์เวิร์ด, คำเชิงลบ)', async () => {
    process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'v7-mock-'));
    process.env.SMARTBOSS_API_TOKEN = 'sbads_v7_test';
    const { server, db } = require(path.join(ROOT, 'smartboss-mock/server.js'));
    await new Promise((r) => server.listen(0, r));
    const base = 'http://127.0.0.1:' + server.address().port, H = { 'content-type': 'application/json', authorization: 'Bearer sbads_v7_test' };
    try {
      const expr = N('Create Approval Card').parameters.jsonBody.replace(/^=\{\{/, '').replace(/\}\}$/, '');
      const common = { campaign_id: '1001', campaign_name: 'C', evidence: [{ label: 'CPA', value: '฿50.09' }], confidence: 86, risk: 'low', expected_impact: 'x', ad_group_id: '11', criterion_id: '22', keyword_text: 'kw' };
      const cases = [
        { ...common, change_type: 'set_campaign_budget', before_amount: 1000, proposed_amount: 1200 },
        { ...common, change_type: 'set_keyword_bid', before_amount: 10, proposed_amount: 11.5 },
        { ...common, change_type: 'pause_keyword' },
        { ...common, change_type: 'add_negative_keywords', negatives: [{ text: 'ฟรี', match_type: 'EXACT' }] }
      ];
      for (const item of cases) {
        const $ = (n) => ({ first: () => ({ json: n === 'Workflow Config' ? { customer_id: '123-456-7890' } : {} }), item: { json: item } });
        const body = new Function('$', '$json', 'return ' + expr)($, { text: 'เหตุผล' });
        const r = await fetch(base + '/api/agent/ads/proposals', { method: 'POST', headers: H, body });
        const j = await r.json();
        assert.equal(r.status, 200, item.change_type + ': ' + JSON.stringify(j)); assert.equal(j.status, 'pending');
      }
    } finally { server.close(); db.close(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); }
  });

  console.log(`\nผ่าน ${pass} ข้อ`);
})().catch((e) => { console.error('✗', e); process.exit(1); });
