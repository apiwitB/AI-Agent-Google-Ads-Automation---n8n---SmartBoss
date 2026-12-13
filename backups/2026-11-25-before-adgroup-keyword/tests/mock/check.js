const fs = require('fs');
const run = (file, nodes, items) => new Function('$', '$input', fs.readFileSync(__dirname + '/' + file, 'utf8'))(
  (n) => ({ first: () => ({ json: nodes[n] }), isExecuted: true }), { all: () => items.map(json => ({ json })) })[0].json;
const gq = (query, q = {}) => run('gads.js', { 'Google Ads Mock': { query: q, body: { query } } }, []);
const r = gq('SELECT segments.date FROM campaign', { scenario: 'auto' }).response.results;
const r2 = gq('SELECT segments.date FROM campaign', { scenario: 'auto' }).response.results;
console.log('rows', r.length, 'same twice', JSON.stringify(r) === JSON.stringify(r2));
const ids = [...new Set(r.map(x => x.campaign.id))];
console.log('order', ids.join(','));
for (const id of ids) {
  const rows = r.filter(x => x.campaign.id === id);
  const sum = (f) => rows.reduce((a, x) => a + Number(x.metrics[f]), 0);
  const cl = rows.map(x => Number(x.metrics.clicks));
  const mean = cl.reduce((a, b) => a + b, 0) / cl.length;
  const sd = Math.sqrt(cl.reduce((a, b) => a + (b - mean) ** 2, 0) / cl.length);
  const lost = rows.map(x => x.metrics.searchBudgetLostImpressionShare);
  console.log(id, rows.length, 'imp', sum('impressions'), 'clk', sum('clicks'), 'cost', sum('costMicros') / 1e6, 'conv', sum('conversions'), 'val', sum('conversionsValue'),
    'lostMean', (lost.reduce((a, b) => a + b, 0) / lost.length).toFixed(6), 'lost[min,max]', Math.min(...lost), Math.max(...lost), 'clicks min/max/sd', Math.min(...cl), Math.max(...cl), sd.toFixed(1));
}
console.log('brand first7', r.slice(0, 7).map(x => x.segments.date + ':' + x.metrics.clicks).join(' '));
console.log('nodata', [...new Set(gq('segments.date', { scenario: 'nodata' }).response.results.map(x => x.campaign.id))], gq('segments.date', { scenario: 'nodata' }).response.results.length);
const cur = (id, sc) => gq('SELECT campaign.campaign_budget FROM campaign WHERE campaign.id = ' + id, { scenario: sc }).response.results[0].campaignBudget.amountMicros;
console.log('cur', cur(900001, 'stale'), cur(900001, 'auto'), cur(900003, 'auto'));
// smartboss syntax + openai
const sb = (ep, method) => new Function('$', '$input', fs.readFileSync(__dirname + '/smartboss.js', 'utf8'))(
  (n) => ({ first: () => ({ json: { query: { ep, scenario: 'auto' }, body: {} } }), isExecuted: n.includes(method) }), { all: () => [] })[0].json;
console.log('sb proposals', sb('/api/agent/ads/proposals', 'GET').response.proposals.length);
const oa = (msgs, tools, scenario = 'auto') => new Function('$', '$input', fs.readFileSync(__dirname + '/openai.js', 'utf8'))(
  () => ({ first: () => ({ json: { body: { messages: msgs, tools } } }) }), { all: () => [{ json: { state_key: 'scenario', state_value: scenario } }] })[0].json.response;
const K = (o) => JSON.stringify(o, null, 2);
const brand = { campaign_id: '900001', campaign_name: 'B', roas: 6.2, budget_lost_is_pct: 38, cpa: 311, cost: 44900, budget_amount: 1500 };
const disp = { campaign_id: '900005', campaign_name: 'D', roas: 0.9, budget_lost_is_pct: 0, cpa: 2600, cost: 23400, budget_amount: 800 };
const an = (k) => oa([{ role: 'system', content: 'คุณคือนักวิเคราะห์ Google Ads' }, { role: 'user', content: 'KPI 30 วันล่าสุดของแคมเปญนี้ (คำนวณแล้ว):\n' + K(k) }], []);
console.log(an(brand).choices[0].message.content); console.log(an(disp).choices[0].message.content);
const op = (k) => oa([{ role: 'system', content: 'คุณคือผู้เชี่ยวชาญปรับ Google Ads' }, { role: 'user', content: 'KPI:\n' + K(k) + '\n\nข้อติจาก Manager รอบก่อน (ต้องแก้ตามนี้): ไม่มี (รอบแรก)' }], []);
console.log(op(brand).choices[0].message.content); console.log(op({ ...brand, campaign_id: '900003', roas: 3.1, budget_lost_is_pct: 4 }).choices[0].message.content);
