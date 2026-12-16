// ทดสอบขั้น AI Recommend แบบ offline (ไม่เรียก OpenAI): ตรรกะตรวจคำตอบ, โครงสร้าง node ใน 3 ไฟล์ workflow,
// และรันโค้ดจริงของ Code node (Build AI Input / Check AI Output) แล้วส่งเข้า smartboss-mock /analyses
// ใช้: node tests/check_ai_recommend.js
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert/strict');

const ROOT = path.join(__dirname, '..');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-rec-'));
process.env.SMARTBOSS_API_TOKEN = 'sbads_ai_rec_test';
const { analyzeAdPerformance } = require(path.join(ROOT, 'workflows', 'code', 'ad-performance-analyze.js'));
const { buildRecommendInput, applyRecommendations, numbersIn } = require(path.join(ROOT, 'workflows', 'code', 'ad-recommend.js'));
const { aiNames, AI_MODEL } = require(path.join(ROOT, 'scripts', 'lib', 'ai-recommend-nodes.js'));

let pass = 0;
const step = async (name, fn) => { await fn(); pass++; console.log('  ✓', name); };

// ---------- ผลวิเคราะห์ตัวอย่าง (CPA เป็น KPI หลัก) ----------
const report = {
  account: { customer_id: '123-456-7890', name: 'Test' }, period: { from: '2026-11-14', to: '2026-12-13', days: 30 }, compare: { from: '2026-10-15', to: '2026-11-13' },
  goal: { target_cpa: 900 }, benchmarks: {},
  totals: { cost: 9600, conversions: 126, conversions_value: 20, impressions: 108000, clicks: 10800, previous: { cost: 8640, conversions: 113.4, conversions_value: 0, impressions: 97200, clicks: 9720 } },
  daily: Array.from({ length: 30 }, (_, i) => ({ date: 'd' + i })),
  campaigns: [
    { campaign_id: '111', name: 'Search Location', status: 'ENABLED', primary_status: 'ELIGIBLE', cost: 2700, conversions: 90, conversions_value: 20, clicks: 2700, ctr: 0.1, daily_budget: 1000, search_budget_lost_is: 0.18 },
    { campaign_id: '333', name: 'Search Focus', status: 'ENABLED', primary_status: 'LEARNING', cost: 3600, conversions: 6, conversions_value: 0, clicks: 2700, ctr: 0.1, daily_budget: 1000 },
    { campaign_id: '444', name: 'Search Partner', status: 'ENABLED', primary_status: 'LIMITED', cost: 900, conversions: 0, conversions_value: 0, clicks: 2700, ctr: 0.1, daily_budget: 1000 }
  ],
  keywords: [{ criterion_id: '44401', ad_group_id: '4441', campaign_id: '444', text: 'kw partner', match_type: 'PHRASE', cost: 900, clicks: 2700, conversions: 0, cpa: null }],
  wasted_search_terms: [{ search_term: 'ฟรี 444', ad_group_id: '4441', campaign_id: '444', cost: 270, clicks: 30 }]
};
const analysis = analyzeAdPerformance({ platforms: [{ platform: 'google', report }], options: { primary_kpi: 'auto' } });
const input = buildRecommendInput(analysis);
const cpa = analysis.core_metrics.find(m => m.key === 'cpa');
const goodRec = (over = {}) => ({ priority: 'high', title: 'หยุดหรือตรวจ Search Partner', action: 'ตรวจคำค้นแล้วพิจารณาหยุดแคมเปญ', why: 'ใช้ไป ฿900 ได้ 0 conversion', target: { type: 'campaign', id: '444', name: 'Search Partner' }, evidence: [{ metric: 'spend', value: 900 }, { metric: 'conversions', value: 0 }], ...over });
const goodOut = () => ({ executive_summary: `30 วันนี้ใช้ไป ฿9,600 CPA ${cpa.current} บาท ดีขึ้นจากช่วงก่อน · Search Location ดีที่สุด · Search Partner ใช้ ฿900 ไม่มี conversion`, recommendations: [goodRec(), goodRec({ priority: 'medium', title: 'ขยาย Search Location', action: 'พิจารณาเพิ่มงบ', why: 'เสีย impression share เพราะงบ 18%', target: { type: 'campaign', id: '111', name: 'Search Location' }, evidence: [{ metric: 'search_budget_lost_is_pct', value: 18 }] })] });
const NOW = { model: AI_MODEL, now: '2026-12-14T00:00:00.000Z' };

