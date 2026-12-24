// ทดสอบ workflow ของ workflows 2.1 โดยไม่ต้องมี n8n / Google / OpenAI
// - เปิดเว็บ 2.1 ในโปรเซสนี้กับฐานข้อมูลชั่วคราวบน Postgres ของ compose (127.0.0.1:5433) แล้วใส่ข้อมูลตัวอย่าง
// - รันโค้ดใน Code node ของ W3 / W5 จริง (ดึง jsCode จากไฟล์ JSON) โดยจำลอง $('node') และคำตอบของ AI
// - ตรวจกติกา: :mutate มีแค่ Mutate Google Ads (W4) และ Validate With Google ที่ validateOnly ตายตัว
// ใช้: node workflows-2.1/test-workflows.js   (ต้องเปิด compose ไว้ และ npm install ใน web/ แล้ว)
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { checkProposals, buildAiInput: buildAiInputFn, fitGroup, groupThemes } = require('./code/w3-proposals.js');

const W = f => JSON.parse(fs.readFileSync(path.join(__dirname, 'workflows', f), 'utf8'));
const w3 = W('separate/w3-weekly-ai.json'), w4 = W('separate/w4-execute.json'), w5 = W('w5-error.json'), w1 = W('separate/w1-sync.json'), all = W('w-all-in-one.json');
let pass = 0;
const step = async (name, fn) => { await fn(); pass++; console.log('  ✓', name); };

// จำลองสภาพแวดล้อมของ Code node: runs = { 'ชื่อ node': [[json ของ run 0], [json ของ run 1], ...] }
async function runCode(wf, nodeName, { runs = {}, input = [], runIndex = 0 } = {}) {
  const node = wf.nodes.find(n => n.name === nodeName);
  if (!node) throw new Error('ไม่มี node ' + nodeName);
  // { __item: i, json } = ผลที่มาจากรายการที่ i ของ node ก่อนหน้า (pairedItem)
  const wrap = x => (x && x.__item !== undefined ? { json: x.json, pairedItem: { item: x.__item } } : { json: x });
  const $ = name => {
    const r = runs[name];
    if (!r) throw new Error(`node ${name} ยังไม่ได้รัน`);
    const pick = (b, i) => r[i === undefined ? r.length - 1 : i];
    return { isExecuted: true, first: (b, i) => ({ json: pick(b, i)[0] }), all: (b, i) => pick(b, i).map(wrap), item: { json: pick()[0] } };
  };
  const $input = { first: () => ({ json: input[0] }), all: () => input.map((x, i) => ({ json: x && x.__item !== undefined ? x.json : x, pairedItem: { item: i } })) }; // เหมือน n8n: ขาเข้าถูกเขียนลำดับใหม่
  const $now = { toISO: () => new Date().toISOString() };
  const fn = new Function('$', '$input', '$runIndex', '$now', '$json', `return (async () => {\n${node.parameters.jsCode}\n})();`);
  if (node.parameters.mode === 'runOnceForEachItem') return [(await fn($, $input, runIndex, $now, input[0])).json];
  return (await fn($, $input, runIndex, $now, input[0])).map(x => x.json);
}

