// ทดสอบ workflow ขั้นที่ 1 โดยไม่ต้องมี n8n หรือ Google:
// รันโค้ดจริงของทุก Code node ใน workflows/smartboss-ads-step1-sync-analyze.json กับคำตอบรูปแบบ searchStream จำลอง
// แล้วยิง HTTP แบบเดียวกับ HTTP node เข้า smartboss-mock ที่เปิดชั่วคราว (ฐานข้อมูลชั่วคราว ลบทิ้งตอนจบ)
// ใช้: node tests/check_step1.js
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert/strict');

const ROOT = path.join(__dirname, '..');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'step1-'));
process.env.SMARTBOSS_API_TOKEN = 'sbads_step1_test';
const wf = JSON.parse(fs.readFileSync(path.join(ROOT, 'workflows', 'smartboss-ads-step1-sync-analyze.json'), 'utf8'));
const code = name => { const n = wf.nodes.find(x => x.name === name); assert.ok(n, 'ไม่พบ node ' + name); return n.parameters.jsCode; };
const cfgNode = wf.nodes.find(n => n.name === 'Pipeline Config');

// ---------- n8n stubs ----------
const BKK = 7 * 3600e3;
function luxonish(ms) {
  return {
    setZone: () => luxonish(ms), startOf: () => luxonish(Math.floor((ms + BKK) / 864e5) * 864e5 - BKK),
    minus: ({ days }) => luxonish(ms - days * 864e5), toFormat: () => new Date(ms + BKK).toISOString().slice(0, 10), toISO: () => new Date(ms).toISOString()
  };
}
const outputs = {};
const $ = name => ({ first: () => (outputs[name] || [])[0], all: () => outputs[name] || [], get isExecuted() { return name in outputs; } });
async function run(name, input) {
  const fn = new Function('$', '$input', '$now', `return (async () => {\n${code(name)}\n})();`);
  const out = await fn($, { all: () => input, first: () => input[0] }, luxonish(Date.now()));
  outputs[name] = out;
  return out;
}

// ---------- Google searchStream จำลอง (camelCase, int64 เป็น string) ----------
const day = n => new Date(Date.now() + BKK - n * 864e5).toISOString().slice(0, 10);
function stream(results) { return [{ json: { results, fieldMask: 'x', requestId: 'r' } }]; }
const CAMPS = [
  { id: '111', name: 'Search Location', conv: 3, cost: 90e6, lost: 0.18, ps: 'ELIGIBLE' },
  { id: '222', name: 'Search Category', conv: 1, cost: 80e6, lost: 0.02, ps: 'ELIGIBLE' },
  { id: '333', name: 'Search Focus', conv: 0.2, cost: 120e6, lost: 0.01, ps: 'LEARNING' },
  { id: '444', name: 'Search Partner', conv: 0, cost: 30e6, lost: 0, ps: 'LIMITED' }
];
const campaignRes = [], agRes = [], kwRes = [], stRes = [];
for (let d = 60; d >= 1; d--) for (const c of CAMPS) {
  const k = d > 30 ? 0.9 : 1; // ช่วงก่อนหน้าแย่กว่าเล็กน้อย
  const m = { impressions: String(Math.round(900 * k)), clicks: String(Math.round(90 * k)), costMicros: String(Math.round(c.cost * k)), conversions: c.conv * k, conversionsValue: d === 5 && c.id === '111' ? 20 : 0 };
  campaignRes.push({ campaign: { id: c.id, name: c.name, status: 'ENABLED', advertisingChannelType: 'SEARCH', primaryStatus: c.ps, biddingStrategyType: 'MAXIMIZE_CONVERSIONS' }, campaignBudget: { amountMicros: '1000000000' }, segments: { date: day(d) }, metrics: { ...m, searchImpressionShare: 0.6, searchBudgetLostImpressionShare: c.lost, searchRankLostImpressionShare: 0.2 } });
  agRes.push({ adGroup: { id: c.id + '1', name: 'AG ' + c.name, status: 'ENABLED' }, campaign: { id: c.id }, segments: { date: day(d) }, metrics: m });
  kwRes.push({ adGroupCriterion: { criterionId: c.id + '01', keyword: { text: 'kw ' + c.name, matchType: 'PHRASE' }, status: 'ENABLED' }, adGroup: { id: c.id + '1' }, campaign: { id: c.id }, segments: { date: day(d) }, metrics: m });
  stRes.push({ searchTermView: { searchTerm: 'ฟรี ' + c.id }, adGroup: { id: c.id + '1' }, campaign: { id: c.id }, segments: { date: day(d) }, metrics: { impressions: '10', clicks: '1', costMicros: '9000000', conversions: 0 } });
}