(async () => {
  // ---------- ตรรกะ ----------
  await step('buildRecommendInput: ข้อมูลสั้นลงและยังมีตัวเลขที่ต้องใช้', async () => {
    assert.ok(input.ai_input); assert.equal(input.ai_input.primary_kpi, 'CPA');
    assert.equal(input.ai_input.campaigns.length, 3);
    assert.ok(!input.ai_input.core_metrics.some(m => m.key === 'roas'), 'ROAS ใช้ไม่ได้ ไม่ควรส่งให้ AI');
    assert.ok(JSON.stringify(input).length < JSON.stringify(analysis).length);
  });
  await step('buildRecommendInput: แปลงอัตราส่วนเป็น % ด้วยโค้ด (AI ไม่ต้องแปลง)', async () => {
    const loc = input.ai_input.campaigns.find(c => c.id === '111');
    assert.equal(loc.search_budget_lost_is_pct, 18); assert.equal(loc.search_budget_lost_is, undefined);
    assert.equal(loc.ctr_pct, 10); assert.equal(typeof loc.share_of_conversions_pct, 'number');
    const ctr = input.ai_input.core_metrics.find(m => m.key === 'ctr');
    assert.equal(ctr.unit, '%'); assert.equal(ctr.current, 10);
    assert.equal(input.ai_input.core_metrics.find(m => m.key === 'cpa').unit, '฿');
    assert.equal(input.ai_input.search_terms.wasted_share_of_total_spend_pct, Math.round(270 / 9600 * 10000) / 100);
    assert.equal(analysis.campaigns.find(c => c.id === '111').search_budget_lost_is, 0.18, 'ผลวิเคราะห์ที่บันทึกยังเป็นอัตราส่วนเดิม');
  });
  await step('AI เขียนอัตราส่วนดิบ (0.18) หรือคูณ 100 เอง → ไม่ผ่าน', async () => {
    const out = goodOut(); out.recommendations[1].evidence = [{ metric: 'search_budget_lost_is', value: 0.18 }];
    const o = applyRecommendations(analysis, input, { output: out }, NOW);
    assert.equal(o.recommendations.length, 1); assert.match(o.ai.rejected[0].reasons.join(), /0\.18/);
  });
  await step('buildRecommendInput: gate ไม่ผ่าน → ข้าม AI', async () => {
    assert.match(buildRecommendInput({ ...analysis, status: 'blocked', gate: { missing: ['spend'] } }).skip_reason, /gate/);
  });
  await step('numbersIn: อ่าน 1,240 / 3.5 และข้ามวันที่', async () => {
    assert.deepEqual(numbersIn('ใช้ ฿1,240 ROAS 3.5 วันที่ 2026-12-01'), [1240, 3.5]);
  });
  await step('คำตอบถูกต้อง → ok, เก็บครบ, next_step = human_review', async () => {
    const o = applyRecommendations(analysis, input, { output: goodOut() }, NOW);
    assert.equal(o.ai.status, 'ok', JSON.stringify(o.ai.rejected)); assert.equal(o.recommendations.length, 2);
    assert.equal(o.recommendations[0].priority, 'high'); assert.equal(o.recommendations[0].source, 'ai');
    assert.ok(o.executive_summary); assert.equal(o.next_step, 'human_review'); assert.equal(o.ai.model, AI_MODEL);
    assert.equal(o.status, analysis.status, 'สถานะข้อมูลไม่เปลี่ยนเพราะ AI');
    assert.deepEqual(analysis.recommendations, [], 'ไม่แก้ object ต้นฉบับ');
  });
  await step('ตัวเลขที่แต่งขึ้น → ทิ้งเฉพาะข้อนั้น (partial)', async () => {
    const out = goodOut(); out.recommendations[1].why = 'ถ้าเพิ่มงบ 25% จะได้ conversion เพิ่ม 37 ครั้ง';
    const o = applyRecommendations(analysis, input, { output: out }, NOW);
    assert.equal(o.ai.status, 'partial'); assert.equal(o.recommendations.length, 1);
    assert.match(o.ai.rejected[0].reasons.join(), /25|37/); assert.ok(o.flags.some(f => f.code === 'AI_OUTPUT_PARTIAL'));
  });
  await step('evidence ไม่ตรงข้อมูล / id ไม่มีจริง / ชนิด target ผิด → ทิ้ง', async () => {
    const out = goodOut();
    out.recommendations = [goodRec({ evidence: [{ metric: 'spend', value: 901 }] }), goodRec({ target: { type: 'campaign', id: '999', name: 'x' } }), goodRec({ target: { type: 'ad', id: '1', name: 'x' } })];
    const o = applyRecommendations(analysis, input, { output: out }, NOW);
    assert.equal(o.recommendations.length, 0); assert.equal(o.ai.rejected.length, 3); assert.equal(o.ai.status, 'partial');
  });
  await step('summary แต่งตัวเลข + ทุกข้อผิด → rejected', async () => {
    const o = applyRecommendations(analysis, input, { output: { executive_summary: 'ยอดขายโต 42.7%', recommendations: [goodRec({ priority: 'urgent' })] } }, NOW);
    assert.equal(o.ai.status, 'rejected'); assert.equal(o.executive_summary, null); assert.deepEqual(o.recommendations, []);
    assert.ok(o.flags.some(f => f.code === 'AI_OUTPUT_REJECTED')); assert.equal(o.next_step, 'ai_suggestion');
  });
  await step('ข้อความ JSON (ไม่มี output parser) อ่านได้ · ข้อความเสีย → rejected', async () => {
    assert.equal(applyRecommendations(analysis, input, { text: '```json\n' + JSON.stringify(goodOut()) + '\n```' }, NOW).ai.status, 'ok');
    assert.equal(applyRecommendations(analysis, input, { text: 'ขอโทษครับ' }, NOW).ai.status, 'rejected');
  });
  await step('AI ล้ม (onError) → failed + flag AI_FAILED · ข้าม → skipped', async () => {
    const f = applyRecommendations(analysis, input, { error: { message: '401 invalid api key' } }, NOW);
    assert.equal(f.ai.status, 'failed'); assert.ok(f.flags.some(x => x.code === 'AI_FAILED' && /401/.test(x.message)));
    const s = applyRecommendations(analysis, { skip_reason: 'ปิดไว้' }, { skip_reason: 'ปิดไว้' }, NOW);
    assert.equal(s.ai.status, 'skipped'); assert.ok(s.flags.some(x => x.code === 'AI_SKIPPED'));
  });
  await step('เกิน 5 ข้อ → ตัดส่วนเกิน', async () => {
    const out = goodOut(); out.recommendations = Array.from({ length: 7 }, () => goodRec());
    assert.equal(applyRecommendations(analysis, input, { output: out }, NOW).recommendations.length, 5);
  });

  // ---------- โครงสร้าง workflow ----------
  const files = [
    ['workflows/smartboss-ads-step1-sync-analyze.json', [['Analyze Ad Performance', 'Save Analysis', '', 'Pipeline Config']]],
    ['workflows/smartboss-ads-step1-tiktok-sync-analyze.json', [['Analyze TikTok Ad Performance', 'Save TikTok Analysis', ' (TikTok)', 'Pipeline Config']]],
    ['workflows/Smartboss-Ads-Step1-Sync + Analyze-2platform.json', [['Analyze Ad Performance', 'Save Analysis', '', 'Pipeline Config'], ['Analyze TikTok Ad Performance', 'Save TikTok Analysis', ' (TikTok)', 'Pipeline Config1']]]
  ];
  const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
  const modSrc = src('workflows/code/ad-recommend.js').replace(/^if \(typeof module[^\n]*\n?/m, '');
  for (const [file, rows] of files) {
    const wf = JSON.parse(src(file));
    const node = n => { const x = wf.nodes.find(y => y.name === n); assert.ok(x, file + ': ไม่พบ ' + n); return x; };
    const outs = (from, type = 'main') => (wf.connections[from]?.[type] || []).map(o => (o || []).map(t => t.node));
    const inbound = to => Object.entries(wf.connections).flatMap(([from, c]) => Object.entries(c).flatMap(([type, os]) => os.flatMap((o, i) => (o || []).filter(t => t.node === to).map(() => `${from}:${type}:${i}`))));
    await step(`${path.basename(file)}: ทุก node มี sticky ป้ายบอกหน้าที่ และไม่ทับกัน`, async () => {
      const { LABEL, isLabel, boxOf, hit } = require(path.join(ROOT, 'scripts', 'lib', 'step1-node-notes.js'));
      const isSticky = n => n.type === 'n8n-nodes-base.stickyNote';
      const real = wf.nodes.filter(n => !isSticky(n)), labels = wf.nodes.filter(isLabel);
      assert.deepEqual(real.filter(n => !labels.some(l => l.name === LABEL + n.name)).map(n => n.name), [], 'node ที่ไม่มีป้าย');
      assert.deepEqual(labels.filter(l => !real.some(n => LABEL + n.name === l.name)).map(l => l.name), [], 'ป้ายที่ไม่มี node');
      assert.deepEqual(real.filter(n => n.notesInFlow).map(n => n.name), [], 'ยังมี Notes แบบเดิมแสดงใต้ node');
      for (const l of labels) {
        assert.ok([4, 5, 6].includes(l.parameters.color), 'สีป้าย ' + l.name);
        assert.ok(l.parameters.content && !/\d{4,}/.test(l.parameters.content.replace(/5,000/g, '')), 'ป้ายต้องมีข้อความสั้น ' + l.name);
        const b = boxOf(l);
        for (const n of real) assert.ok(!hit(b, boxOf(n)), l.name + ' ทับ node ' + n.name);
        for (const o of labels) if (o !== l) assert.ok(!hit(b, boxOf(o)), l.name + ' ทับ ' + o.name);
        // ป้ายห้ามบังหัวข้อของ sticky กรอบแถว และห้ามทับ sticky หมายเหตุที่ไม่มี node ข้างใน
        for (const s of wf.nodes.filter(n => isSticky(n) && !isLabel(n))) {
          const sb = boxOf(s), frame = real.some(n => hit(boxOf(n), { ...sb, h: sb.h + 150 })); // กรอบแถว = ครอบ node หรือเป็นหัวข้อเหนือแถว
          assert.ok(!hit(b, frame ? { ...sb, h: Math.min(sb.h, 120) } : sb), l.name + ' บัง ' + s.name);
        }
      }
      const tt = file.includes('2platform') ? 'Label: Pipeline Config1' : file.includes('tiktok') ? 'Label: Pipeline Config' : null;
      if (tt) assert.match(labels.find(l => l.name === tt).parameters.content, /TikTok/);
    });
    await step(`${path.basename(file)}: ไม่มีชื่อ node ซ้ำ, ไม่มี :mutate`, async () => {
      const names = wf.nodes.map(n => n.name); assert.equal(new Set(names).size, names.length);
      assert.ok(!src(file).includes(':mutate'));
    });
    for (const [analyze, save, suffix, cfg] of rows) {
      const N = aiNames(suffix);
      await step(`${path.basename(file)} · ${analyze}: เส้นเชื่อมถูก`, async () => {
        assert.deepEqual(outs(analyze), [[N.build]]);
        assert.deepEqual(outs(N.build), [[N.gate]]);
        assert.deepEqual(outs(N.gate), [[N.chain], [N.check]]);
        assert.deepEqual(outs(N.chain), [[N.check]]);
        assert.deepEqual(outs(N.check), [[save]]);
        assert.deepEqual(inbound(save), [N.check + ':main:0'], 'Save รับจาก Check AI Output ทางเดียว');
        assert.deepEqual(outs(N.model, 'ai_languageModel'), [[N.chain]]);
        assert.deepEqual(outs(N.parser, 'ai_outputParser'), [[N.chain]]);
        assert.deepEqual(inbound(N.chain).filter(x => x.includes('ai_tool')), [], 'AI ต้องไม่มี tool');
      });
      await step(`${path.basename(file)} · ${analyze}: ตั้งค่า node`, async () => {
        assert.equal(node(N.chain).onError, 'continueRegularOutput');
        assert.equal(node(N.chain).parameters.hasOutputParser, true);
        assert.ok(!/\{\{(?![^}]*\$json\.ai_input)/.test(node(N.chain).parameters.text), 'prompt มี expression เดียวคือ ai_input');
        assert.equal(node(N.model).parameters.model.value, AI_MODEL);
        assert.equal(node(N.model).parameters.options.temperature, undefined, 'gpt-6.1-sol รับ temperature ได้แค่ค่าเริ่มต้น ห้ามตั้ง');
        assert.ok(!JSON.stringify(node(N.model)).match(/sk-[A-Za-z0-9]/), 'ห้ามมี API key ในไฟล์');
        assert.deepEqual(JSON.parse(node(N.parser).parameters.inputSchema), JSON.parse(src('schemas/ad-recommend-output.json')));
        for (const n of [N.build, N.check]) assert.ok(node(n).parameters.jsCode.includes(modSrc), n + ' ต้องฝังโค้ดล่าสุดจาก ad-recommend.js');
        assert.ok(node(N.build).parameters.jsCode.includes(`$('${cfg}')`));
        assert.ok(node(N.check).parameters.jsCode.includes(`$('${analyze}')`));
        assert.equal(node(cfg).parameters.assignments.assignments.filter(a => a.name === 'enable_ai_recommend').length, 1);
      });
      await step(`${path.basename(file)} · ${analyze}: sticky AI ไม่ทับ sticky อื่น และมีแต่ node ของ AI`, async () => {
        const note = node(N.note), [nx, ny] = note.position, nw = note.parameters.width, nh = note.parameters.height;
        assert.equal(note.parameters.color, 6);
        const inRect = ([x, y]) => x >= nx && x < nx + nw && y >= ny && y < ny + nh;
        const ours = new Set(Object.values(N));
        for (const n of wf.nodes) {
          if (n.type === 'n8n-nodes-base.stickyNote') {
            if (n.name === N.note || n.name.startsWith('Label: ')) continue;
            const [sx, sy] = n.position, sw = n.parameters.width || 240, sh = n.parameters.height || 160;
            assert.ok(!(sx < nx + nw && sx + sw > nx && sy < ny + nh && sy + sh > ny), 'sticky ทับกัน: ' + n.name);
          } else if (inRect(n.position)) assert.ok(ours.has(n.name), 'node อื่นอยู่ในกล่อง AI: ' + n.name);
        }
      });
    }
  }

  // ---------- รันโค้ดจริงใน Code node แล้วส่งเข้า mock ----------
  const wf = JSON.parse(src(files[2][0]));
  const code = n => wf.nodes.find(x => x.name === n).parameters.jsCode;
  const outputs = { 'Pipeline Config': [{ json: { enable_ai_recommend: true } }], 'Analyze Ad Performance': [{ json: analysis }] };
  const $ = name => ({ first: () => (outputs[name] || [])[0], all: () => outputs[name] || [] });
  const run = async (name, items) => { const out = await new Function('$', '$input', '$now', `return (async () => {\n${code(name)}\n})();`)($, { all: () => items, first: () => items[0] }, { toISO: () => NOW.now }); outputs[name] = out; return out; };
  const N = aiNames('');
  let final;
  await step('Code node: Build AI Input → (AI จำลอง) → Check AI Output', async () => {
    const b = (await run(N.build, [{ json: analysis }]))[0].json;
    assert.deepEqual(b, JSON.parse(JSON.stringify(input)));
    final = (await run(N.check, [{ json: { output: goodOut() } }]))[0].json;
    assert.equal(final.ai.status, 'ok'); assert.equal(final.recommendations.length, 2); assert.equal(final.ai.checked_at, NOW.now);
  });
  await step('Code node: enable_ai_recommend = false → skip ไม่เรียก AI', async () => {
    outputs['Pipeline Config'] = [{ json: { enable_ai_recommend: false } }];
    const b = (await run(N.build, [{ json: analysis }]))[0].json;
    assert.match(b.skip_reason, /enable_ai_recommend/);
    assert.equal((await run(N.check, [{ json: b }]))[0].json.ai.status, 'skipped');
  });
  await step('POST /analyses รับผลที่มีคำแนะนำ และอ่านกลับได้', async () => {
    const { server, db } = require(path.join(ROOT, 'smartboss-mock', 'server.js'));
    await new Promise(r => server.listen(0, r));
    const base = `http://127.0.0.1:${server.address().port}`, H = { 'content-type': 'application/json', authorization: 'Bearer sbads_ai_rec_test' };
    try {
      const r = await fetch(base + '/api/agent/ads/analyses', { method: 'POST', headers: H, body: JSON.stringify(final) });
      const j = await r.json(); assert.equal(r.status, 200, JSON.stringify(j));
      const back = await fetch(`${base}/api/agent/ads/analyses/${j.id}`, { headers: H }).then(x => x.json());
      assert.equal(back.analysis.recommendations.length, 2); assert.equal(back.analysis.ai.status, 'ok');
    } finally { server.close(); db.close(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); }
  });

  console.log(`\nผ่าน ${pass} ข้อ`);
})().catch(e => { console.error('✗', e); process.exit(1); });
