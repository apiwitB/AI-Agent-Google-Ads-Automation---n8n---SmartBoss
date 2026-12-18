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
const w3 = W('w3-weekly-ai.json'), w4 = W('w4-execute.json'), w5 = W('w5-error.json'), w1 = W('w1-sync.json'), all = W('w-all-in-one.json');
let pass = 0;
const step = async (name, fn) => { await fn(); pass++; console.log('  ✓', name); };

// จำลองสภาพแวดล้อมของ Code node: runs = { 'ชื่อ node': [[json ของ run 0], [json ของ run 1], ...] }
async function runCode(wf, nodeName, { runs = {}, input = [], runIndex = 0 } = {}) {
  const node = wf.nodes.find(n => n.name === nodeName);
  if (!node) throw new Error('ไม่มี node ' + nodeName);
  const $ = name => {
    const r = runs[name];
    if (!r) throw new Error(`node ${name} ยังไม่ได้รัน`);
    const pick = (b, i) => r[i === undefined ? r.length - 1 : i];
    return { isExecuted: true, first: (b, i) => ({ json: pick(b, i)[0] }), all: (b, i) => pick(b, i).map(json => ({ json })), item: { json: pick()[0] } };
  };
  const $input = { first: () => ({ json: input[0] }), all: () => input.map(json => ({ json })) };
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
      const google = amount => ({ results: [{ campaign: { campaignBudget: `customers/${CID}/campaignBudgets/9001` }, campaignBudget: { amountMicros: String(amount * 1e6), referenceCount: '1' } }] });
      const runs = { 'Workflow Config': [[w4cfg]], 'Build Read Request': [[rq]] };
      const [ok] = await runCode(w4, 'Check Current Value', { runs, input: [google(1000)] });
      assert.equal(ok.matches, true); assert.equal(ok.dry_run, true);
      assert.equal(ok.mutate.collection, 'campaignBudgets'); assert.equal(ok.mutate.body.validateOnly, true);
      assert.equal(ok.mutate.body.operations[0].update.amountMicros, '1200000000');
      const [stale] = await runCode(w4, 'Check Current Value', { runs, input: [google(1100)] });
      assert.equal(stale.matches, false); assert.equal(stale.mutate, null); assert.match(stale.stale_error, /1,100/);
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
    await step('ไฟล์รวม: W1+W3+W4 ครบ · ชื่อไม่ซ้ำ · $("…") ชี้ node ที่มีจริง · AI ไปไม่ถึง Mutate · โค้ดในไฟล์รวมทำงานเหมือนไฟล์แยก', async () => {
      const real = wf => wf.nodes.filter(n => !n.type.includes('stickyNote'));
      assert.equal(real(all).length, real(w1).length + real(w3).length + real(w4).length);
      const names = all.nodes.map(n => n.name);
      assert.equal(new Set(names).size, names.length);
      for (const n of ['Sync Config', 'AI Config', 'Execute Config', 'Mutate Google Ads', 'Smartboss Webhook', 'Weekly Monday 08:00', 'Daily 06:00']) assert.ok(names.includes(n), n);
      for (const m of JSON.stringify(all.nodes.map(n => n.parameters)).matchAll(/\$\(\\?'([^'\\]+)/g)) assert.ok(names.includes(m[1]), 'อ้าง ' + m[1]);
      const next = n => Object.values(all.connections[n] || {}).flat(2).map(t => t.node);
      for (const ai of all.nodes.filter(n => n.type.includes('chainLlm')).map(n => n.name)) {
        const seen = new Set([ai]), q = [ai]; while (q.length) for (const t of next(q.shift())) if (!seen.has(t)) { seen.add(t); q.push(t); }
        assert.ok(!seen.has('Mutate Google Ads'), ai);
      }
      const hits = all.nodes.filter(n => JSON.stringify(n.parameters).includes(':mutate')).map(n => n.name).sort();
      assert.deepEqual(hits, ['Mutate Google Ads', 'Validate With Google']);
      // Check Current Value ในไฟล์รวมอ่านค่าจาก Execute Config
      const ecfg = all.nodes.find(n => n.name === 'Execute Config').parameters.assignments.assignments.reduce((o, a) => ({ ...o, [a.name]: a.value }), {});
      const rq = { proposal_id: 'p', customer_id: CID, campaign_id: '101', change_type: 'set_campaign_budget', before_amount: 1000, new_amount: 1100, read_query: 'x' };
      const [ok] = await runCode(all, 'Check Current Value', { runs: { 'Execute Config': [[ecfg]], 'Build Read Request': [[rq]] }, input: [{ results: [{ campaign: { campaignBudget: 'customers/' + CID + '/campaignBudgets/9001' }, campaignBudget: { amountMicros: '1000000000', referenceCount: '1' } }] }] });
      assert.equal(ok.matches, true); assert.equal(ok.mutate.body.validateOnly, true);
      // W5: ล้มที่ node ของ Sync ในไฟล์รวม → นับเป็น sync
      const ev = { workflow: { name: all.name }, execution: { id: '9', lastNodeExecuted: 'Fetch Ad Daily', error: { message: 'x' } } };
      assert.equal((await runCode(w5, 'Format Error', { runs: { 'Error Trigger': [[ev]] } }))[0].is_sync, true);
      assert.equal((await runCode(w5, 'Format Error', { runs: { 'Error Trigger': [[{ ...ev, execution: { ...ev.execution, lastNodeExecuted: 'AI Optimizer' } }]] } }))[0].is_sync, false);
    });
    await step('W5 Format Error: W1 ล้ม → is_sync · อื่นๆ → ข้อความแชท', async () => {
      const ev = { workflow: { name: 'Smartboss Ads 2.1 - W1 Sync' }, execution: { id: '42', lastNodeExecuted: 'Fetch Campaign Daily', error: { message: 'USER_PERMISSION_DENIED' } } };
      const [a] = await runCode(w5, 'Format Error', { runs: { 'Error Trigger': [[ev]] } });
      assert.equal(a.is_sync, true); assert.match(a.text, /Fetch Campaign Daily/);
      const [b] = await runCode(w5, 'Format Error', { runs: { 'Error Trigger': [[{ ...ev, workflow: { name: 'Smartboss Ads 2.1 - W3 Weekly AI' }, execution: { ...ev.execution, lastNodeExecuted: 'AI Optimizer' } }]] } });
      assert.equal(b.is_sync, false);
    });

    await step('กติกา: :mutate มีแค่ W4 Mutate Google Ads + W3 Validate (validateOnly ตายตัว) · AI อยู่แค่ W3', async () => {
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