let pass = 0;
const step = async (name, fn) => { await fn(); pass++; console.log('  ✓', name); };

(async () => {
  const { server, db } = require(path.join(ROOT, 'smartboss-mock', 'server.js'));
  await new Promise(r => server.listen(Number(process.env.STEP1_KEEP_PORT || 0), r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const H = { 'content-type': 'application/json', authorization: 'Bearer sbads_step1_test' };
  const send = async (p, items) => { const res = []; for (const i of items) { const r = await fetch(base + '/api/agent/ads/' + p, { method: 'POST', headers: H, body: JSON.stringify(i.json) }); const j = await r.json(); assert.equal(r.status, 200, p + ': ' + JSON.stringify(j)); res.push({ json: j }); } outputs['Send ' + p] = res; return res; };

  // Pipeline Config (ค่าในไฟล์ + customer_id ทดสอบ)
  const cfg = Object.fromEntries(cfgNode.parameters.assignments.assignments.map(a => [a.name, a.value]));
  cfg.customer_id = '123-456-7890';
  outputs['Pipeline Config'] = [{ json: cfg }];

  await step('ไม่มีข้อมูลหลอกใน Pipeline Config (customer_id ว่าง)', async () => assert.equal(cfgNode.parameters.assignments.assignments.find(a => a.name === 'customer_id').value, ''));
  await step('Run Context ไม่ยอมถ้า customer_id ว่าง', async () => {
    outputs['Pipeline Config'] = [{ json: { ...cfg, customer_id: '' } }];
    await assert.rejects(run('Run Context', []), /customer_id/);
    outputs['Pipeline Config'] = [{ json: cfg }];
  });
  await step('Run Context: ช่วงวันที่นับถึงเมื่อวาน', async () => {
    const c = (await run('Run Context', []))[0].json;
    assert.equal(c.customer_id, '1234567890'); assert.equal(c.sync_to, day(1)); assert.equal(c.sync_from, day(60)); assert.equal(c.analysis_from, day(30)); assert.equal(c.comparison_covered, true);
  });
  await step('Map Account → POST /accounts', async () => { await send('accounts', await run('Map Account', stream([{ customer: { id: '1234567890', descriptiveName: 'Test Account', currencyCode: 'THB', timeZone: 'Asia/Bangkok' } }]))); });
  await step('Map Campaign Rows → /ingest/campaigns (micros, primary_status)', async () => {
    const out = await run('Map Campaign Rows', stream(campaignRes));
    assert.equal(out[0].json.rows.length, 240);
    const r = out[0].json.rows[0];
    assert.equal(typeof r.cost_micros, 'number'); assert.equal(r.primary_status, 'ELIGIBLE'); assert.equal(r.daily_budget_micros, 1e9);
    await send('ingest/campaigns', out);
  });
  await step('Map Ad Group / Keyword / Search Term Rows → ingest', async () => {
    await send('ingest/ad-groups', await run('Map Ad Group Rows', stream(agRes)));
    await send('ingest/keywords', await run('Map Keyword Rows', stream(kwRes)));
    await send('ingest/search-terms', await run('Map Search Term Rows', stream(stRes)));
  });
  await step('Map: คำตอบว่าง (searchStream ไม่มีแถว) ยังส่งได้', async () => {
    const out = await run('Map Keyword Rows', [{ json: {} }]);
    assert.deepEqual(out[0].json.rows, []);
    await run('Map Keyword Rows', stream(kwRes)); // คืนค่าเดิมให้ Summarize นับ
  });
  await step('Map: แบ่งก้อนละ 5,000 แถว', async () => {
    const big = Array.from({ length: 12001 }, (_, i) => ({ ...stRes[0], searchTermView: { searchTerm: 't' + i } }));
    const out = await run('Map Search Term Rows', stream(big));
    assert.deepEqual(out.map(o => o.json.rows.length), [5000, 5000, 2001]);
    await run('Map Search Term Rows', stream(stRes));
  });
  await step('Summarize Sync → /ingest/complete', async () => {
    const out = await run('Summarize Sync', []);
    assert.equal(out[0].json.rows_upserted, 240 * 4);
    outputs['Complete Sync'] = await send('ingest/complete', out);
  });
  let analysis;
  await step('Analysis Window → GET /report → Analyze Ad Performance', async () => {
    const w = (await run('Analysis Window', []))[0].json;
    const r = await fetch(`${base}/api/agent/ads/report?customer_id=${w.customer_id}&from=${w.from}&to=${w.to}&compare=previous`, { headers: H }).then(x => x.json());
    assert.equal(r.period.days, 30);
    outputs['Get Google Report'] = [{ json: r }];
    analysis = (await run('Analyze Ad Performance', [{ json: r }]))[0].json;
  });
  await step('ผลวิเคราะห์: gate ผ่าน, KPI หลัก = CPA เพราะมูลค่า conversion แทบเป็น 0', async () => {
    assert.equal(analysis.skill, 'ad-performance-report'); assert.equal(analysis.gate.passed, true);
    assert.equal(analysis.primary_kpi, 'CPA'); assert.equal(analysis.revenue_tracked, false);
    assert.ok(analysis.flags.some(f => f.code === 'REVENUE_NOT_TRACKED'));
    assert.ok(!analysis.flags.some(f => f.code === 'ROAS_BELOW_1'), 'ไม่ควรเตือน ROAS < 1 เมื่อไม่ได้ตั้งมูลค่า conversion');
    assert.ok(!analysis.flags.some(f => f.code === 'NO_COMPARISON'));
  });
  await step('ผลวิเคราะห์: ตัวเลขตรงกับข้อมูล', async () => {
    const spend = analysis.core_metrics.find(m => m.key === 'spend');
    assert.equal(spend.current, 30 * (90 + 80 + 120 + 30)); // บาท
    assert.equal(spend.previous, 30 * (90 + 80 + 120 + 30) * 0.9);
    const conv = analysis.core_metrics.find(m => m.key === 'conversions');
    assert.equal(conv.current, 30 * 4.2); assert.equal(conv.verdict, 'better');
    assert.equal(analysis.core_metrics.find(m => m.key === 'roas').usable, false);
  });
  await step('ผลวิเคราะห์: ป้ายรายแคมเปญ', async () => {
    const L = Object.fromEntries(analysis.campaigns.map(c => [c.id, c.label]));
    assert.deepEqual(L, { 111: 'star', 222: 'good', 333: 'high_cost', 444: 'no_conversion' });
    assert.equal(analysis.campaigns.find(c => c.id === '333').serving_status, 'LEARNING');
    assert.equal(analysis.performers.top[0].id, '111');
    assert.deepEqual(analysis.performers.under.map(c => c.id), ['333', '444']);
    assert.match(analysis.campaigns.find(c => c.id === '111').action_hint, /impression share/);
  });
  await step('คีย์เวิร์ดดีที่สุดไม่รวมตัวที่ CPA แย่กว่าค่าเฉลี่ยมาก', async () => {
    assert.deepEqual(analysis.keywords.top.map(k => k.id), ['11101', '22201']);
    assert.deepEqual(analysis.keywords.wasted.map(k => k.id), ['44401']);
  });
  await step('ผลวิเคราะห์: คำค้นที่เสียเงิน และส่วน AI ยังว่าง', async () => {
    assert.ok(analysis.search_terms.wasted_count >= 4);
    assert.deepEqual(analysis.recommendations, []); assert.equal(analysis.executive_summary, null); assert.equal(analysis.next_step, 'ai_suggestion');
  });
  await step('POST /analyses เก็บลง SQLite และอ่านกลับได้', async () => {
    const saved = (await send('analyses', [{ json: analysis }]))[0].json;
    const row = db.prepare('SELECT status, primary_kpi, period_from FROM analyses WHERE id = ?').get(saved.id);
    assert.equal(row.primary_kpi, 'CPA'); assert.equal(row.period_from, day(30));
    const back = await fetch(`${base}/api/agent/ads/analyses/${saved.id}`, { headers: H }).then(x => x.json());
    assert.equal(back.analysis.campaigns.length, 4);
    const list = await fetch(`${base}/ui/analyses`).then(x => x.json());
    assert.equal(list.analyses[0].id, saved.id);
  });
  await step('/analyses ไม่ยอมข้อมูลไม่ครบ', async () => {
    const r = await fetch(base + '/api/agent/ads/analyses', { method: 'POST', headers: H, body: JSON.stringify({ skill: 'x' }) });
    assert.equal(r.status, 400);
  });

  // ---------- ตัววิเคราะห์กรณีอื่น (เรียกตรง) ----------
  const { analyzeAdPerformance } = require(path.join(ROOT, 'workflows', 'code', 'ad-performance-analyze.js'));
  const rep = (t, prev, extra = {}) => ({ account: { customer_id: '1' }, period: { from: day(7), to: day(1), days: 7 }, compare: { from: day(14), to: day(8) }, goal: { target_cpa: 0 }, benchmarks: { ctr_min: 0.03 }, totals: { ...t, previous: prev }, daily: Array.from({ length: 7 }, (_, i) => ({ date: day(i + 1) })), campaigns: [], keywords: [], wasted_search_terms: [], ...extra });
  await step('มี revenue และ ROAS < 1 → critical + KPI = ROAS', async () => {
    const a = analyzeAdPerformance({ platforms: [{ platform: 'google', report: rep({ cost: 1000, conversions_value: 500, conversions: 10, impressions: 1000, clicks: 50 }, { cost: 1000, conversions_value: 800, conversions: 10, impressions: 1000, clicks: 50 }) }] });
    assert.equal(a.primary_kpi, 'ROAS'); assert.equal(a.status, 'critical'); assert.ok(a.flags.some(f => f.code === 'ROAS_BELOW_1'));
  });
  await step('ใช้เงินแต่ไม่มี conversion → blocked (ต้องตั้ง conversion tracking)', async () => {
    const a = analyzeAdPerformance({ platforms: [{ platform: 'google', report: rep({ cost: 1000, conversions_value: 0, conversions: 0, impressions: 1000, clicks: 50 }, null) }] });
    assert.equal(a.status, 'blocked'); assert.equal(a.gate.passed, false); assert.ok(a.flags.some(f => f.code === 'NO_CONVERSION_TRACKING')); assert.ok(a.flags.some(f => f.code === 'NO_COMPARISON'));
  });
  await step('ข้อมูลไม่ครบทุกวัน → INCOMPLETE_DATA', async () => {
    const r = rep({ cost: 100, conversions: 1, impressions: 10, clicks: 1 }, null); r.daily = r.daily.slice(0, 3);
    assert.ok(analyzeAdPerformance({ platforms: [{ platform: 'google', report: r }] }).flags.some(f => f.code === 'INCOMPLETE_DATA'));
  });
  await step('หลาย platform รวมกัน (เตรียมไว้สำหรับอนาคต)', async () => {
    const a = analyzeAdPerformance({ platforms: [{ platform: 'google', report: rep({ cost: 600, conversions: 6, impressions: 100, clicks: 10 }, null) }, { platform: 'meta', report: rep({ cost: 400, conversions: 2, impressions: 100, clicks: 10 }, null) }] });
    assert.equal(a.core_metrics.find(m => m.key === 'spend').current, 1000);
    assert.deepEqual(a.platform_breakdown.map(p => [p.platform, p.share_of_spend]), [['google', 0.6], ['meta', 0.4]]);
  });

  console.log(`\nผ่าน ${pass} ข้อ`);
  if (process.env.STEP1_KEEP_PORT) { console.log('เปิดค้างไว้ที่ ' + base + ' (ฐานข้อมูลชั่วคราว ' + process.env.DATA_DIR + ')'); return; }
  server.close(); db.close();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
})().catch(e => { console.error('✗', e); process.exit(1); });