(async () => {
  // ---------- เว็บ + Postgres ชั่วคราว ----------
  const envPw = (() => { try { return /^POSTGRES_PASSWORD=(.*)$/m.exec(fs.readFileSync(path.join(__dirname, '.env'), 'utf8'))[1].trim(); } catch { return ''; } })();
  const ADMIN = process.env.TEST_ADMIN_URL || `postgres://smartboss:${envPw}@127.0.0.1:5433/smartboss`;
  const DB = 'sbwf_' + Date.now();
  process.env.DATABASE_URL = ADMIN.replace(/\/[^/]*$/, '/' + DB);
  process.env.SMARTBOSS_API_TOKEN = 'sbads_test';
  const { Client } = require('./web/node_modules/pg');
  const admin = async sql => { const c = new Client({ connectionString: ADMIN }); await c.connect(); try { await c.query(sql); } finally { await c.end(); } };
  await admin('CREATE DATABASE ' + DB);
  const web = require('./web/server.js');
  let cleaned = false;
  const cleanup = async () => { if (cleaned) return; cleaned = true; web.server.close(); await web.flushKv(); await web.pool.end(); await admin(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`); };
  try {
    await web.init();
    await new Promise(r => web.server.listen(0, r));
    const base = `http://127.0.0.1:${web.server.address().port}/api/agent/ads`;
    const api = async (method, p, body) => { const r = await fetch(base + p, { method, headers: { authorization: 'Bearer sbads_test', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json() }; };

    const CID = '1112223333';
    const y = new Date(Date.now() + 7 * 3600e3 - 864e5).toISOString().slice(0, 10);
    const day = n => { const d = new Date(y + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
    const camps = [
      { campaign_id: '101', name: 'Pool Villa Pattaya', budget: 1000, cost: 900, conv: 4, budget_resource: `customers/${CID}/campaignBudgets/9001`, budget_reference_count: 1 },
      { campaign_id: '102', name: 'Shared Budget Camp', budget: 500, cost: 450, conv: 1, budget_resource: `customers/${CID}/campaignBudgets/9002`, budget_reference_count: 3 }
    ];
    const rows = [], kws = [], terms = [], ags = [], adRows = [];
    for (let n = 30; n >= 0; n--) {
      for (const c of camps) rows.push({ campaign_id: c.campaign_id, name: c.name, status: 'ENABLED', channel_type: 'SEARCH', bidding_strategy_type: 'MANUAL_CPC', budget_resource: c.budget_resource, budget_reference_count: c.budget_reference_count, daily_budget_micros: c.budget * 1e6, date: day(n), impressions: c.cost * 9, clicks: Math.round(c.cost / 6), cost: c.cost, conversions: c.conv });
      kws.push({ criterion_id: '7001', ad_group_id: '501', campaign_id: '101', text: 'พูลวิลล่า ฟรี', match_type: 'BROAD', status: 'ENABLED', cpc_bid_micros: 5000000, date: day(n), impressions: 300, clicks: 10, cost: 120, conversions: 0 });
      // กลุ่มโฆษณา 2 กลุ่มในแคมเปญ 101 · โฆษณา 2 ชิ้นในกลุ่ม 501 (ชิ้น 8002 ใช้เงินแต่ไม่ได้ลูกค้า)
      ags.push({ ad_group_id: '501', campaign_id: '101', name: 'พัทยา', status: 'ENABLED', date: day(n), impressions: 2000, clicks: 100, cost: 600, conversions: 3 });
      ags.push({ ad_group_id: '502', campaign_id: '101', name: 'กลุ่มทดลอง', status: 'ENABLED', date: day(n), impressions: 900, clicks: 50, cost: 300, conversions: 1 });
      adRows.push({ ad_id: '8001', ad_group_id: '501', campaign_id: '101', name: 'พูลวิลล่าพัทยา | จองตรงถูกกว่า', ad_type: 'RESPONSIVE_SEARCH_AD', status: 'ENABLED', date: day(n), impressions: 1500, clicks: 80, cost: 450, conversions: 3 });
      adRows.push({ ad_id: '8002', ad_group_id: '501', campaign_id: '101', name: 'บ้านพักพัทยา | ราคาพิเศษ', ad_type: 'RESPONSIVE_SEARCH_AD', status: 'ENABLED', date: day(n), impressions: 500, clicks: 20, cost: 150, conversions: 0 });
      // คำค้นที่ได้ลูกค้าดี (CPA ฿30 ถูกกว่าแคมเปญ) และยังไม่เป็นคีย์เวิร์ด → เสนอเพิ่มเป็นคีย์เวิร์ดได้
      terms.push({ search_term: 'พูลวิลล่า พัทยา ติดทะเล', ad_group_id: '501', campaign_id: '101', date: day(n), impressions: 80, clicks: 6, cost: 30, conversions: 1 });
      terms.push({ search_term: 'พูลวิลล่า ราคาถูก ฟรี', ad_group_id: '501', campaign_id: '101', date: day(n), impressions: 100, clicks: 2, cost: 40, conversions: 0 });
    }
    await api('POST', '/accounts', { accounts: [{ customer_id: CID, name: 'Test', currency_code: 'THB' }] });
    await api('POST', '/ingest/campaigns', { customer_id: CID, rows });
    await api('POST', '/ingest/keywords', { customer_id: CID, rows: kws });
    await api('POST', '/ingest/ad-groups', { customer_id: CID, rows: ags });
    assert.equal((await api('POST', '/ingest/ads', { customer_id: CID, rows: adRows })).status, 200);
    await api('POST', '/ingest/search-terms', { customer_id: CID, rows: terms });
    await api('POST', '/ingest/complete', { customer_id: CID, from: day(30), to: y, status: 'success' });
    const report = (await api('GET', `/report?customer_id=${CID}&from=${day(27)}&to=${y}&compare=previous`)).body;
    const compare = (await api('GET', `/compare?platform=google&customer_id=${CID}`)).body;
    const cfg = { smartboss_base_url: base, customer_id: CID, enable_ai: true, max_revisions: 2, star_score: 80, min_score: 50, max_change_pct: 30, min_clicks: 30, max_cards: 10 };

    let input;
    await step('เว็บ: /report มี budget_resource + budget_shared (W1 ส่งมาใน extra)', async () => {
      const c101 = report.campaigns.find(c => c.campaign_id === '101'), c102 = report.campaigns.find(c => c.campaign_id === '102');
      assert.equal(c101.budget_resource, `customers/${CID}/campaignBudgets/9001`); assert.equal(c101.budget_shared, false); assert.equal(c102.budget_shared, true);
      assert.equal(c101.daily_budget, 1000);
    });
    await step('W3 Build AI Input: ข้อมูลย่อ + resource งบไม่ส่งให้ AI', async () => {
      [input] = await runCode(w3, 'Build AI Input', { runs: { 'Workflow Config': [[cfg]], 'Get Report': [[report]], 'Get Compare': [[compare]] } });
      assert.equal(input.skip_reason, null); assert.equal(input.customer_id, CID);
      assert.equal(input.ai_input.campaigns.length, 2); assert.equal(input.ai_input.keywords[0].criterion_id, '7001');
      assert.ok(input.ai_input.trend && input.ai_input.trend.change_pct.avg_7d);
      assert.ok(!JSON.stringify(input.ai_input).includes('campaignBudgets/'));
      assert.equal(input.budget_resources['101'], `customers/${CID}/campaignBudgets/9001`);
    });
    await step('W3 Build AI Input: ปิด AI / ไม่มีข้อมูล → skip_reason', async () => {
      const [off] = await runCode(w3, 'Build AI Input', { runs: { 'Workflow Config': [[{ ...cfg, enable_ai: false }]], 'Get Report': [[report]], 'Get Compare': [[compare]] } });
      assert.match(off.skip_reason, /enable_ai/);
      const [none] = await runCode(w3, 'Build AI Input', { runs: { 'Workflow Config': [[cfg]], 'Get Report': [[{ campaigns: [] }]], 'Get Compare': [[{ date: null }]] } });
      assert.match(none.skip_reason, /W1 Sync/);
    });

    const c101 = input.ai_input.campaigns.find(c => c.campaign_id === '101');
    const kw = input.ai_input.keywords[0], term = input.ai_input.search_terms[0];
    const fmt = v => Number(v).toLocaleString('en-US');
    // แผน + อ้างอิง (AI เลือกแค่ source ค่าจริงโค้ดเติม) ใส่ให้ทุกข้อ ยกเว้นข้อที่ระบุเอง
    const P = x => ({ plan_th: 'แผนทดสอบของข้อนี้', references: [{ source: 'campaign.cost' }], ...x });
    const proposals = [
      { type: 'set_campaign_budget', campaign_id: '101', proposed_amount: 1200, reason_th: `ใช้เงิน ${fmt(c101.cost)} บาท ได้ ${c101.conversions} conversion จึงเพิ่มงบจาก ${fmt(1000)} เป็น ${fmt(1200)} บาท/วัน` },
      { type: 'set_campaign_budget', campaign_id: '101', proposed_amount: 1500, reason_th: `เพิ่มงบจาก ${fmt(1000)} เป็น ${fmt(1500)} บาท/วัน เพราะได้ผลดี` },
      { type: 'set_campaign_budget', campaign_id: '102', proposed_amount: 550, reason_th: 'เพิ่มงบเล็กน้อยจาก 500 เป็น 550 บาทต่อวัน' },
      { type: 'pause_keyword', campaign_id: '101', ad_group_id: '501', criterion_id: '7001', reason_th: `คีย์เวิร์ดนี้ใช้เงิน ${fmt(kw.cost)} บาท คลิก ${kw.clicks} ครั้ง ไม่มี conversion` },
      { type: 'add_negative_keywords', campaign_id: '101', keywords: [term.search_term, 'คำที่แต่งขึ้นเอง'], reason_th: `คำค้นนี้ใช้เงิน ${fmt(term.cost)} บาท ไม่มี conversion` },
      { type: 'pause_keyword', campaign_id: '101', ad_group_id: '501', criterion_id: '7001', reason_th: 'ใช้เงิน 9,999 บาท ไม่มี conversion เลย' },
      { type: 'remove_campaign', campaign_id: '101', reason_th: 'ลบแคมเปญนี้ทิ้งเพราะไม่คุ้มค่า' }
    ].map(P);
    proposals[0] = { ...proposals[0], plan_th: `เพิ่มงบรายวันจาก ${fmt(1000)} เป็น ${fmt(1200)} บาท`, references: [{ source: 'campaign.cpa' }, { source: 'account.cpa' }, { source: 'campaign.last_7d.cpa' }, { source: 'ไม่มีจริง' }], follow_up_th: 'ดู CPA อีก 7 วัน' };
    const reviews = [
      { index: 0, pass: true, score: 90, comment_th: 'ข้อมูลพอ' }, { index: 1, pass: true, score: 90, comment_th: 'ok' }, { index: 2, pass: true, score: 90, comment_th: 'ok' },
      { index: 3, pass: true, score: 70, comment_th: 'สมเหตุสมผล' }, { index: 4, pass: true, score: 40, comment_th: 'ผลกระทบไม่ชัด' }, { index: 5, pass: true, score: 90, comment_th: 'ok' }
    ];

    await step('W3 Collect Review: มีข้อไม่ผ่าน → ส่งกลับแก้จนครบ max_revisions · ครบแล้วยังไม่ผ่าน → แจ้งเตือน', async () => {
      const runs = { 'AI Optimizer': [[{ output: { proposals } }], [{ output: { proposals } }], [{ output: { proposals } }]], 'Workflow Config': [[cfg]] };
      const [r0] = await runCode(w3, 'Collect Review', { runs, input: [{ output: { reviews } }], runIndex: 0 });
      assert.equal(r0.round, 0); assert.equal(r0.revise, true); assert.equal(r0.max_revisions_reached, false); assert.deepEqual(r0.failed.map(f => f.index), [6]);
      const [r2] = await runCode(w3, 'Collect Review', { runs, input: [{ output: { reviews } }], runIndex: 2 });
      assert.equal(r2.revise, false); assert.equal(r2.max_revisions_reached, true); assert.equal(r2.max_revisions, 2);
      const [chkMax] = await runCode(w3, 'Check Proposals', { runs: { 'Workflow Config': [[cfg]], 'Build AI Input': [[input]], 'Build Optimizer Input': [[{ analyst_summary: 's' }]] }, input: [r2] });
      assert.equal(chkMax.max_revisions_reached, true); assert.equal(chkMax.reviewer_failed.length, 1);
      const [sumMax] = await runCode(w3, 'Build Summary', { input: [chkMax], runs: { 'Build AI Input': [[input]], 'Get Report': [[report]] } });
      assert.match(sumMax.body, /แก้ครบ 2 รอบแล้วยังไม่ผ่าน Reviewer 1 ข้อ/);
      await assert.rejects(runCode(w3, 'Collect Review', { runs, input: [{ output: 'ไม่ใช่ JSON' }] }), /schema/);
    });
    await step('W3 Prepare Revision: ส่ง feedback ของข้อที่ไม่ผ่าน', async () => {
      const [rv] = await runCode(w3, 'Prepare Revision', { runs: { 'Build Optimizer Input': [[{ ai_input: input.ai_input, findings: [], analyst_summary: 's' }]] }, input: [{ round: 0, proposals, failed: [{ index: 6, review: null }] }] });
      assert.equal(rv.round, 1); assert.equal(rv.previous_proposals.length, 7); assert.equal(rv.feedback[0].index, 6);
    });

    let checked;
    await step('W3 Check Proposals: ตีกลับข้อผิดกฎ · คะแนน → ⭐ / ปกติ / ไม่ส่ง', async () => {
      [checked] = await runCode(w3, 'Check Proposals', { runs: { 'Workflow Config': [[cfg]], 'Build AI Input': [[input]], 'Build Optimizer Input': [[{ analyst_summary: 'ภาพรวมปกติ' }]] }, input: [{ round: 1, proposals, reviews }] });
      const why = Object.fromEntries(checked.rejected.map(r => [r.index, r.reason]));
      assert.match(why[1], /เกินเพดาน 30%/);
      assert.match(why[2], /ใช้ร่วมหลายแคมเปญ/);
      assert.match(why[5], /9999|ซ้ำ/);
      assert.match(why[6], /ไม่อยู่ในรายการที่อนุญาต/);
      const budget = checked.cards.find(c => c.type === 'set_campaign_budget');
      assert.equal(budget.tier, 'star'); assert.equal(budget.score, 90); assert.match(budget.reason, /^⭐ แนะนำ/);
      assert.deepEqual(budget.before, { amount: 1000 }); assert.deepEqual(budget.proposed, { amount: 1200 });
      assert.equal(budget.validate.operations[0].update.resourceName, `customers/${CID}/campaignBudgets/9001`);
      assert.equal(budget.validate.operations[0].update.amountMicros, '1200000000');
      // อ้างอิง: ค่าเติมจากข้อมูลจริง · source ที่ไม่มีจริงถูกตัด · ขึ้นเป็นชิปแรกๆ ในการ์ด
      assert.deepEqual(budget.references.map(r => r.source), ['campaign.cpa', 'account.cpa', 'campaign.last_7d.cpa']);
      assert.equal(budget.references[0].value, c101.cpa); assert.equal(budget.references[1].value, input.ai_input.totals.cpa);
      assert.match(budget.references[1].label, /ทั้งบัญชี$/); assert.match(budget.references[1].period_th, /^ใน \d+ วัน$/); assert.match(budget.references[0].text, /^฿[\d,.]+$/);
      // อ่านเป็นประโยค: ชื่อ → ค่า → ช่วง
      assert.equal(budget.references[0].sentence, `ต้นทุนต่อลูกค้า (CPA) ของแคมเปญ ${budget.references[0].text} ${budget.references[0].period_th}`);
      assert.equal(budget.plan, 'เพิ่มงบรายวันจาก 1,000 เป็น 1,200 บาท'); assert.equal(budget.follow_up, 'ดู CPA อีก 7 วัน');
      assert.equal(budget.evidence[0].label, budget.references[0].label + ' ' + budget.references[0].period_th);
      const pk = checked.cards.find(c => c.type === 'pause_keyword');
      assert.equal(pk.tier, 'normal'); assert.equal(pk.validate.operations[0].update.resourceName, `customers/${CID}/adGroupCriteria/501~7001`);
      const neg = checked.discarded.find(c => c.type === 'add_negative_keywords');
      assert.ok(neg, 'คำเชิงลบคะแนน 40 < min_score 50 → ไม่ส่ง');
      assert.equal(neg.score, 40); assert.deepEqual(neg.proposed.keywords, [{ text: term.search_term, match_type: 'EXACT' }]);
      assert.ok(checked.cards.every(c => !c.validate.operations.some(o => 'remove' in o)));
    });
    await step('checkProposals: แคมเปญที่หยุดอยู่ → ไม่เสนอปรับอะไรในแคมเปญนั้น', async () => {
      const paused = JSON.parse(JSON.stringify(input));
      paused.ai_input.campaigns.find(c => c.campaign_id === '101').status = 'PAUSED';
      const r = checkProposals(paused, [P({ type: 'set_campaign_budget', campaign_id: '101', proposed_amount: 1100, reason_th: 'เพิ่มงบเพราะได้ผลดีมาก', references: [{ source: 'campaign.cpa' }] })], [{ index: 0, pass: true, score: 90 }]);
      assert.equal(r.cards.length, 0); assert.match(r.rejected[0].reason, /ไม่ได้เปิดอยู่/);
    });
    await step('checkProposals: อ้าง CPA ทั้งบัญชีในเหตุผลได้ (เคสจริง 58.94 เคยถูกตีกลับ) · ไม่มีแผน/อ้างอิง → ตีกลับ', async () => {
      const acpa = input.ai_input.totals.cpa;
      const ok = checkProposals(input, [P({ type: 'set_campaign_budget', campaign_id: '101', proposed_amount: 1100, reason_th: `CPA ${c101.cpa} บาท ต่ำกว่าค่าเฉลี่ยบัญชี ${acpa} บาท`, references: [{ source: 'campaign.cpa' }, { source: 'account.cpa' }] })], [{ index: 0, pass: true, score: 90 }]);
      assert.equal(ok.rejected.length, 0, JSON.stringify(ok.rejected)); assert.equal(ok.cards.length, 1);
      const bad = checkProposals(input, [
        { type: 'set_campaign_budget', campaign_id: '101', proposed_amount: 1100, reason_th: 'เพิ่มงบเพราะได้ผลดีมาก' },
        P({ type: 'set_campaign_budget', campaign_id: '101', proposed_amount: 1100, reason_th: 'เพิ่มงบเพราะได้ผลดีมาก', references: [{ source: 'ไม่มีจริง' }] })
      ], [{ index: 0, pass: true, score: 90 }, { index: 1, pass: true, score: 90 }]);
      assert.match(bad.rejected[0].reason, /แผน/); assert.match(bad.rejected[1].reason, /อ้างอิง/);
      assert.ok(input.ai_input.campaigns.some(c => c.last_7d_avg_per_day), 'มีค่าเฉลี่ย 7 วันล่าสุดต่อแคมเปญ');
    });
    await step('ทุกระดับ: หยุดแคมเปญ / หยุดกลุ่มโฆษณา / หยุดโฆษณา → การ์ด + คำสั่งตรวจที่ถูก collection · กันหยุดจนไม่เหลือ', async () => {
      assert.ok(input.ai_input.ads.some(a => a.ad_id === '8002')); assert.ok(input.ai_input.ad_groups.some(g => g.ad_group_id === '502'));
      const r = checkProposals(input, [
        P({ type: 'pause_ad', campaign_id: '101', ad_group_id: '501', ad_id: '8002', reason_th: 'โฆษณาชิ้นนี้ใช้เงินแต่ไม่ได้ลูกค้าเลย', references: [{ source: 'ad.cost' }, { source: 'ad.conversions' }, { source: 'ad_group.cpa' }] }),
        P({ type: 'pause_ad_group', campaign_id: '101', ad_group_id: '502', reason_th: 'กลุ่มนี้ได้ลูกค้าน้อยกว่ากลุ่มอื่น', references: [{ source: 'ad_group.cpa' }, { source: 'campaign.cpa' }] }),
        P({ type: 'pause_campaign', campaign_id: '102', reason_th: 'แคมเปญนี้ได้ลูกค้าน้อยมากเทียบกับเงิน', references: [{ source: 'campaign.cpa' }, { source: 'account.cpa' }] }),
        P({ type: 'pause_ad', campaign_id: '101', ad_group_id: '501', ad_id: '9999', reason_th: 'โฆษณาที่ไม่มีอยู่จริงในข้อมูล' })
      ], [0, 1, 2, 3].map(i => ({ index: i, pass: true, score: 90 })));
      const by = t => r.cards.concat(r.discarded).find(c => c.type === t);
      assert.equal(by('pause_ad').validate.collection, 'adGroupAds'); assert.equal(by('pause_ad').validate.operations[0].update.resourceName, `customers/${CID}/adGroupAds/501~8002`);
      assert.equal(by('pause_ad').target_id, '8002'); assert.equal(by('pause_ad').level, 'ad'); assert.ok(by('pause_ad').references.some(x => x.source === 'ad.cost'));
      assert.equal(by('pause_ad_group').validate.collection, 'adGroups'); assert.equal(by('pause_ad_group').ad_group_name, 'กลุ่มทดลอง');
      // AI เสนอหยุดทั้งแคมเปญไม่ได้แล้ว (ตกลง 2026-12-18)
      assert.ok(!by('pause_campaign')); assert.ok(r.rejected.some(x => x.type === 'pause_campaign' && /ไม่อยู่ในรายการที่อนุญาต/.test(x.reason)));
      assert.ok(r.rejected.some(x => /ไม่พบโฆษณา 9999/.test(x.reason)));
      // W4: หยุดโฆษณา → อ่านค่าจริง → คำสั่ง adGroupAds (validate_only) · เหลือชิ้นเดียว → ไม่ยิง
      const w4cfg = w4.nodes.find(n => n.name === 'Workflow Config').parameters.assignments.assignments.reduce((o, a) => ({ ...o, [a.name]: a.value }), {});
      const item = { source: 'human', proposal_id: 'p1', customer_id: CID, campaign_id: '101', ad_group_id: '501', criterion_id: '8002', change_type: 'pause_ad' };
      const [rq] = await runCode(w4, 'Build Read Request', { input: [item] });
      assert.match(rq.read_query, /FROM ad_group_ad WHERE ad_group.id = 501/);
      const two = { results: [{ adGroupAd: { ad: { id: '8001' }, status: 'ENABLED' } }, { adGroupAd: { ad: { id: '8002' }, status: 'ENABLED' } }] };
      const [ok] = await runCode(w4, 'Check Current Value', { runs: { 'Workflow Config': [[w4cfg]], 'Build Read Request': [[rq]] }, input: [two] });
      assert.equal(ok.matches, true); assert.equal(ok.mutate.collection, 'adGroupAds'); assert.equal(ok.mutate.body.validateOnly, true);
      const [one] = await runCode(w4, 'Check Current Value', { runs: { 'Workflow Config': [[w4cfg]], 'Build Read Request': [[rq]] }, input: [{ results: [two.results[1]] }] });
      assert.equal(one.matches, false); assert.match(one.stale_error, /ไม่เหลือโฆษณา/);
      // หยุดแคมเปญที่คนอนุมัติ: ไม่ติด Budget Guard
      const [rc] = await runCode(w4, 'Build Read Request', { input: [{ ...item, change_type: 'pause_campaign', campaign_id: '102' }] });
      const [pc] = await runCode(w4, 'Check Current Value', { runs: { 'Workflow Config': [[w4cfg]], 'Build Read Request': [[rc]] }, input: [{ results: [{ campaign: { status: 'ENABLED' } }] }] });
      assert.equal(pc.matches, true, pc.stale_error); assert.equal(pc.mutate.collection, 'campaigns');
    });
    await step('เพิ่มคีย์เวิร์ดจากคำค้น + ปรับ bid (Manual CPC) → การ์ดและคำสั่งถูก · W4 เพิ่มเฉพาะคำที่ยังไม่มี', async () => {
      assert.ok(input.ai_input.converting_terms.some(t => t.search_term === 'พูลวิลล่า พัทยา ติดทะเล'));
      assert.ok(!input.ai_input.converting_terms.some(t => t.search_term === 'พูลวิลล่า ราคาถูก ฟรี'), 'คำที่ไม่ได้ลูกค้าไม่อยู่ในรายการ');
      assert.equal(input.ai_input.keywords.find(k => k.criterion_id === '7001').cpc_bid, 5);
      const r = checkProposals(input, [
        P({ type: 'add_keywords', campaign_id: '101', ad_group_id: '501', keywords: ['พูลวิลล่า พัทยา ติดทะเล', 'คำที่แต่งเอง'], reason_th: 'คำค้นนี้ได้ลูกค้าคุ้มกว่าแคมเปญ', references: [{ source: 'new_keywords.cpa' }, { source: 'campaign.cpa' }] }),
        P({ type: 'set_keyword_bid', campaign_id: '101', ad_group_id: '501', criterion_id: '7001', proposed_bid: 4, reason_th: 'ลด bid เพราะยังไม่ได้ลูกค้า', references: [{ source: 'keyword.cpc_bid' }, { source: 'keyword.cost' }] }),
        P({ type: 'set_keyword_bid', campaign_id: '101', ad_group_id: '501', criterion_id: '7001', proposed_bid: 9, reason_th: 'เพิ่ม bid แรงเกินเพดาน' }),
        P({ type: 'add_keywords', campaign_id: '101', ad_group_id: '501', keywords: ['พูลวิลล่า ราคาถูก ฟรี'], reason_th: 'คำที่ไม่ได้ลูกค้าเลย' })
      ], [0, 1, 2, 3].map(i => ({ index: i, pass: true, score: 90 })));
      const all = r.cards.concat(r.discarded), add = all.find(c => c.type === 'add_keywords'), bid = all.find(c => c.type === 'set_keyword_bid');
      assert.deepEqual(add.proposed.keywords, [{ text: 'พูลวิลล่า พัทยา ติดทะเล', match_type: 'PHRASE' }]); assert.deepEqual(add.dropped_keywords, ['คำที่แต่งเอง']);
      assert.equal(add.validate.operations[0].create.adGroup, `customers/${CID}/adGroups/501`); assert.equal(add.validate.operations[0].create.keyword.matchType, 'PHRASE'); assert.equal(add.level, 'keyword');
      assert.ok(add.references.some(x => x.source === 'new_keywords.cpa' && x.value === 30));
      const posted = await api('POST', '/proposals', (({ validate, ...card }) => card)(add));
      assert.equal(posted.status, 200, JSON.stringify(posted.body));
      // 401 บอกว่าผิดตรงไหน (ไม่โชว์ token)
      const e401 = async h => (await fetch(base + '/report', { headers: h }).then(x => x.json())).error;
      assert.match(await e401({}), /ไม่มี header Authorization/);
      assert.match(await e401({ authorization: 'sbads_test' }), /ขึ้นต้นด้วย "Bearer "/);
      assert.match(await e401({ authorization: 'Bearer wrong' }), /token ไม่ตรง/);
      assert.ok(!(await e401({ authorization: 'Bearer wrong' })).includes('sbads_test'));
      assert.deepEqual(bid.before, { cpc_bid: 5 }); assert.deepEqual(bid.proposed, { cpc_bid: 4 }); assert.equal(bid.validate.operations[0].update.cpcBidMicros, '4000000');
      assert.ok(r.rejected.some(x => x.type === 'set_keyword_bid' && /เกินเพดาน/.test(x.reason)));
      assert.ok(r.rejected.some(x => x.type === 'add_keywords' && /ไม่ตรงกับคำค้นที่ได้ลูกค้า/.test(x.reason)));
      // แคมเปญที่ Google ประมูลให้เอง → ปรับ bid ไม่ได้
      const auto = JSON.parse(JSON.stringify(input)); auto.ai_input.campaigns.find(c => c.campaign_id === '101').bidding = 'MAXIMIZE_CONVERSIONS';
      assert.match(checkProposals(auto, [P({ type: 'set_keyword_bid', campaign_id: '101', ad_group_id: '501', criterion_id: '7001', proposed_bid: 4, reason_th: 'ลด bid ในแคมเปญอัตโนมัติ' })], [{ index: 0, pass: true, score: 90 }]).rejected[0].reason, /Manual CPC/);
      // W4: เพิ่มเฉพาะคำที่ยังไม่มีในกลุ่ม · มีครบแล้ว = stale
      const w4cfg = w4.nodes.find(n => n.name === 'Workflow Config').parameters.assignments.assignments.reduce((o, a) => ({ ...o, [a.name]: a.value }), {});
      const item = { source: 'human', proposal_id: 'p2', customer_id: CID, campaign_id: '101', ad_group_id: '501', change_type: 'add_keywords', negatives: [{ text: 'พูลวิลล่า พัทยา ติดทะเล', match_type: 'PHRASE' }, { text: 'พูลวิลล่า ฟรี', match_type: 'PHRASE' }] };
      const [rq] = await runCode(w4, 'Build Read Request', { input: [item] });
      assert.match(rq.read_query, /ad_group.id = 501/);
      const have = { results: [{ adGroupCriterion: { keyword: { text: 'พูลวิลล่า ฟรี', matchType: 'PHRASE' } } }] };
      const runs = { 'Workflow Config': [[w4cfg]], 'Build Read Request': [[rq]] };
      const [ok] = await runCode(w4, 'Check Current Value', { runs, input: [have] });
      assert.equal(ok.matches, true); assert.equal(ok.mutate.collection, 'adGroupCriteria'); assert.equal(ok.mutate.body.operations.length, 1);
      assert.equal(ok.mutate.body.operations[0].create.keyword.text, 'พูลวิลล่า พัทยา ติดทะเล'); assert.equal(ok.mutate.body.validateOnly, true);
      const [dup] = await runCode(w4, 'Check Current Value', { runs, input: [{ results: [...have.results, { adGroupCriterion: { keyword: { text: 'พูลวิลล่า พัทยา ติดทะเล', matchType: 'PHRASE' } } }] }] });
      assert.equal(dup.matches, false); assert.match(dup.stale_error, /มีอยู่แล้ว/);
    });
    await step('ธีมกลุ่มโฆษณา: คำค้นสถานที่ไปกลุ่ม Location ของที่นั้น ไม่ไปกลุ่ม ราคาถูก · ไม่มีกลุ่มรองรับ → ไม่เสนอ (บทสรุป) · มีเป็นคีย์เวิร์ดแล้ว → ไม่เสนอ', async () => {
      const rep = {
        account: { customer_id: '1234567890' },
        campaigns: [{ campaign_id: '11', name: 'BP_Search-Location', cost: 1000, conversions: 20, cpa: 50, status: 'ENABLED' }, { campaign_id: '12', name: 'BP_Search-Category', cost: 1000, conversions: 20, cpa: 50, status: 'ENABLED' }],
        ad_groups: [{ ad_group_id: '21', campaign_id: '11', name: 'บางแสน' }, { ad_group_id: '22', campaign_id: '11', name: 'พัทยา' }, { ad_group_id: '23', campaign_id: '12', name: 'ราคาถูก' }, { ad_group_id: '24', campaign_id: '12', name: 'ราคาถูก_ENG' }],
        keywords: [
          ...['พูลวิลล่า บางแสน', 'บ้านพัก บางแสน', 'ที่พัก บางแสน'].map((text, i) => ({ criterion_id: '31' + i, ad_group_id: '21', campaign_id: '11', text, match_type: 'PHRASE', status: 'ENABLED' })),
          ...['พูลวิลล่า พัทยา', 'pattaya pool villa', 'ที่พัก พัทยา'].map((text, i) => ({ criterion_id: '32' + i, ad_group_id: '22', campaign_id: '11', text, match_type: 'PHRASE', status: 'ENABLED' })),
          ...['พูลวิลล่า ราคาถูก', 'บ้านพัก ราคาถูก', 'ที่พัก ราคาถูก'].map((text, i) => ({ criterion_id: '33' + i, ad_group_id: '23', campaign_id: '12', text, match_type: 'BROAD', status: 'ENABLED' })),
          { criterion_id: '340', ad_group_id: '24', campaign_id: '12', text: 'cheap pool villa', match_type: 'BROAD', status: 'ENABLED' }
        ],
        // ทุกคำค้นเกิดในกลุ่ม ราคาถูก (BROAD จับได้) — เคสจริงการ์ด ADS-2569-0006
        search_terms: ['พูล วิลล่า บาง แสน', 'พูล วิลล่า บาง แสน อ่าง ศิลา', 'พูล วิลล่า ชลบุรี', 'พูลวิลล่า ราคาถูก บางแสน', 'ที่พัก พัทยา', 'cheap pool villa pattaya'].map(search_term => ({ search_term, campaign_id: '12', ad_group_id: '23', cost: 60, clicks: 20, conversions: 3, cpa: 20 }))
      };
      const th = groupThemes(rep);
      assert.deepEqual(th.find(g => g.name === 'ราคาถูก').intent, ['ราคาถูก']);
      assert.ok(th.find(g => g.name === 'พัทยา').intent.includes('pattaya'), 'ชื่ออังกฤษของสถานที่นับเป็นธีมของกลุ่ม Location');
      const fit = t => fitGroup(t, th)?.name || null;
      assert.equal(fit('พูล วิลล่า บาง แสน'), 'บางแสน', 'เว้นวรรคต่างกันก็ตรง');
      assert.equal(fit('pool villa bangsaen'), 'บางแสน');
      assert.equal(fit('พูลวิลล่า ราคาถูก บางแสน'), 'ราคาถูก', 'มีคำเจตนา → กลุ่ม Category');
      assert.equal(fit('cheap pool villa pattaya'), 'ราคาถูก_ENG', 'คำอังกฤษ → กลุ่ม _ENG');
      assert.equal(fit('พูล วิลล่า ชลบุรี'), null);
      const inp = buildAiInputFn(rep, null, {});
      const ct = new Map(inp.ai_input.converting_terms.map(t => [t.search_term, t.ad_group_name]));
      assert.equal(ct.get('พูล วิลล่า บาง แสน อ่าง ศิลา'), 'บางแสน');
      assert.ok(!ct.has('พูล วิลล่า บาง แสน'), 'ตรงกับคีย์เวิร์ด "พูลวิลล่า บางแสน" ที่มีอยู่แล้ว (ไม่สนเว้นวรรค) → ไม่เสนอ');
      assert.ok(!ct.has('ที่พัก พัทยา'), 'เป็นคีย์เวิร์ดอยู่แล้ว (กลุ่มไหนก็ตาม) → ไม่เสนอ');
      assert.deepEqual(inp.ai_input.unplaced_terms.map(t => t.search_term), ['พูล วิลล่า ชลบุรี']);
      // AI เสนอผิดกลุ่ม (แบบการ์ดเดิม) → ตีกลับพร้อมบอกกลุ่มที่ถูก · คำไม่มีกลุ่มรองรับ → ตีกลับ · กลุ่มถูก → ได้การ์ด
      const r = checkProposals(inp, [
        P({ type: 'add_keywords', campaign_id: '12', ad_group_id: '23', keywords: ['พูล วิลล่า บาง แสน อ่าง ศิลา'], reason_th: 'คำค้นได้ลูกค้าคุ้ม', references: [{ source: 'new_keywords.cpa' }, { source: 'campaign.cpa' }] }),
        P({ type: 'add_keywords', campaign_id: '12', ad_group_id: '23', keywords: ['พูล วิลล่า ชลบุรี'], reason_th: 'คำค้นได้ลูกค้าคุ้ม', references: [{ source: 'new_keywords.cpa' }, { source: 'campaign.cpa' }] }),
        P({ type: 'add_keywords', campaign_id: '11', ad_group_id: '21', keywords: ['พูล วิลล่า บาง แสน อ่าง ศิลา'], reason_th: 'คำค้นได้ลูกค้าคุ้ม', references: [{ source: 'new_keywords.cpa' }, { source: 'campaign.cpa' }] })
      ], [0, 1, 2].map(i => ({ index: i, pass: true, score: 90 })));
      assert.match(r.rejected.find(x => x.index === 0)?.reason || r.rejected[0].reason, /ควรอยู่กลุ่ม "บางแสน"/);
      assert.ok(r.rejected.some(x => /ยังไม่มีกลุ่มที่ธีมตรง/.test(x.reason)));
      const ok = r.cards.concat(r.discarded).find(c => c.type === 'add_keywords');
      assert.equal(ok?.ad_group_id, '21'); assert.equal(ok.campaign_id, '11');
      // บทสรุปรายสัปดาห์บอกคำที่ไม่มีกลุ่มรองรับ
      assert.match(w3.nodes.find(n => n.name === 'Build Summary').parameters.jsCode, /ยังไม่มีกลุ่มโฆษณาที่ธีมตรง/);
    });
    await step('checkProposals: ตัวเลขแต่งขึ้น / คีย์เวิร์ดไม่มีจริง / Reviewer ไม่ผ่าน → ตีกลับ', async () => {
      const r = checkProposals(input, [
        { type: 'set_campaign_budget', campaign_id: '101', proposed_amount: 1100, reason_th: 'ยอดขายเพิ่มขึ้น 4,321 บาท จึงควรเพิ่มงบ' },
        { type: 'pause_keyword', campaign_id: '101', ad_group_id: '501', criterion_id: '9999', reason_th: 'คีย์เวิร์ดนี้ไม่ได้ผลเลยสักนิด' },
        { type: 'set_campaign_budget', campaign_id: '101', proposed_amount: 1100, reason_th: 'เพิ่มงบจาก 1,000 เป็น 1,100 บาท' }
      ].map(P), [{ index: 0, pass: true, score: 90 }, { index: 1, pass: true, score: 90 }, { index: 2, pass: false, score: 20, comment_th: 'ไม่มีหลักฐาน' }]);
      assert.equal(r.cards.length, 0);
      assert.match(r.rejected[0].reason, /4321/); assert.match(r.rejected[1].reason, /ไม่พบคีย์เวิร์ด/); assert.match(r.rejected[2].reason, /Reviewer ไม่ผ่าน/);
    });

    const created = [];
    await step('W3 Create Approval Card (expression จริงใน node) → เว็บรับการ์ด · การ์ดแรกผ่านทางจำลอง', async () => {
      const expr = w3.nodes.find(n => n.name === 'Create Approval Card').parameters.jsonBody.replace(/^=\{\{/, '').replace(/\}\}$/, '');
      const evalBody = (card, json) => JSON.parse(new Function('$', '$json', 'return ' + expr)(() => ({ item: { json: card } }), json));
      for (const [i, card] of checked.cards.entries()) {
        const body = evalBody(card, i === 0 ? { simulated: true } : {}); // 0 = มาจาก Simulate Validate · อื่น = Google ตอบผ่าน
        assert.equal(body.validate, undefined); assert.equal(body.simulated, i === 0); assert.equal(body.validated_by_google, i !== 0);
        if (i === 0) assert.ok(body.evidence.some(e => /จำลอง/.test(e.label)));
        const r = await api('POST', '/proposals', body);
        assert.equal(r.status, 200, JSON.stringify(r.body)); created.push(r.body);
      }
      const p = (await api('GET', '/proposals/' + created[0].id)).body.proposal;
      assert.equal(p.campaign_id, '101'); assert.equal(p.score, 90); assert.equal(p.tier, 'star'); assert.equal(p.validate, undefined);
      assert.match(p.reason, /⭐/); assert.equal(p.simulated, true);
      const card = (await fetch(base.replace('/api/agent/ads', '') + '/ui/state').then(r => r.json())).messages?.find(m => m.proposal_id === created[0].id);
      if (card) assert.match(card.text, /🧪 จำลอง/);
    });
    await step('โหมดจำลองเป็นค่าเริ่มต้น: W3 / W4 google_write_mode = simulate', async () => {
      const cfg = wf => wf.nodes.find(n => n.name === 'Workflow Config').parameters.assignments.assignments.find(a => a.name === 'google_write_mode').value;
      assert.equal(cfg(w3), 'simulate'); assert.equal(cfg(w4), 'simulate');
      const next = (wf, n, i) => (wf.connections[n].main[i] || []).map(t => t.node);
      assert.deepEqual(next(w3, 'Simulate Google Write?', 0), ['Simulate Validate']); assert.deepEqual(next(w3, 'Simulate Google Write?', 1), ['Validate With Google']);
      assert.deepEqual(next(w4, 'Simulate Google Write?', 0), ['Result: Simulated']); assert.deepEqual(next(w4, 'Simulate Google Write?', 1), ['Mutate Google Ads']);
      assert.deepEqual(next(w4, 'Value Still Matches?', 0), ['Simulate Google Write?']);
    });
    await step('W3 Build Summary: นับการ์ด / ไม่ส่ง / ตีกลับ / Google ไม่ผ่าน', async () => {
      const [s] = await runCode(w3, 'Build Summary', { input: [checked], runs: { 'Create Approval Card': [created.map(c => ({ ok: true, ...c }))], 'Note Google Rejected': [[{ type: 'pause_keyword', campaign_name: 'X', error: 'INVALID' }]], 'Build AI Input': [[input]], 'Get Report': [[report]] } });
      assert.match(s.body, /ส่งการ์ดขออนุมัติ 2 ใบ \(⭐ 1\)/); assert.match(s.body, /ไม่ส่ง .* 1 ข้อ/); assert.match(s.body, /ตีกลับเพราะผิดกฎ 4 ข้อ/); assert.match(s.body, /Google ตรวจคำสั่งไม่ผ่าน 1 ข้อ/);
      assert.equal((await api('POST', '/summaries', s)).status, 200);
    });

    await step('W4: อนุมัติ → claim → อ่านค่าจริง → สร้างคำสั่ง (validate_only = ไม่แก้จริง) · ค่าไม่ตรง → stale', async () => {
      const ui = (p, b) => fetch(base.replace('/api/agent/ads', '') + '/ui' + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json());
      await ui('/members', { members: [{ user_id: 'u1', name: 'เจ้าของบัญชี' }] });
      assert.equal((await ui('/proposals/' + created[0].id + '/approve', { user_id: 'u1' })).ok, true);
      const claim = await api('POST', '/proposals/' + created[0].id + '/claim');
      assert.equal(claim.status, 200);
      const p = claim.body.proposal;
      // ค่าที่ Prepare Approved Change (Set) ดึงจาก proposal
      const item = { source: 'human', proposal_id: p.id, customer_id: p.customer_id, campaign_id: p.campaign_id, campaign_name: p.campaign_name, before_amount: p.before.amount, new_amount: p.approved.amount, confidence: p.score, change_type: p.type };
      const w4cfg = w4.nodes.find(n => n.name === 'Workflow Config').parameters.assignments.assignments.reduce((o, a) => ({ ...o, [a.name]: a.value }), {});
      const [rq] = await runCode(w4, 'Build Read Request', { input: [item] });
      assert.match(rq.read_query, /campaign.id = 101/);
      const google = amount => ({ results: [{ campaign: { status: 'ENABLED', campaignBudget: `customers/${CID}/campaignBudgets/9001` }, campaignBudget: { amountMicros: String(amount * 1e6), referenceCount: '1' } }] });
      const runs = { 'Workflow Config': [[w4cfg]], 'Build Read Request': [[rq]] };
      const [ok] = await runCode(w4, 'Check Current Value', { runs, input: [google(1000)] });
      assert.equal(ok.matches, true); assert.equal(ok.dry_run, true);
      assert.equal(ok.mutate.collection, 'campaignBudgets'); assert.equal(ok.mutate.body.validateOnly, true);
      assert.equal(ok.mutate.body.operations[0].update.amountMicros, '1200000000');
      const [stale] = await runCode(w4, 'Check Current Value', { runs, input: [google(1100)] });
      assert.equal(stale.matches, false); assert.equal(stale.mutate, null); assert.match(stale.stale_error, /1,100/);
      const off = google(1000); off.results[0].campaign.status = 'PAUSED';
      const [paused] = await runCode(w4, 'Check Current Value', { runs, input: [off] });
      assert.match(rq.read_query, /campaign\.status/); assert.deepEqual([paused.matches, paused.mutate], [false, null]); assert.match(paused.stale_error, /แคมเปญนี้ไม่ได้เปิดอยู่.*PAUSED/);
      const [live] = await runCode(w4, 'Check Current Value', { runs: { ...runs, 'Workflow Config': [[{ ...w4cfg, execute_mode: 'live', allowed_customer_ids: CID }]] }, input: [google(1000)] });
      assert.equal(live.mutate.body.validateOnly, false);
      // โหมดจำลอง: ไม่ยิง Mutate → Result: Simulated → /result status simulated
      const [sim] = await runCode(w4, 'Result: Simulated', { input: [ok] });
      assert.equal(sim.status, 'simulated'); assert.equal(sim.proposal_id, p.id); assert.equal(sim.result.request.collection, 'campaignBudgets');
      const res = await api('POST', '/proposals/' + p.id + '/result', { status: sim.status, error: null, result: sim.result });
      assert.equal(res.status, 200, JSON.stringify(res.body)); assert.equal(res.body.status, 'simulated');
      const after = (await api('GET', '/proposals/' + p.id)).body.proposal;
      assert.equal(after.status, 'simulated'); assert.equal(after.result.simulated, true);
    });
    await step('W4 Google: อ่านไม่ได้ = ไม่ยิงและรายงาน · ยิงแล้วเชื่อค่าที่อ่านกลับ · อ่านกลับไม่ได้ = บอกว่าไม่รู้ผล', async () => {
      const cfg = Object.fromEntries(w4.nodes.find(n => n.name === 'Workflow Config').parameters.assignments.assignments.map(a => [a.name, a.value]));
      const err = { error: { message: 'The service is currently unavailable' } };
      const base = { proposal_id: 'p1', customer_id: CID, campaign_id: '101', ad_group_id: '501', before_amount: 1000, new_amount: 1100, before_value: '฿1,000' };
      const check = (rq, input) => runCode(w4, 'Check Current Value', { runs: { 'Workflow Config': [[{ ...cfg, execute_mode: 'live', allowed_customer_ids: CID }]], 'Build Read Request': [[rq]] }, input: [input] }).then(r => r[0]);
      // เพิ่มคำ: อ่านไม่ได้แล้วแถวว่าง เคยถูกมองว่า "ยังไม่มีคำนี้" แล้วยิงได้
      for (const rq of [{ ...base, change_type: 'set_campaign_budget' }, { ...base, change_type: 'add_keywords', negatives: [{ text: 'คำใหม่' }] }, { ...base, change_type: 'add_negative_keywords', negatives: [{ text: 'ฟรี' }] }, { ...base, change_type: 'pause_ad_group' }]) {
        const r = await check(rq, err);
        assert.deepEqual([r.matches, r.mutate, r.read_failed], [false, null, true], rq.change_type); assert.match(r.stale_error, /อ่านค่าจาก Google ไม่ได้.*unavailable/);
      }
      const cur = { ...base, change_type: 'set_campaign_budget', dry_run: false };
      const done = async (sent, back, c = cur) => (await runCode(w4, 'Result: Applied', { runs: { 'Check Current Value': [[c]], 'Mutate Google Ads': [[sent]] }, input: [back] }))[0];
      const sentOk = { results: [{ resourceName: 'customers/1/campaignBudgets/9' }] }, at = n => ({ results: [{ campaignBudget: { amountMicros: String(n * 1e6) } }] });
      assert.equal((await done(sentOk, at(1100))).status, 'applied');
      const blind = await done(sentOk, err); assert.equal(blind.status, 'failed'); assert.match(blind.error, /Google รับคำสั่งแล้ว แต่อ่านค่ากลับไม่ได้.*เช็กใน Google Ads/); assert.equal(blind.after_value || blind.after_amount, null);
      assert.equal((await done(err, at(1100))).status, 'applied', 'คำตอบหายแต่ค่าเปลี่ยนแล้ว');
      const no = await done(err, at(1000)); assert.equal(no.status, 'failed'); assert.match(no.error, /Google ไม่รับคำสั่ง.*unavailable/);
      const both = await done(err, err); assert.equal(both.status, 'failed'); assert.match(both.error, /ไม่รู้ว่าแก้ไปแล้วหรือยัง/);
      assert.match((await done(err, at(1000), { ...cur, dry_run: true })).error, /Google ตรวจคำสั่งแล้วไม่ผ่าน.*unavailable/);
      for (const wf of [w4, all]) {
        for (const n of ['Read Current Value', 'Mutate Google Ads', 'Read Back Value']) assert.equal(wf.nodes.find(x => x.name === n).onError, 'continueRegularOutput', n);
        assert.ok(!wf.nodes.find(x => x.name === 'Mutate Google Ads').retryOnFail, 'ห้ามยิงซ้ำเอง');
        const next = n => wf.connections[n].main.flat().map(x => x.node);
        assert.deepEqual([next('Mutate Google Ads'), next('Read Back Value'), next('Result: Applied')], [['Read Back Value'], ['Result: Applied'], ['Report Result']]);
        assert.match(wf.nodes.find(x => x.name === 'Result: Stale').parameters.assignments.assignments.find(a => a.name === 'status').value, /read_failed \? 'failed' : 'stale'/);
      }
    });
    await step('W4 ลายเซ็น: ไม่ใช้ require / $env · ถูกต้อง → ผ่าน · ปลอม / เก่า / ไม่มี timestamp / ไม่มี secret → หยุด', async () => {
      for (const wf of [w4, all, w5]) for (const n of wf.nodes) assert.ok(!/require\(|\$env/.test(n.parameters.jsCode || ''), n.name);
      const hmac = w4.nodes.find(n => n.name === 'Compute Signature');
      assert.deepEqual([hmac.type, hmac.typeVersion, hmac.parameters.action, hmac.parameters.type, hmac.parameters.encoding, hmac.parameters.value], ['n8n-nodes-base.crypto', 2, 'hmac', 'SHA256', 'hex', '={{ $json.signed_text }}']);
      const { createHmac } = require('node:crypto');
      const body = { event: 'proposal.approved', org_id: 'o', data: { id: 'p1' } };
      const verify = async ({ ts = String(Math.floor(Date.now() / 1000)), sign = 's1', secret = 's1', change } = {}) => {
        const signature = 'sha256=' + createHmac('sha256', sign).update(ts + '.' + JSON.stringify(body)).digest('hex');
        const [m] = await runCode(w4, 'Read Signed Message', { input: [{ headers: { 'x-smartboss-timestamp': ts, 'x-smartboss-signature': signature }, body: change || body }] });
        return runCode(w4, 'Verify Signature', { input: [{ ...m, expected: secret ? createHmac('sha256', secret).update(m.signed_text).digest('hex') : undefined }] });
      };
      assert.deepEqual((await verify())[0], body);
      await assert.rejects(verify({ sign: 'other' }), /ลายเซ็น webhook ไม่ถูกต้อง/);
      await assert.rejects(verify({ change: { ...body, data: { id: 'p2' } } }), /ลายเซ็น webhook ไม่ถูกต้อง/);
      await assert.rejects(verify({ ts: String(Math.floor(Date.now() / 1000) - 400) }), /เก่าเกิน/);
      await assert.rejects(verify({ ts: '' }), /เก่าเกิน/);
      await assert.rejects(verify({ secret: '' }), /คำนวณลายเซ็นไม่ได้/);
    });
    await step('ไฟล์หลัก: ครบทุกงาน · ตั้งค่าจุดเดียว · แต่ละ trigger ไปถูกแถว · $("…") ชี้ node ที่มีจริง · AI ไปไม่ถึง Mutate', async () => {
      const real = wf => wf.nodes.filter(n => !n.type.includes('stickyNote'));
      const parts = [w1, w3, W('separate/w7-meta.json'), W('separate/w8-meta-ai.json'), W('separate/w6-ga4.json'), w4, W('separate/w9-advisor.json')];
      assert.equal(real(all).length, parts.reduce((n, wf) => n + real(wf).filter(x => !x.type.endsWith('.manualTrigger')).length - 1, 0) + 3, 'ทุก node ยกเว้น Config ของแต่ละงาน + Config กลาง + Wake Web + Route');
      assert.equal(all.connections['Workflow Config'].main[0][0].node, 'Wake Web');
      assert.equal(all.connections['Wake Web'].main[0][0].node, 'Route Job');
      assert.equal(all.settings.timezone, 'Asia/Bangkok');
      const cfgOf = wf => wf.nodes.filter(n => n.name === 'Workflow Config');
      assert.equal(cfgOf(all).length, 1);
      const keys = wf => cfgOf(wf)[0].parameters.assignments.assignments;
      for (const wf of parts) for (const a of keys(wf)) assert.equal(keys(all).find(x => x.name === a.name)?.value, a.value, a.name);
      for (const k of ['customer_id', 'meta_ad_account_ids', 'ga4_property_id', 'allowed_customer_ids', 'meta_allowed_account_ids']) assert.equal(keys(all).find(x => x.name === k).value, '', 'ไม่มีเลขจริงในไฟล์: ' + k);
      assert.equal(all.settings.saveDataSuccessExecution, 'none', 'คำตอบ Meta อาจมี token');
      // แต่ละ trigger ต้องเปิดช่องเดียว และช่องนั้นต่อไป node แรกของงานตัวเอง
      const rules = all.nodes.find(n => n.name === 'Route Job').parameters.rules.values, outs = all.connections['Route Job'].main;
      // started_by = ชื่อ node ก่อนหน้า Config (n8n เติมให้) · ห้ามอ้าง $('ตัวเริ่มงาน') เพราะถ้าตัวไหนหายไป ทุกแถวจะล้ม
      assert.equal(keys(all).find(a => a.name === 'started_by').value, '={{ $prevNode.name }}');
      assert.ok(!JSON.stringify(rules).includes('$('));
      const go = by => rules.map((r, i) => new Function('$json', 'return ' + r.conditions.conditions[0].leftValue.slice(3, -2))({ started_by: by }) ? outs[i][0].node : null).filter(Boolean);
      for (const [t, first] of [['Daily 06:00', 'Run Context'], ['Weekly Monday 08:00', 'Get Report'], ['Daily 07:30 (Meta)', 'Meta Run Context'], ['Weekly Monday 08:30 (Meta)', 'Get Meta Report'], ['Daily 07:00 (GA4)', 'GA4 Run Context'], ['Verify Signature', 'Approved Event?'], ['Weekly Monday 09:00 (Advisor)', 'Get Weekly Review']]) {
        assert.deepEqual(go(t), [first], t); assert.equal(all.connections[t].main[0][0].node, 'Workflow Config', t);
      }
      assert.equal(all.nodes.filter(n => /Trigger$|\.webhook$/.test(n.type)).length, 7);
      for (const wf of [...parts, all, w5]) assert.ok(wf.nodes.filter(n => n.type.endsWith('.manualTrigger')).length <= (wf === all ? 0 : 1), 'n8n ให้มี Manual Trigger ได้ 1 ตัว');
      for (const m of JSON.stringify(all.nodes.map(n => n.parameters)).matchAll(/ran\('([^']+)'\)/g)) assert.ok(all.nodes.some(n => n.name === m[1]), 'ran ' + m[1]);
      assert.match(all.nodes.find(n => n.name === 'Build Summary (Meta)').parameters.jsCode, /ran\('Create Approval Card \(Meta\)'\)/);
      const names = all.nodes.map(n => n.name);
      assert.equal(new Set(names).size, names.length);
      for (const n of ['Workflow Config', 'Route Job', 'Mutate Google Ads', 'Smartboss Webhook', 'Weekly Monday 08:00', 'Daily 06:00']) assert.ok(names.includes(n), n);
      for (const m of JSON.stringify(all.nodes.map(n => n.parameters)).matchAll(/\$\(\\?'([^'\\]+)/g)) assert.ok(names.includes(m[1]), 'อ้าง ' + m[1]);
      const next = n => Object.values(all.connections[n] || {}).flat(2).map(t => t.node);
      for (const ai of all.nodes.filter(n => n.type.includes('chainLlm')).map(n => n.name)) {
        const seen = new Set([ai]), q = [ai]; while (q.length) for (const t of next(q.shift())) if (!seen.has(t)) { seen.add(t); q.push(t); }
        assert.ok(!seen.has('Mutate Google Ads'), ai);
      }
      const hits = all.nodes.filter(n => JSON.stringify(n.parameters).includes(':mutate')).map(n => n.name).sort();
      assert.deepEqual(hits, ['Mutate Google Ads', 'Validate With Google']);
      // Check Current Value อ่านค่าจาก Config กลาง
      const ecfg = all.nodes.find(n => n.name === 'Workflow Config').parameters.assignments.assignments.reduce((o, a) => ({ ...o, [a.name]: a.value }), {});
      const rq = { proposal_id: 'p', customer_id: CID, campaign_id: '101', change_type: 'set_campaign_budget', before_amount: 1000, new_amount: 1100, read_query: 'x' };
      const [ok] = await runCode(all, 'Check Current Value', { runs: { 'Workflow Config': [[ecfg]], 'Build Read Request': [[rq]] }, input: [{ results: [{ campaign: { status: 'ENABLED', campaignBudget: 'customers/' + CID + '/campaignBudgets/9001' }, campaignBudget: { amountMicros: '1000000000', referenceCount: '1' } }] }] });
      assert.equal(ok.matches, true); assert.equal(ok.mutate.body.validateOnly, true);
      // W5: ล้มที่ node ของ Sync ในไฟล์รวม → นับเป็น sync
      const ev = { workflow: { name: all.name }, execution: { id: '9', lastNodeExecuted: 'Fetch Ad Daily', error: { message: 'x' } } };
      assert.equal((await runCode(w5, 'Format Error', { runs: { 'Error Trigger': [[ev]] } }))[0].is_sync, true);
      assert.equal((await runCode(w5, 'Format Error', { runs: { 'Error Trigger': [[{ ...ev, execution: { ...ev.execution, lastNodeExecuted: 'AI Optimizer' } }]] } }))[0].is_sync, false);
      assert.equal((await runCode(w5, 'Format Error', { runs: { 'Error Trigger': [[{ ...ev, execution: { ...ev.execution, lastNodeExecuted: 'Workflow Config' } }]] } }))[0].is_sync, false, 'Config ใช้ร่วมกัน ไม่นับเป็น sync');
    });
    await step('ประวัติการแก้ไข Google: แปลง change_event → เว็บ → บอกว่าใครหยุดแคมเปญ · Google ปฏิเสธ = ไม่ล้ม', async () => {
      const q = all.nodes.find(n => n.name === 'Fetch Change History');
      assert.match(q.parameters.jsonBody, /FROM change_event WHERE .*change_date_time >= .*change_date_time <= .*LIMIT 5000/); assert.match(q.parameters.url, /googleAds:searchStream$/); assert.equal(q.onError, 'continueRegularOutput');
      assert.equal(all.connections['Complete Sync'].main[0][0].node, 'Fetch Change History');
      const ev = (id, type, name, o) => ({ campaign: { name: 'Pool Villa Pattaya' }, changeEvent: { resourceName: 'customers/1/changeEvents/' + id, changeDateTime: y + ' 15:2' + id + ':00.123', userEmail: 'someone@example.com', clientType: 'GOOGLE_ADS_WEB_CLIENT', changeResourceType: type, changeResourceName: name, resourceChangeOperation: 'UPDATE', ...o } });
      const results = [
        ev(1, 'CAMPAIGN', 'customers/1/campaigns/101', { campaign: 'customers/1/campaigns/101', changedFields: 'status', oldResource: { campaign: { status: 'ENABLED' } }, newResource: { campaign: { status: 'PAUSED' } } }),
        ev(2, 'CAMPAIGN_BUDGET', camps[0].budget_resource, { changedFields: 'campaign_budget.amount_micros', oldResource: { campaignBudget: { amountMicros: '1000000000' } }, newResource: { campaignBudget: { amountMicros: '1200000000' } } }),
        ev(3, 'AD_GROUP_CRITERION', 'customers/1/adGroupCriteria/501~7001', { campaign: 'customers/1/campaigns/101', adGroup: 'customers/1/adGroups/501', changedFields: { paths: ['status'] }, oldResource: { adGroupCriterion: { status: 'ENABLED' } }, newResource: { adGroupCriterion: { status: 'PAUSED' } } })];
      const runs = { 'Run Context': [[{ customer_id: CID }]] };
      const [body] = await runCode(all, 'Map Change History', { runs, input: [{ results: results.slice(0, 2) }, { results: results.slice(2) }] });
      assert.deepEqual(body.rows.map(r => r.changes), [[{ field: 'status', from: 'ENABLED', to: 'PAUSED' }], [{ field: 'amountMicros', from: 1000, to: 1200 }], [{ field: 'status', from: 'ENABLED', to: 'PAUSED' }]]);
      assert.equal((await api('POST', '/ingest/google-changes', body)).body.rows_upserted, 3);
      assert.equal((await api('POST', '/ingest/google-changes', body)).body.rows_upserted, 3, 'ส่งซ้ำไม่เพิ่มแถว');
      const ui = async p => (await fetch(base.replace('/api/agent/ads', '/ui/google/changes?') + p)).json();
      let h = await ui(`from=${y}&to=${y}`);
      assert.equal(h.count, 3); assert.equal(h.paused.length, 1); assert.equal(h.paused[0].user_email, 'someone@example.com');
      assert.equal(h.rows.find(r => r.resource_type === 'CAMPAIGN_BUDGET').campaign_id, '101'); assert.equal(h.rows.find(r => r.resource_type === 'AD_GROUP_CRITERION').item_name, 'พูลวิลล่า ฟรี');
      assert.equal((await ui(`from=${day(5)}&to=${day(3)}`)).count, 0); assert.equal((await ui(`from=${y}&to=${y}&campaign_id=102`)).count, 0);
      // เปิดกลับแล้ว = ไม่นับว่าหยุดอยู่
      await api('POST', '/ingest/google-changes', { customer_id: CID, rows: [{ ...body.rows[0], event_id: 'x9', changed_at: y + ' 23:00:00', changes: [{ field: 'status', from: 'PAUSED', to: 'ENABLED' }] }] });
      assert.equal((await ui(`from=${y}&to=${y}`)).paused.length, 0);
      const [bad] = await runCode(all, 'Map Change History', { runs, input: [{ error: { message: 'Forbidden' } }] });
      assert.equal(bad.error, 'Forbidden'); assert.equal((await api('POST', '/ingest/google-changes', bad)).status, 200);
      h = await ui(`from=${y}&to=${y}`); assert.equal(h.sync.error, 'Forbidden'); assert.equal(h.count, 4, 'ของเดิมไม่หาย');
      const [none] = await runCode(all, 'Map Change History', { runs, input: [{}] }); assert.deepEqual(none.rows, []);
      // ข้อมูลที่ส่งให้ AI ต้องไม่มีอีเมล
      for (const p of ['/report', '/weekly-review']) assert.ok(!JSON.stringify((await api('GET', p)).body).includes('someone@example.com'), p);
    });
    await step('W5 Format Error: W1 ล้ม → is_sync · อื่นๆ → ข้อความแชท', async () => {
      const ev = { workflow: { name: 'Smartboss Ads 2.1 - W1 Sync' }, execution: { id: '42', lastNodeExecuted: 'Fetch Campaign Daily', error: { message: 'USER_PERMISSION_DENIED' } } };
      const [a] = await runCode(w5, 'Format Error', { runs: { 'Error Trigger': [[ev]] } });
      assert.equal(a.is_sync, true); assert.match(a.text, /Fetch Campaign Daily/);
      const [b] = await runCode(w5, 'Format Error', { runs: { 'Error Trigger': [[{ ...ev, workflow: { name: 'Smartboss Ads 2.1 - W3 Weekly AI' }, execution: { ...ev.execution, lastNodeExecuted: 'AI Optimizer' } }]] } });
      assert.equal(b.is_sync, false);
    });

    await step('W7 Meta: อ่านอย่างเดียว (GET) · หลายบัญชี · บัญชีที่ล้มไม่ลากบัญชีอื่น · เข้าเว็บแยกตามบัญชี', async () => {
      const w7 = W('separate/w7-meta.json');
      const toMeta = w7.nodes.filter(n => JSON.stringify(n.parameters).includes('graph.facebook.com'));
      assert.deepEqual(toMeta.map(n => [n.name, n.parameters.method, !!n.parameters.sendBody]), [['Fetch Meta Data', 'GET', false]]);
      assert.equal(w7.nodes.find(n => n.name === 'Workflow Config').parameters.assignments.assignments.find(a => a.name === 'meta_ad_account_ids').value, '', 'ไม่มีเลขบัญชีจริงในไฟล์');
      const cfg = w7.nodes.find(n => n.name === 'Workflow Config').parameters.assignments.assignments.reduce((o, a) => ({ ...o, [a.name]: a.value }), {});
      const d = new Date(Date.now() + 7 * 3600e3 - 864e5).toISOString().slice(0, 10);
      const ins = (acc, name, set, spend, chats) => ({ account_id: acc, account_name: name, campaign_id: 'c' + acc, campaign_name: 'Camp ' + name, adset_id: set, adset_name: 'Set ' + set, date_start: d, impressions: '1000', reach: '800', clicks: '20', inline_link_clicks: '15', spend, actions: [{ action_type: 'link_click', value: '15' }, { action_type: 'onsite_conversion.messaging_conversation_started_7d', value: chats }] });
      const runs = { 'Workflow Config': [[cfg]], 'Meta Run Context': [[{ account_id: '11', from: d, to: d }, { account_id: '22', from: d, to: d }, { account_id: '33', from: d, to: d }]] };
      const reqs = await runCode(w7, 'Build Meta Requests', { runs });
      assert.equal(reqs.length, 57, '3 บัญชี x 19 ชุด');
      assert.ok(reqs.every(q => ['adsets', 'ads', 'insights', 'campaigns'].includes(q.edge) && !('method' in q.params)), 'Graph API ให้ ?method=post แปลง GET เป็นการเขียนได้ จึงห้ามมี');
      const at = (acc, kind) => reqs.findIndex(q => q.account_id === acc && q.kind === kind);
      const chat = v => [{ action_type: 'onsite_conversion.messaging_conversation_started_7d', value: v }];
      const base1 = { date_start: d, impressions: '1000', clicks: '20', spend: '300.50', actions: chat('3') };
      const input = [
        { __item: at('11', 'adsets'), json: { data: [{ id: 's1', account_id: '11', effective_status: 'ACTIVE', daily_budget: '50000' }] } },
        { __item: at('22', 'adsets'), json: { data: [{ id: 's2', account_id: '22', effective_status: 'PAUSED', campaign: { id: 'c22', daily_budget: '120000' } }] } },
        { __item: at('11', 'insights'), json: { data: [ins('11', 'Villa A', 's1', '300.50', '3')] } }, { __item: at('22', 'insights'), json: { data: [ins('22', 'Villa B', 's2', '100', '1')] } },
        { __item: at('33', 'insights'), json: { error: { message: '(#200) no permission' } } },
        { __item: at('11', 'ads'), json: { data: [{ id: 'a1', name: 'รูปสระ', effective_status: 'ACTIVE', creative: { title: 'พูลวิลล่า', body: 'ทักเลย', thumbnail_url: 'https://evil.example/x.jpg' } }, { id: 'old', name: 'ไม่มียอด' }] } },
        { __item: at('11', 'ad_insights'), json: { data: [{ ...base1, ad_id: 'a1', ad_name: 'รูปสระ', campaign_id: 'c11', campaign_name: 'Camp', adset_name: 'Set' }] } },
        { __item: at('11', 'ad_video'), json: { data: [{ ad_id: 'a1', date_start: d, video_play_actions: [{ value: '100' }], video_p50_watched_actions: [{ value: '40' }] }] } },
        { __item: at('11', 'ad_quality'), json: { data: [{ ad_id: 'a1', quality_ranking: 'ABOVE_AVERAGE', engagement_rate_ranking: 'UNKNOWN' }] } },
        { __item: at('11', 'age_gender'), json: { data: [{ ...base1, age: '25-34', gender: 'female' }] } }, { __item: at('11', 'region'), json: { data: [{ ...base1, region: 'Chon Buri' }] } },
        { __item: at('11', 'placement'), json: { data: [{ ...base1, publisher_platform: 'instagram', platform_position: 'instagram_reels' }] } },
        { __item: at('11', 'hour'), json: { data: [{ ...base1, hourly_stats_aggregated_by_advertiser_time_zone: '20:00:00 - 20:59:59' }] } }
      ];
      // การตั้งค่า + คนที่เห็น + ชุดที่ Meta ปฏิเสธ
      input.push({ __item: at('11', 'campaigns'), json: { data: [{ id: 'c11', objective: 'OUTCOME_ENGAGEMENT', bid_strategy: 'LOWEST_COST_WITHOUT_CAP' }, { id: 'old', objective: 'X' }] } },
        { __item: at('11', 'adset_setup'), json: { data: [{ id: 's1', optimization_goal: 'POST_ENGAGEMENT', learning_stage_info: { status: 'SUCCESS' }, targeting: { age_min: 25, age_max: 44, genders: [2], geo_locations: { countries: ['TH'] }, flexible_spec: [{ interests: [{ id: '1', name: 'ท่องเที่ยว' }] }] } }] } },
        { __item: at('11', 'ad_creative'), json: { data: [{ id: 'a1', creative: { object_type: 'VIDEO', effective_object_story_id: '12_34', object_story_spec: { video_data: { video_id: '9', title: 'หัวข้อวิดีโอ', call_to_action: { type: 'MESSAGE_PAGE', value: { link: 'javascript:alert(1)' } } } } } }] } },
        { __item: reqs.findIndex(q => q.account_id === '11' && q.kind === 'reach' && q.level === 'adset' && q.days === 7), json: { data: [{ adset_id: 's1', reach: '900', frequency: '1.5' }] } },
        { __item: at('11', 'reach'), json: { error: { message: 'bad field' } } });
      // ช่วงยาว: แบ่งทีละ 30 วัน ต่อเนื่อง ไม่ซ้อน
      const long = (await runCode(w7, 'Build Meta Requests', { runs: { ...runs, 'Meta Run Context': [[{ account_id: '11', from: '2026-09-22', to: '2026-12-20' }]] } })).filter(q => q.kind === 'insights').map(q => JSON.parse(q.params.time_range));
      assert.deepEqual(long, [{ since: '2026-11-21', until: '2026-12-20' }, { since: '2026-10-22', until: '2026-11-20' }, { since: '2026-09-22', until: '2026-10-21' }]);
      runs['Build Meta Requests'] = [reqs]; runs['Fetch Meta Data'] = [input];
      const out = await runCode(w7, 'Map Meta Rows', { runs, input });
      await assert.rejects(runCode(w7, 'Map Meta Rows', { runs: { ...runs, 'Fetch Meta Data': [[{ __item: at('11', 'insights'), json: { data: [ins('22', 'Villa B', 's2', '1', '1')] } }]] }, input: [] }), /หยุดไว้ก่อน/);
      const det = await runCode(w7, 'Map Meta Details', { runs });
      assert.deepEqual(det.map(x => [x.account_id, x.ads.length, x.ad_rows.length, x.breakdowns.length]), [['11', 1, 1, 4]], 'เก็บเฉพาะโฆษณาที่มียอด');
      const cov = l => det[0].coverage.find(c => c.label.startsWith(l));
      assert.deepEqual([cov('เป้าหมายแคมเปญ').have, cov('เป้าหมายแคมเปญ').total, cov('หัวข้อ').have, cov('มูลค่า').have, cov('จำนวนคน').error], [1, 1, 1, 0, 'bad field'], 'ไม่นับแคมเปญเก่าที่ไม่มียอด');
      assert.deepEqual([(await api('POST', '/ingest/meta/details', det[0])).body].map(b => [b.ads, b.ad_rows, b.breakdowns]), [[1, 1, 4]]);
      assert.deepEqual(out.map(x => x.account_id), ['11', '22']);
      assert.equal(out[0].rows[0].daily_budget, 500, 'หน่วยย่อย → บาท'); assert.equal(out[1].rows[0].budget_level, 'campaign'); assert.equal(out[0].rows[0].results, 3);
      const [done] = await runCode(w7, 'Summarize Meta Sync', { runs: { ...runs, 'Map Meta Rows': [out] } });
      // error แบบที่ n8n ส่งมาจริง: JSON เป็นข้อความซ้อนอยู่ใน error.error
      const blocked = reqs.map((_, i) => ({ __item: i, json: { error: { statusCode: 400, error: '{"error":{"message":"API access blocked.","type":"OAuthException","code":200,"error_subcode":5258005}}', isAxiosError: true } } }));
      const bRuns = { ...runs, 'Fetch Meta Data': [blocked] }, bOut = await runCode(w7, 'Map Meta Rows', { runs: bRuns, input: blocked });
      const [bDone] = await runCode(w7, 'Summarize Meta Sync', { runs: { ...bRuns, 'Map Meta Rows': [bOut] } });
      assert.match(bDone.error, /ปฏิเสธทุกคำขอ \(57 ชุด\): API access blocked\. \(รหัส 200\/5258005\) · Meta ปิดกั้น/); assert.equal(bDone.status, 'failed');
      assert.match((await runCode(w7, 'Map Meta Details', { runs: bRuns }))[0].coverage[0].error, /API access blocked/);
      assert.equal(done.status, 'failed'); assert.match(done.error, /no permission/); assert.equal(done.rows_upserted, 2);
      for (const x of out) assert.equal((await api('POST', '/ingest/meta/adsets', { platform: 'meta', account_id: x.account_id, rows: x.rows })).body.rows_upserted, 1);
      assert.equal((await api('POST', '/ingest/complete', done)).status, 200);
      const rep = (await fetch(base.replace('/api/agent/ads', '') + `/ui/social?from=${d}&to=${d}`).then(r => r.json())).meta;
      assert.deepEqual(rep.accounts.map(a => [a.name, a.cost, a.conversions]), [['Villa A', 300.5, 3], ['Villa B', 100, 1]]);
      assert.equal(rep.actions.find(a => a.type === 'link_click').count, 30);
      const set1 = rep.items.find(i => i.id === 's1');
      assert.deepEqual([rep.campaigns.find(c => c.campaign_id === 'c11').objective, set1.optimization_goal, set1.learning, set1.audience], ['OUTCOME_ENGAGEMENT', 'POST_ENGAGEMENT', 'SUCCESS', 'อายุ 25–44 · หญิง · TH · สนใจ ท่องเที่ยว']);
      assert.deepEqual([rep.totals.clicks, rep.totals.link_clicks, set1.reach], [40, 30, null], 'คนที่เห็นไม่แสดงถ้าช่วงไม่ตรง 7/30/90');
      const d7 = new Date(Date.parse(d) - 6 * 864e5).toISOString().slice(0, 10), rep7 = (await fetch(base.replace('/api/agent/ads', '') + `/ui/social?from=${d7}&to=${d}`).then(r => r.json())).meta;
      assert.deepEqual([rep7.items.find(i => i.id === 's1').reach, rep7.items.find(i => i.id === 's1').frequency], [900, 1.5]);
      assert.ok(rep.rule_findings.some(f => f.rule === 'social_goal')); assert.ok(rep.details.coverage.items.length > 15);
      assert.deepEqual([rep.details.ads[0].format, rep.details.ads[0].cta, rep.details.ads[0].link_url, rep.details.ads[0].post_url], ['VIDEO', 'MESSAGE_PAGE', null, 'https://www.facebook.com/12_34'], 'ลิงก์อันตรายไม่ผ่าน');
      const [ad] = rep.details.ads;
      assert.deepEqual([ad.name, ad.conversions, ad.video_p50, ad.quality_ranking, ad.engagement_ranking, ad.thumbnail_url], ['รูปสระ', 3, 40, 'ABOVE_AVERAGE', null, null], 'รูปจากโดเมนอื่นไม่แสดง');
      assert.equal(rep.details.breakdowns.age_gender[0].value, '25-34 · female'); assert.equal(rep.details.breakdowns.hour[0].conversions, 3);
      assert.match((await api('POST', '/ingest/meta/details', { account_id: '11', breakdowns: [{ date: d, kind: 'x', value: 'y' }] })).body.error, /kind/);
    });
    // ---------- Meta: W8 (AI) + แถว Meta ใน W4 ----------
    const w8 = W('separate/w8-meta-ai.json'), ACC = '5550001';
    const cfg8 = w8.nodes.find(n => n.name === 'Workflow Config').parameters.assignments.assignments.reduce((o, a) => ({ ...o, [a.name]: a.value }), {});
    const rv = i => ({ index: i, pass: true, score: 95, comment_th: 'สมเหตุสมผล' });
    const mp = (type, more) => ({ type, plan_th: 'ปรับรายการนี้ตามผลที่ได้', reason_th: 'ใช้เงินแล้วได้แชทต่างจากรายการอื่นชัดเจน', references: [{ source: 'campaign.cost' }], follow_up_th: 'ดูต้นทุนต่อแชทภายใน 7 วัน', ...more });
    let mInput, mCards;
    await step('W8 Build AI Input: เว็บ /report?platform=meta → ข้อมูล Meta ไม่มีเลขบัญชี · ปิดงาน/ข้อมูลเก่า/ดึงล้ม → ไม่เรียก AI', async () => {
      const set = (n, c, id, more) => ({ date: day(n), campaign_id: c, campaign_name: 'Meta ' + c, adset_id: id, adset_name: 'ชุด ' + id, status: 'ACTIVE', impressions: 1000, clicks: 50, link_clicks: 20, spend: 100, results: 2, optimization_goal: 'CONVERSATIONS', ...more });
      const rows = [];
      for (let n = 5; n >= 0; n--) rows.push(set(n, '9101', '9201', { daily_budget: 1000, budget_level: 'campaign' }), set(n, '9101', '9202', { daily_budget: 1000, budget_level: 'campaign', results: 0, spend: 200, optimization_goal: 'REACH' }),
        set(n, '9102', '9203', { daily_budget: 300, budget_level: 'adset', learning: 'LEARNING' }), set(n, '9103', '9204', { daily_budget: 300, budget_level: 'adset', status: 'PAUSED' }));
      assert.equal((await api('POST', '/ingest/meta/adsets', { platform: 'meta', account_id: ACC, rows })).status, 200);
      const ads = ['9301', '9302'].map((id, i) => ({ ad_id: id, name: 'โฆษณา ' + id, campaign_id: '9101', adset_name: 'ชุด 9201', status: 'ACTIVE' })).concat({ ad_id: '9303', name: 'ชิ้นเดียว', campaign_id: '9102', adset_name: 'ชุด 9203', status: 'ACTIVE' });
      assert.equal((await api('POST', '/ingest/meta/details', { account_id: ACC, ads, ad_rows: ads.map(a => ({ ad_id: a.ad_id, date: day(0), impressions: 900, clicks: 60, link_clicks: 40, cost: 90, conversions: 1 })) })).status, 200);
      assert.equal((await api('POST', '/ingest/complete', { platform: 'meta', status: 'success', from: day(29), to: day(0), rows_upserted: 24 })).status, 200);
      const rep = (await api('GET', '/report?platform=meta&from=' + day(29) + '&to=' + day(0))).body, cmp = (await api('GET', '/compare?platform=meta')).body;
      const build = (c, r) => runCode(w8, 'Build AI Input', { runs: { 'Workflow Config': [[{ ...cfg8, ...c }]], 'Get Meta Report': [[{ ...rep, ...r }]], 'Get Meta Compare': [[cmp]] } }).then(x => x[0]);
      mInput = await build();
      assert.equal(mInput.skip_reason, null); assert.equal(mInput.account_of['9101'], ACC);
      const text = JSON.stringify(mInput.ai_input);
      assert.ok(!text.includes(ACC), 'ไม่ส่งเลขบัญชีให้ AI'); assert.equal(mInput.ai_input.rules.can_propose, true);
      const s = id => mInput.ai_input.ad_sets.find(x => x.adset_id === id);
      assert.deepEqual([s('9201').optimized_for_chat, s('9202').optimized_for_chat, s('9201').active_ads, s('9201').budget_level, s('9201').link_clicks, s('9201').cost_per_result], [true, false, 2, 'campaign', 120, 50]);
      assert.match((await build({ enable_meta_ai: false })).skip_reason, /ปิด AI ของ Meta/);
      assert.match((await build({}, { last_sync: { date_to: day(20), status: 'success' } })).skip_reason, /เก่าเกินไป/);
      assert.match((await build({}, { last_sync: { date_to: day(0), status: 'failed', rows_upserted: 0 } })).skip_reason, /ดึงข้อมูลไม่ได้/);
      const off = await build({}, { campaigns: rep.campaigns.map(x => ({ ...x, status: 'PAUSED' })), items: rep.items.map(x => ({ ...x, status: 'PAUSED' })), details: { ads: [] } });
      assert.equal(off.ai_input.rules.can_propose, false); assert.equal(off.skip_reason, null, 'ยังสรุปผลให้อ่านได้');
    });
    await step('W8 Check Proposals: รับเฉพาะรายการที่เปิดอยู่ ระดับงบถูก ±30% · คะแนนและการ์ดแบบเดียวกับ Google', async () => {
      const good = [mp('meta_set_campaign_budget', { campaign_id: '9101', proposed_amount: 1100 }), mp('meta_pause_adset', { campaign_id: '9101', adset_id: '9202', references: [{ source: 'adset.cost' }, { source: 'campaign.cost_per_result' }] }),
        mp('meta_pause_ad', { campaign_id: '9101', ad_id: '9302', references: [{ source: 'ad.cost_per_result' }] }), mp('meta_set_adset_budget', { campaign_id: '9102', adset_id: '9203', proposed_amount: 360 })];
      const bad = [[mp('meta_pause_adset', { campaign_id: '9101', adset_id: '9201', reason_th: 'ใช้เงินไป 98765 บาทโดยไม่ได้แชท' }), /98765/], [mp('meta_set_campaign_budget', { campaign_id: '9102', proposed_amount: 330 }), /ระดับแคมเปญ/], [mp('meta_set_adset_budget', { campaign_id: '9101', adset_id: '9201', proposed_amount: 1100 }), /ระดับชุด/],
        [mp('meta_set_adset_budget', { campaign_id: '9102', adset_id: '9203', proposed_amount: 500 }), /เกินเพดาน/], [mp('meta_pause_adset', { campaign_id: '9102', adset_id: '9203' }), /ไม่เหลือชุด/],
        [mp('meta_pause_ad', { campaign_id: '9102', ad_id: '9303' }), /ไม่เหลือโฆษณา/], [mp('meta_set_adset_budget', { campaign_id: '9103', adset_id: '9204', proposed_amount: 330 }), /ไม่ได้เปิดอยู่/],
        [mp('meta_pause_adset', { campaign_id: '9102', adset_id: '9201' }), /ไม่อยู่ในแคมเปญ/], [mp('pause_campaign', { campaign_id: '9101' }), /ไม่อยู่ในรายการที่อนุญาต/],
        [mp('meta_set_campaign_budget', { campaign_id: '9101', proposed_amount: 1200 }), /ซ้ำ/]];
      const proposals = [bad[0][0], ...good, ...bad.slice(1).map(b => b[0])];
      const collect = { proposals, reviews: proposals.map((_, i) => rv(i)), round: 0, revise: false, max_revisions: 2, max_revisions_reached: false, failed: [] };
      const [r] = await runCode(w8, 'Check Proposals', { input: [collect], runs: { 'Workflow Config': [[cfg8]], 'Build AI Input': [[mInput]], 'Build Optimizer Input': [[{ analyst_summary: 'สรุป', findings: [] }]], 'Collect Review': [[collect]] } });
      assert.equal(r.rejected.length, bad.length, JSON.stringify(r.rejected));
      bad.forEach(([, re], i) => assert.match(r.rejected[i].reason, re));
      mCards = Object.fromEntries(r.cards.map(c => [c.type, c]));
      assert.deepEqual(Object.keys(mCards).sort(), ['meta_pause_ad', 'meta_pause_adset', 'meta_set_adset_budget', 'meta_set_campaign_budget']);
      assert.equal(mCards.meta_set_campaign_budget.score, 95); assert.equal(mCards.meta_pause_adset.score, 75, 'ไม่ได้ตั้งหาแชท หัก 20'); assert.equal(mCards.meta_set_adset_budget.score, 75, 'ยังเรียนรู้ หัก 20');
      assert.deepEqual([mCards.meta_pause_ad.customer_id, mCards.meta_pause_ad.platform, mCards.meta_pause_ad.target_level, mCards.meta_pause_ad.ad_group_id], [ACC, 'meta', 'ad', '9201']);
    });
    await step('W8 กฎ: ชื่อที่มีตัวเลข / เทียบตัวข้างเคียง ผ่านได้ · ไม่เสนอหยุดหมดทุกตัว · ตัวที่เปิดไม่ตกจากรายการ · บัญชีที่ดึงล้มไม่ถูกวิเคราะห์', async () => {
      const { buildMetaInput, checkMetaProposals } = require('./code/w8-meta-proposals.js');
      const now = Date.now(), iso = n => new Date(now - n * 864e5).toISOString();
      const m = (cost, conv) => ({ cost, conversions: conv, cpa: conv ? cost / conv : null, link_clicks: 100, link_ctr: 0.02 });
      const rep = { period: { from: day(29), to: day(0) }, last_sync: { status: 'failed', rows_upserted: 5, date_to: day(0), received_at: iso(0) }, totals: m(1, 1), accounts: [{ id: '1', synced_at: iso(0), ...m(1, 1) }, { id: '2', synced_at: iso(9), ...m(1, 1) }],
        campaigns: [...Array.from({ length: 25 }, (_, i) => ({ campaign_id: String(100 + i), account_id: '1', name: 'ปิดแล้ว', status: 'PAUSED', ...m(9000 - i, 1) })), { campaign_id: '77', account_id: '1', name: 'เปิดอยู่', status: 'ACTIVE', ...m(500, 5) }, { campaign_id: '88', account_id: '2', name: 'บัญชีล้ม', status: 'ACTIVE', ...m(500, 5) }],
        items: ['หญิง 25-44 พัทยา 2026', 'ชาย 30-50'].map((name, i) => ({ id: String(701 + i), campaign_id: '77', account_id: '1', name, status: 'ACTIVE', optimization_goal: 'CONVERSATIONS', ...m([200, 91][i], [1, 2][i]) })), details: { ads: [] } };
      const inp = buildMetaInput(rep, {}, {});
      assert.equal(inp.skip_reason, null); assert.equal(inp.ai_input.rules.can_propose, true); assert.equal(inp.stale_accounts, 1);
      assert.equal(inp.ai_input.campaigns[0].campaign_id, '77'); assert.ok(!inp.ai_input.campaigns.some(c => c.campaign_id === '88'));
      const pz = (id, reason) => mp('meta_pause_adset', { campaign_id: '77', adset_id: id, plan_th: 'หยุดชุดโฆษณา หญิง 25-44 พัทยา 2026', reason_th: reason });
      const r = checkMetaProposals(inp, [pz('701', 'ชุดนี้ตกแชทละ 200 บาท ขณะที่ชุด ชาย 30-50 ตกแชทละ 45.5 บาท'), pz('702', 'ชุดนี้ก็ควรหยุดเหมือนกันทั้งหมด')], [rv(0), rv(1)]);
      assert.deepEqual(r.cards.map(c => c.target_id), ['701'], JSON.stringify(r.rejected)); assert.match(r.rejected[0].reason, /ไม่เหลือชุด/);
      assert.match(checkMetaProposals(inp, [pz('701', 'หญิง 25-44 พัทยา 2026 ใช้ไป 2026 บาท')], [rv(0)]).rejected[0].reason, /2026/);
      const twin = buildMetaInput({ ...rep, items: rep.items.map(x => ({ ...x, name: 'ซ้ำ' })) }, {}, {}); assert.equal(twin.ai_input.ad_sets[0].name_unique, false);
      const gate = w4.nodes.find(n => n.name === 'Google Proposal?').parameters.conditions.conditions[0].leftValue.replace(/^=\{\{/, '').replace(/\}\}$/, '');
      const isGoogle = type => new Function('$json', 'return ' + gate)({ proposal: { type } });
      assert.deepEqual([isGoogle('meta_pause_ad'), isGoogle('set_campaign_budget')], [false, true]);
    });
    await step('W8 → เว็บรับการ์ด Meta · หน้ารายละเอียดมีข้อมูล · ข้อความเป็น Meta', async () => {
      const expr = w8.nodes.find(n => n.name === 'Create Approval Card').parameters.jsonBody.replace(/^=\{\{/, '').replace(/\}\}$/, '');
      for (const c of Object.values(mCards)) {
        const r = await api('POST', '/proposals', JSON.parse(new Function('$json', '$', 'return ' + expr)(c, () => ({ first: () => ({ json: { meta_write_mode: 'simulate' } }) }))));
        assert.equal(r.status, 200, JSON.stringify(r.body)); c.id = r.body.id;
      }
      const root = base.replace('/api/agent/ads', '');
      const x = await fetch(root + '/ui/proposals/' + mCards.meta_pause_ad.id + '/context').then(r => r.json());
      assert.deepEqual([x.campaign?.campaign_id, x.ad_group?.id, x.ad?.ad_id, x.campaign_ad_groups.length, x.ad_group_ads.length], ['9101', '9201', '9302', 2, 2]);
      assert.equal(x.ad.clicks, 40, 'ใช้คลิกลิงก์'); assert.equal(x.campaign_daily.length, 6);
      const ref = mCards.meta_pause_adset.references.find(f => f.source === 'adset.cost');
      assert.equal(ref.value, 1200);
      const msg = (await fetch(root + '/ui/state').then(r => r.json())).messages.find(m => m.proposal_id === mCards.meta_pause_ad.id);
      assert.match(msg.text, /ปรับ Meta/); assert.match(msg.text, /ให้ Meta ตรวจ/); assert.ok(!/Google/.test(msg.text), msg.text);
      const [sum] = await runCode(w8, 'Build Summary', { input: [{ cards: [], discarded: [], rejected: [], rounds: 1, analyst_summary: 'ดี' }], runs: { 'Workflow Config': [[{ meta_write_mode: 'simulate' }]], 'Create Approval Card': [[{ ok: true }]], 'Build AI Input': [[mInput]] } });
      assert.match(sum.body, /1 ใบ/); assert.match(sum.body, /จำลอง/); assert.equal((await api('POST', '/summaries', sum)).status, 200);
    });
    const w9 = W('separate/w9-advisor.json');
    const side = (cost, conversions, result) => ({ result: result ? { date: 'x', body: result } : null, no_result_reason: result ? null : 'ข้อมูลเก่า', last_data: day(0), totals: { cost, clicks: 500, conversions, cpa: null }, change_pct: { cost: 12, conversions: -8, clicks: null, cpa: null } });
    const review = { ok: true, period: { from: day(29), to: day(0) }, google: side(44392, 750, 'แคมเปญหลักดีขึ้น'), meta: side(16280, 35, 'ชุดตั้งเป้าหมายผิด'), line_clicks: null,
      cards: [{ platform: 'google', name: 'Pool 25-44 2026', campaign: 'Pool Villa', plan: 'เพิ่มงบจาก 740 เป็น 900 บาท', reason: 'ดี', score: 88 }, { platform: 'meta', name: 'ชุด A', campaign: 'M', plan: 'หยุดชุด', reason: 'แพง', score: 70 }] };
    const advise = async (rv, output) => {
      const [inp] = await runCode(w9, 'Build Advisor Input', { input: [rv], runs: { 'Workflow Config': [[{ enable_advisor: true }]] } });
      const [sum] = await runCode(w9, 'Check Advice', { input: [output === undefined ? { error: 'x' } : { output }], runs: { 'Build Advisor Input': [[inp]] } });
      return { inp, sum };
    };
    await step('W9 Check Advice: คำตอบที่ถูกผ่าน · ตัวเลขแต่ง/ตัวเลขข้ามฝั่ง/การ์ดปลอม/ย้ายงบ ถูกตัด · AI ล้มยังส่งได้', async () => {
      const good = { google_th: 'Google ใช้เงิน 44,392 บาท ได้ 750 conversion', meta_th: 'Meta มีคนเริ่มแชท 35 ครั้ง', do_first: [{ text_th: 'เพิ่มงบ Pool 25-44 2026 จาก 740 เป็น 900 บาท แล้วดูผลใน 7 วัน', card_ref: 1 }], unclear_th: [] };
      const a = (await advise(review, good)).sum;
      assert.deepEqual(a.dropped, []); assert.equal(a.platform, 'all');
      for (const t of [good.google_th, good.meta_th, 'การ์ด Google: Pool 25-44 2026', 'ฝั่งไหนคุ้มกว่า']) assert.ok(a.body.includes(t), t);
      const b = (await advise(review, { google_th: 'Google ได้ 35 conversion ในช่วงนี้', meta_th: 'Meta มีคนเริ่มแชท 99 ครั้ง', do_first: [
        { text_th: 'กดอนุมัติการ์ดใบนี้ก่อนเลย', card_ref: 9 }, { text_th: 'ดูการ์ดปรับงบก่อนนะ', card_ref: null }, { text_th: 'ย้ายงบจาก Meta ไป Google', card_ref: null }, { text_th: 'หยุดชุด A เพราะใช้เงิน 44,392 บาท', card_ref: 2 }], unclear_th: ['Google คุ้มกว่า Meta อย่างชัดเจน'] })).sum;
      assert.equal(b.dropped.length, 7, JSON.stringify(b.dropped));
      assert.match(b.body, /Google: ใช้เงิน ฿44,392 \(เพิ่มขึ้น 12% จากช่วงก่อน\) · conversion 750 \(ลดลง 8%/); assert.match(b.body, /1\. ดูการ์ด Google: Pool 25-44 2026 \(คะแนน 88\)/); assert.ok(!/ย้ายงบ|99/.test(b.body));
      const c = (await advise(review)).sum; assert.match(c.body, /AI ตอบไม่ได้/); assert.match(c.body, /คนเริ่มแชท 35 ครั้ง/);
      assert.ok(!c.body.includes('⚠️')); assert.match((await advise({ ...review, google: { ...review.google, last_data: day(5) } }, good)).sum.body, new RegExp('Google: .*ข้อมูลมีถึงวันที่ ' + day(5)));
      assert.equal((await advise(review, { google_th: 5, do_first: 'x', unclear_th: null })).sum.platform, 'all', 'ตอบผิดรูปแบบไม่ล้ม');
    });
    await step('W9: มีผลฝั่งเดียว → บอกเหตุผลอีกฝั่ง · ไม่มีเลยหรือปิดไว้ → ไม่เรียก AI', async () => {
      const one = await advise({ ...review, meta: side(0, 0, null) }, { google_th: 'แคมเปญหลักดีขึ้น', meta_th: 'Meta ดีขึ้นมากเลยรอบนี้', do_first: [], unclear_th: [] });
      assert.equal(one.inp.skip_reason, ''); assert.match(one.sum.body, /Meta: ไม่มีผลวิเคราะห์รอบนี้ \(ข้อมูลเก่า\)/); assert.ok(!one.sum.body.includes('ดีขึ้นมาก'));
      assert.match((await advise({ ...review, google: side(1, 0, null), meta: side(0, 0, null) })).inp.skip_reason, /ไม่มีผลของ AI/);
      const [off] = await runCode(w9, 'Build Advisor Input', { input: [review], runs: { 'Workflow Config': [[{ enable_advisor: false }]] } });
      assert.match(off.skip_reason, /enable_advisor/);
    });
    await step('W9 ต่อเว็บจริง: /weekly-review เห็นผลและการ์ดของรอบนี้ · ไม่มีเลขบัญชี · บทสรุปเข้าแชท', async () => {
      const r = await api('GET', `/weekly-review?customer_id=${CID}&from=${day(29)}&to=${day(0)}`);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.ok(r.body.meta.result, 'W8 ส่งบทสรุปแล้ว'); assert.ok(r.body.google.totals.cost > 0);
      assert.ok(r.body.cards.some(c => c.platform === 'meta')); assert.ok(r.body.cards.every(c => c.name && c.plan));
      assert.ok(!JSON.stringify(r.body).includes(CID) && !JSON.stringify(r.body).includes(ACC), 'เลขบัญชีหลุด');
      const { sum } = await advise(r.body, { google_th: '', meta_th: '', do_first: [], unclear_th: [] });
      const p = await api('POST', '/summaries', sum); assert.equal(p.status, 200); assert.ok(p.body.chat_message_id);
      // บทสรุปของตัวแนะนำเองต้องไม่ถูกอ่านกลับมาเป็นผลของฝั่งใด
      assert.equal((await api('GET', `/weekly-review?from=${day(29)}&to=${day(0)}`)).body.meta.result.date, r.body.meta.result.date);
      for (const [wf, plat] of [[w3, 'google'], [w8, 'meta']]) assert.ok(wf.nodes.find(n => n.name === 'Build Summary').parameters.jsCode.includes(`platform: '${plat}'`));
    });
    await step('กติกา W9: ต่อแค่เว็บของเรา · จาก AI Advisor ไปไม่ถึงการ์ดหรือจุดแก้โฆษณา (ทั้งไฟล์แยกและไฟล์หลัก)', async () => {
      const urls = w9.nodes.filter(n => n.type.endsWith('.httpRequest')).map(n => /ads\/([a-z-]+)/.exec(n.parameters.url)[1]).sort();
      assert.deepEqual(urls, ['messages', 'summaries', 'weekly-review']);
      for (const wf of [w9, all]) { const seen = new Set(['AI Advisor']), q = ['AI Advisor']; while (q.length) for (const t of Object.values(wf.connections[q.shift()] || {}).flat(2)) if (!seen.has(t.node)) { seen.add(t.node); q.push(t.node); }
        assert.deepEqual([...seen], ['AI Advisor', 'Check Advice', 'Post Weekly Advice']); }
    });
    await step('W4 แถว Meta: อนุมัติ → อ่านค่าจริง (GET) → ตรง = จำลอง · เปลี่ยน = stale · อ่านไม่ได้ = failed · ไม่ค้าง executing', async () => {
      const root = base.replace('/api/agent/ads', '') + '/ui/proposals/';
      const claim = async c => { const a = await fetch(root + c.id + '/approve', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user_id: 'u1' }) }); assert.equal(a.status, 200, await a.text()); const r = await api('POST', '/proposals/' + c.id + '/claim'); assert.equal(r.status, 200); return r.body.proposal; };
      const cfg4 = w4.nodes.find(n => n.name === 'Workflow Config').parameters.assignments.assignments.reduce((o, a) => ({ ...o, [a.name]: a.value }), {});
      const run = async (p, res, c = {}) => { const [q] = await runCode(w4, 'Build Meta Read', { input: [{ proposal: p }] }); const [o] = await runCode(w4, 'Check Meta Value', { runs: { 'Workflow Config': [[{ ...cfg4, ...c }]], 'Build Meta Read': [[q]] }, input: [res] }); return { q, o }; };
      const report = async (o, want) => { const r = await api('POST', '/proposals/' + o.proposal_id + '/result', { status: o.status, error: o.error, result: o.result }); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal((await api('GET', '/proposals/' + o.proposal_id)).body.proposal.status, want); };
      const b = await claim(mCards.meta_set_campaign_budget), camp = v => ({ id: '9101', account_id: ACC, effective_status: 'ACTIVE', daily_budget: v });
      const ok = await run(b, camp('100000'), { google_write_mode: 'google', execute_mode: 'live' });
      assert.equal(ok.q.path, '9101'); assert.equal(ok.o.status, 'simulated', 'ต่อให้เปิดเขียน Google แถว Meta ก็ยังจำลอง'); assert.deepEqual(ok.o.result.request, { object_id: '9101', body: { daily_budget: 110000 } });
      assert.equal((await run(b, camp('120000'))).o.status, 'stale'); assert.equal((await run(b, { ...camp('100000'), account_id: '1' })).o.status, 'failed'); assert.equal((await run(b, { ...camp('100000'), effective_status: 'PAUSED' })).o.status, 'stale');
      assert.equal((await run({ ...b, approved: { amount: 5000 } }, camp('100000'))).o.status, 'failed', 'เกินเพดาน');
      await report(ok.o, 'simulated');
      const s = await claim(mCards.meta_pause_adset), rows = (...x) => ({ data: x.map(([id, st]) => ({ id, account_id: ACC, effective_status: st })) });
      const pz = await run(s, rows(['9202', 'ACTIVE'], ['9201', 'ACTIVE'])); assert.equal(pz.q.path, '9101/adsets'); assert.equal(pz.o.status, 'simulated'); assert.deepEqual(pz.o.result.request.body, { status: 'PAUSED' });
      const last = await run(s, rows(['9202', 'ACTIVE'], ['9201', 'PAUSED'])); assert.equal(last.o.status, 'stale'); await report(last.o, 'stale');
      const a = await claim(mCards.meta_pause_ad), err = await run(a, { error: { statusCode: 400, error: '{"error":{"message":"API access blocked.","code":200}}' } });
      assert.equal(err.o.status, 'failed'); assert.match(err.o.error, /API access blocked/); await report(err.o, 'failed');
      const ad = (id, st, set) => ({ id, account_id: ACC, adset_id: set, effective_status: st });
      assert.equal((await run(a, { data: [ad('9302', 'ACTIVE', '9201'), ad('9399', 'ACTIVE', '9202')] })).o.status, 'stale', 'ชิ้นที่เหลืออยู่คนละชุด');
      await assert.rejects(runCode(w4, 'Build Meta Read', { input: [{ proposal: { ...a, campaign_id: '1/../x' } }] }), /campaign_id/);
    });
    await step('W4 เขียน Meta: ต้องเปิดโหมด + อยู่ในรายการบัญชี · เชื่อค่าที่อ่านกลับ · validate_only ไม่นับว่าแก้', async () => {
      const cfg4 = w4.nodes.find(n => n.name === 'Workflow Config').parameters.assignments.assignments.reduce((o, a) => ({ ...o, [a.name]: a.value }), {});
      const p = { id: 'px', type: 'meta_set_campaign_budget', customer_id: ACC, campaign_id: '9101', target_id: '9101', before: { amount: 1000 }, proposed: { amount: 1100 } };
      const check = async (c, prop = p, res = { id: '9101', account_id: ACC, effective_status: 'ACTIVE', daily_budget: '100000' }) => (await runCode(w4, 'Check Meta Value', { runs: { 'Workflow Config': [[{ ...cfg4, ...c }]], 'Build Meta Read': [[{ proposal: prop }]] }, input: [res] }))[0];
      const after = async (o, sent, back) => (await runCode(w4, 'Check Meta Write', { runs: { 'Workflow Config': [[cfg4]], 'Check Meta Value': [[o]], 'Write Meta Ads': [[sent]] }, input: [back] }))[0];
      const gate = w4.nodes.find(n => n.name === 'Send To Meta?').parameters.conditions.conditions[0].leftValue.slice(3, -2), goes = o => new Function('$json', 'return ' + gate)(o);
      for (const c of [{}, { meta_write_mode: 'LIVE' }, { meta_write_mode: 'google', meta_allowed_account_ids: ACC }]) { const o = await check(c); assert.equal(o.status, 'simulated'); assert.equal(goes(o), false); }
      for (const m of ['live', 'validate_only']) { const o = await check({ meta_write_mode: m, meta_allowed_account_ids: '1,2' }); assert.equal(o.status, 'failed'); assert.match(o.error, /meta_allowed_account_ids/); assert.equal(goes(o), false); }
      const on = { meta_allowed_account_ids: '1, act_' + ACC };
      assert.equal(goes(await check({ ...on, meta_write_mode: 'live' }, p, { id: '9101', account_id: ACC, effective_status: 'ACTIVE', daily_budget: '130000' })), false, 'ค่าเปลี่ยนไปแล้วไม่ส่ง');
      const live = await check({ ...on, meta_write_mode: 'live' }); assert.equal(goes(live), true);
      assert.deepEqual(live.send, { object_id: '9101', body: { daily_budget: 110000 } }); assert.equal(live.result.dry_run, false);
      const good = await after(live, { success: true }, { id: '9101', daily_budget: '110000' }); assert.equal(good.status, 'applied'); assert.equal(good.result.value_after_write, 1100);
      assert.equal((await after(live, { error: { message: 'timeout' } }, { daily_budget: '110000' })).status, 'applied', 'คำตอบหายแต่แก้ไปแล้ว');
      const no = await after(live, { error: { error: { message: 'No permission', code: 200 } } }, { daily_budget: '100000' }); assert.equal(no.status, 'failed'); assert.match(no.error, /No permission/);
      assert.equal((await after(live, { success: true }, { daily_budget: '100000' })).status, 'failed'); assert.match((await after(live, { success: true }, { error: { message: 'x' } })).error, /ไม่รู้ว่าแก้สำเร็จไหม/);
      const dry = await check({ ...on, meta_write_mode: 'validate_only' }); assert.deepEqual(dry.send.body.execution_options, ['validate_only']);
      const v = await after(dry, { success: true }, { daily_budget: '100000' }); assert.equal(v.status, 'simulated'); assert.equal(v.result.validated, true);
      assert.match((await after(dry, { success: true }, { daily_budget: '110000' })).result.warning, /เปลี่ยนไปแล้ว/);
      const pz = await check({ ...on, meta_write_mode: 'live' }, { ...p, type: 'meta_pause_ad', target_id: '9302', before: { status: 'ACTIVE' }, proposed: { status: 'PAUSED' } }, { data: ['9302', '9301'].map(id => ({ id, account_id: ACC, adset_id: '9201', effective_status: 'ACTIVE' })) });
      assert.deepEqual(pz.send, { object_id: '9302', body: { status: 'PAUSED' } }); assert.equal(pz.read_fields, 'id,status'); assert.equal((await after(pz, { success: true }, { status: 'PAUSED' })).status, 'applied');
    });
    await step('กติกา Meta: เขียนได้จุดเดียวคือ Write Meta Ads (ค่าเริ่มต้นจำลอง) · ที่เหลือ GET · W8 ไม่ต่อ Meta / Google · AI ไปไม่ถึงจุดเขียน', async () => {
      for (const wf of [w4, all, w8]) for (const n of wf.nodes.filter(n => n.name !== 'Fetch Meta Data' && /graph\.facebook\.com|facebookGraphApi/.test(JSON.stringify([n.parameters, n.credentials])))) { const write = n.name === 'Write Meta Ads'; assert.ok(['Read Meta Value', 'Write Meta Ads', 'Read Back Meta Value'].includes(n.name)); assert.equal(n.parameters.method, write ? 'POST' : 'GET'); assert.equal(!!n.parameters.sendBody, write); if (write) assert.ok(!n.retryOnFail, 'ห้ามยิงซ้ำเอง'); }
      for (const wf of [w4, w8, all]) assert.equal(wf.nodes.find(n => n.name === 'Workflow Config').parameters.assignments.assignments.find(x => x.name === 'meta_write_mode').value, 'simulate');
      for (const wf of [w4, all]) assert.deepEqual(Object.entries(wf.connections).filter(([, c]) => (c.main || []).flat().some(t => t.node === 'Write Meta Ads')).map(([f]) => f), ['Send To Meta?']);
      for (const ai of all.nodes.filter(n => n.type.includes('chainLlm')).map(n => n.name)) { const s = new Set([ai]), q = [ai]; while (q.length) for (const t of Object.values(all.connections[q.shift()] || {}).flat(2)) if (!s.has(t.node)) { s.add(t.node); q.push(t.node); } assert.ok(!s.has('Write Meta Ads'), ai); }
      assert.ok(!/googleapis|graph\.facebook|:mutate/.test(JSON.stringify(w8.nodes.filter(n => !n.type.includes('stickyNote')).map(n => n.parameters))));
      const next = (n, i) => (w4.connections[n].main[i] || []).map(t => t.node);
      assert.deepEqual(next('Google Proposal?', 0), ['Prepare Approved Change']); assert.deepEqual(next('Google Proposal?', 1), ['Build Meta Read']);
      const seen = new Set(['Build Meta Read']), q = ['Build Meta Read']; while (q.length) for (const t of Object.values(w4.connections[q.shift()] || {}).flat(2)) if (!seen.has(t.node)) { seen.add(t.node); q.push(t.node); }
      assert.deepEqual([...seen], ['Build Meta Read', 'Read Meta Value', 'Check Meta Value', 'Send To Meta?', 'Write Meta Ads', 'Report Meta Result', 'Read Back Meta Value', 'Check Meta Write']);
    });

    await step('W6 Tag: อ่าน Tag Manager (GET) → แปลงชื่อ/ปลายทาง → เตือนนับซ้ำ, GA4 หลายตัว, event ที่หยุด · ส่งซ้ำ = แทนชุดเดิม', async () => {
      const w6 = W('separate/w6-ga4.json');
      for (const n of w6.nodes.filter(n => JSON.stringify(n.parameters).includes('tagmanager.googleapis.com') && !n.type.includes('sticky'))) assert.equal(n.parameters.method, 'GET', n.name);
      assert.equal(w6.nodes.find(n => n.name === 'Workflow Config').parameters.assignments.assignments.find(a => a.name === 'gtm_container_id').value, '');
      const p = o => Object.entries(o).map(([key, value]) => ({ key, value }));
      const tag = (tagId, name, type, param, trig, paused) => ({ tagId, name, type, parameter: p(param), firingTriggerId: [trig], paused });
      const live = { containerVersionId: '9', container: { publicId: 'GTM-TEST1', name: 'test' }, trigger: [{ triggerId: '5', name: 'Click LINE' }], variable: [{ name: 'GA ID', type: 'c', parameter: p({ value: 'G-AAA' }) }],
        tag: [tag('1', 'Line A', 'awct', { conversionId: '99', conversionLabel: 'x' }, '5'), tag('2', 'Line B', 'awct', { conversionId: '99', conversionLabel: 'x' }, '5'), tag('3', 'Config', 'googtag', { tagId: 'G-BBB' }, '2147479553'),
          tag('4', 'Add LINE', 'gaawe', { eventName: 'Add LINE', measurementIdOverride: '{{GA ID}}' }, '5'), tag('5', 'Call', 'gaawe', { eventName: 'Call', measurementIdOverride: '{{GA ID}}' }, '5', true)] };
      const [out] = await runCode(w6, 'Map Tags', { input: [live] });
      assert.deepEqual([out.tags[3].destination, out.tags[2].triggers[0], out.tags[0].destination], ['G-AAA', 'เปิดทุกหน้า', 'AW-99/x']);
      assert.equal((await api('POST', '/ingest/gtm', { ...out, tags: [...out.tags, { ...out.tags[0], tag_id: '9' }] })).body.tags, 6);
      assert.equal((await api('POST', '/ingest/gtm', out)).body.tags, 5);
      assert.equal((await api('POST', '/ingest/gtm', { container_id: 'x', tags: [] })).status, 400);
      const { tags } = await fetch(base.replace('/api/agent/ads', '') + '/ui/ga4').then(r => r.json());
      assert.equal(tags.list.length, 5, 'tag ที่ถูกลบหายไปด้วย');
      assert.deepEqual(tags.warnings.map(w => [w.kind, w.names.slice().sort()]), [['duplicate', ['Line A', 'Line B']], ['many_ga4', ['G-AAA', 'G-BBB']], ['paused_event', ['Call']]]);
    });
    await step('W6 GA4: แปลงแถว → /ingest/ga4 → รายงานแยกของ GA4 · โดเมนไม่ตรงโฆษณา = ข้อมูลทดสอบ · ไม่มี AI', async () => {
      const w6 = W('separate/w6-ga4.json');
      assert.ok(!w6.nodes.some(n => n.type.includes('langchain')) && !JSON.stringify(w6).includes(':mutate'));
      const ga = (date, host, sm, camp, page, ...m) => ({ dimensionValues: [date, host, sm, camp, page].map(value => ({ value })), metricValues: m.map(v => ({ value: String(v) })) });
      const ymd = d => d.replace(/-/g, ''), today = new Date(Date.now() + 7 * 3600e3 - 864e5).toISOString().slice(0, 10);
      const out = await runCode(w6, 'Map GA4 Rows', { runs: { 'GA4 Run Context': [[{ property_id: '123' }]] }, input: [{ reports: [
        { rows: [ga(ymd(today), 'test.example', 'google / cpc', '101', '/a', 10, 6, 2, 300), ga(ymd(today), 'test.example', '(direct) / (none)', '(not set)', '/', 5, 1, 0, 30)] },
        { rows: [{ dimensionValues: [ymd(today), 'test.example', 'google / cpc', 'click_line'].map(value => ({ value })), metricValues: [{ value: '2' }] }, { dimensionValues: [ymd(today), 'test.example', 'google / cpc', 'page_view'].map(value => ({ value })), metricValues: [{ value: '0' }] }] },
        { rows: [{ dimensionValues: [ymd(today), 'test.example', 'google / cpc', 'mobile'].map(value => ({ value })), metricValues: [10, 6, 2, 300].map(v => ({ value: String(v) })) }] },
        { rows: [] },
        { rows: [ga(ymd(today), 'test.example', 'google / cpc', 'Chonburi', 'Pattaya', 10, 6, 2, 300)] }
      ] }] });
      assert.equal(out[0].rows[0].date, today);
      assert.equal((await api('POST', '/ingest/ga4', out[0])).body.rows_upserted, 2);
      assert.equal((await api('POST', '/ingest/ga4', out[0])).body.rows_upserted, 2, 'ดึงซ้ำ = ทับของเดิม');
      const bad = await api('POST', '/ingest/ga4', { property_id: '123', rows: [{ date: today, sessions: 'สิบ' }] });
      assert.equal(bad.status, 400); assert.match(bad.body.error, /rows\[0\]\.sessions/);
      const rep = await fetch(base.replace('/api/agent/ads', '') + '/ui/ga4?days=28').then(r => r.json());
      assert.equal(rep.totals.sessions, 15); assert.equal(rep.paid.sessions, 10); assert.equal(rep.is_test, true); assert.equal(rep.hosts[0].key, 'test.example');
      assert.equal(rep.totals.seconds_per_session, 22); assert.equal(rep.period.days, 1, 'ช่วงวันที่ = ข้อมูลที่มีจริง');
      assert.deepEqual(rep.events.map(e => [e.key, e.paid_key_events]), [['click_line', 2]]);
      // กด LINE: รวมลิงก์ลูกค้า ไม่นับเจ้าของที่พัก
      const w6cfg = w6.nodes.find(n => n.name === 'Workflow Config').parameters.assignments.assignments.reduce((o, a) => ({ ...o, [a.name]: a.value }), {});
      const click = (sm, code, v) => ({ dimensionValues: [ymd(today), sm, '/a', 'https://lin.ee/' + code].map(value => ({ value })), metricValues: [{ value: String(v) }] });
      const [ln] = await runCode(w6, 'Map LINE Clicks', { runs: { 'Workflow Config': [[w6cfg]], 'GA4 Run Context': [[{ property_id: '123' }]] }, input: [{ rowCount: 4, rows: [click('google / cpc', 'o7yzJOxL', 2), click('google / cpc', 'N6sR3zf', 3), click('google / cpc', 'g32rYE9', 7), click('(direct) / (none)', 'N6sR3zf', 1)] }] });
      assert.equal((await api('POST', '/ingest/ga4-line', ln)).body.rows_upserted, 4);
      const { line } = await fetch(base.replace('/api/agent/ads', '') + '/ui/ga4?days=28').then(r => r.json());
      assert.equal(line.customer_social, 0); assert.deepEqual([line.customer, line.customer_paid, line.links.find(l => !l.is_customer).name], [6, 5, 'เจ้าของที่พักลงประกาศ']);
      assert.deepEqual([line.pages[0].page, line.pages[0].paid_sessions, line.pages[0].paid_rate], ['/a', 10, 0.5]);
      assert.equal(rep.devices[0].paid_sessions, 10); assert.equal(rep.areas[0].key, 'Chonburi · Pattaya');
    });
    await step('กติกา: :mutate มีแค่ W4 Mutate Google Ads + W3 Validate (validateOnly ตายตัว) · AI ไม่มีเส้นตรงไป Google', async () => {
      const hits = [w1, w3, w4, w5].flatMap(wf => wf.nodes.filter(n => JSON.stringify(n.parameters).includes(':mutate')).map(n => wf.name + ' / ' + n.name));
      assert.deepEqual(hits.sort(), ['Smartboss Ads 2.1 - W3 Weekly AI / Validate With Google', 'Smartboss Ads 2.1 - W4 Execute / Mutate Google Ads']);
      assert.match(w3.nodes.find(n => n.name === 'Validate With Google').parameters.jsonBody, /validateOnly: true/);
      for (const wf of [w1, w4, w5]) assert.ok(!wf.nodes.some(n => n.type.includes('langchain')), wf.name);
      const ai = w3.nodes.filter(n => n.type.includes('chainLlm')).map(n => n.name);
      assert.deepEqual(ai, ['AI Analyst', 'AI Optimizer', 'AI Reviewer']);
      // AI ไม่มีเส้นตรงไป node ที่เรียก Google (ต้องผ่าน Check Proposals ที่เป็นโค้ด)
      const next = n => Object.values(w3.connections[n] || {}).flat(2).map(t => t.node);
      for (const n of ai) assert.ok(!next(n).includes('Validate With Google'));
      const w4hook = w4.nodes.find(n => n.type === 'n8n-nodes-base.webhook');
      assert.equal(w4hook.parameters.path, 'smartboss-ads-2-1');
    });
  } finally { await cleanup(); }
  console.log(`\nผ่าน ${pass} ข้อ`);
  process.exit(0);
})().catch(e => { console.error('✗', e); process.exit(1); });
