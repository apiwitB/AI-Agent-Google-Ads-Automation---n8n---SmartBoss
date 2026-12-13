const req = $('Google Ads Mock').first().json;
const q = req.query || {};
const body = req.body || {};
const state = Object.fromEntries($input.all().map(i => i.json).filter(r => r.state_key).map(r => [r.state_key, r.state_value]));
const scenario = String(q.scenario || state.scenario || 'auto').trim().toLowerCase();
const KNOWN = ['auto', 'human', 'reject', 'stale', 'revise', 'nodata'];
const op = q.op || 'search';
const tag = { _mock: true, _mock_note: 'ข้อมูลจำลอง (MOCK) แทน Google Ads API ไม่ใช่ข้อมูลจริง', _mock_scenario: scenario, _mock_warning: KNOWN.includes(scenario) ? undefined : 'ไม่รู้จัก mock_scenario "' + scenario + '" ใช้ค่าแบบ auto แทน' };
const CID = 'customers/0000000000';
const mk = (id, name, type, budget, days, imp, clk, cost, conv, value, lost, share, dow) => ({ id, name, type, budget: CID + '/campaignBudgets/' + id, budgetMicros: budget * 1000000, days, impressions: imp, clicks: clk, costMicros: cost * 1000000, conversions: conv, value, lost, share, dow });
const WEEKDAY = [0.8, 1.15, 1.15, 1.15, 1.15, 1.15, 0.8];
const WEEKEND_PEAK = [1.4, 1, 1, 1, 1, 1.4, 1.4];
const FLAT = [1, 1, 1, 1, 1, 1, 1];
const CAMPAIGNS = [
  mk('900001', '[MOCK] ค้นหา — แบรนด์', 'SEARCH', 1500, 30, 120000, 4820, 44900, 144, 278400, 0.38, 0.6, WEEKDAY),
  mk('900003', '[MOCK] ค้นหา — พูลวิลล่า พัทยา', 'SEARCH', 2000, 30, 210000, 6300, 58000, 96, 179800, 0.04, 0.72, WEEKEND_PEAK),
  mk('900004', '[MOCK] Performance Max — ทั้งเว็บ', 'PERFORMANCE_MAX', 3000, 30, 540000, 9800, 88500, 61, 123900, 0, 0, FLAT),
  mk('900005', '[MOCK] Display — รีมาร์เก็ตติ้ง', 'DISPLAY', 800, 30, 380000, 2100, 23400, 18, 21060, 0, 0, FLAT),
  mk('900002', '[MOCK] โปรโมชันปลายปี', 'SEARCH', 1000, 6, 9000, 300, 6000, 4, 8000, 0.05, 0.7, FLAT)
];
const hash = (s) => { let h = 1779033703 ^ s.length; for (let i = 0; i < s.length; i++) { h = Math.imul(h ^ s.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); } h = Math.imul(h ^ (h >>> 16), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return (h ^ (h >>> 16)) >>> 0; };
const rngOf = (seed) => { let a = hash(seed); return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const largestRemainder = (total, weights) => {
  const sum = weights.reduce((a, b) => a + b, 0);
  const raw = weights.map(w => total * w / sum);
  const out = raw.map(Math.floor);
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map(x => x[1]);
  for (let k = 0; left > 0; k++, left--) out[order[k % order.length]]++;
  return out;
};
const dailyRows = (c) => {
  const dates = [];
  for (let i = 0; i < c.days; i++) dates.push(new Date(Date.now() - (c.days - i) * 86400000).toISOString().slice(0, 10));
  const dip = c.days >= 10 ? hash('dip' + c.id) % c.days : -1;
  const base = dates.map((d, i) => {
    const dowF = c.dow[new Date(d + 'T00:00:00Z').getUTCDay()];
    const noise = 1 + (rngOf(c.id + d + 'base')() * 0.3 - 0.15);
    return dowF * noise * (i === dip ? 0.55 : 1);
  });
  const fieldW = (f) => base.map((w, i) => w * (1 + (rngOf(c.id + dates[i] + f)() * 0.1 - 0.05)));
  const imp = largestRemainder(c.impressions, fieldW('imp'));
  const clk = largestRemainder(c.clicks, fieldW('clk'));
  const cost = largestRemainder(c.costMicros, fieldW('cost'));
  const conv = largestRemainder(c.conversions, fieldW('conv'));
  const val = largestRemainder(c.value, fieldW('val'));
  // lost IS: units of 1e-4, exact mean
  const lost = new Array(c.days).fill(0);
  if (c.lost > 0) {
    const target = Math.round(c.lost * 10000) * c.days;
    const dev = dates.map(d => Math.round((rngOf(c.id + d + 'lost')() * 2 - 1) * 800));
    const md = Math.round(dev.reduce((a, b) => a + b, 0) / c.days);
    for (let i = 0; i < c.days; i++) lost[i] = Math.min(10000, Math.max(0, Math.round(c.lost * 10000) + dev[i] - md));
    let res = target - lost.reduce((a, b) => a + b, 0);
    for (let g = 0; res !== 0 && g < 1000000; g++) { const i = g % c.days; if (res > 0 && lost[i] < 10000) { lost[i]++; res--; } else if (res < 0 && lost[i] > 0) { lost[i]--; res++; } }
  }
  return dates.map((date, i) => ({
    campaign: { resourceName: CID + '/campaigns/' + c.id, id: c.id, name: c.name, status: 'ENABLED', advertisingChannelType: c.type, campaignBudget: c.budget },
    campaignBudget: { resourceName: c.budget, amountMicros: String(c.budgetMicros) },
    segments: { date },
    metrics: { impressions: String(imp[i]), clicks: String(clk[i]), costMicros: String(cost[i]), conversions: conv[i], conversionsValue: val[i], searchImpressionShare: c.share, searchBudgetLostImpressionShare: lost[i] / 10000 }
  }));
};
const updates = [{ state_key: 'scenario', state_value: scenario }];
let out;
if (op === 'mutate') {
  const upd = ((body.operations || [])[0] || {}).update || {};
  out = { results: [{ resourceName: upd.resourceName }] };
  updates.push({ state_key: 'last_mutate_micros:' + upd.resourceName, state_value: String(upd.amountMicros || '') });
} else {
  const query = String(body.query || '');
  const idm = query.match(/campaign\.id\s*=\s*(\d+)/);
  const camp = (idm && CAMPAIGNS.find(c => c.id === idm[1])) || CAMPAIGNS[0];
  if (query.includes('segments.date')) {
    const list = scenario === 'nodata' ? [CAMPAIGNS[4]] : CAMPAIGNS;
    out = { results: list.flatMap(dailyRows), requestId: 'MOCK-REQ-' + Date.now() };
  } else if (query.includes('campaign.campaign_budget')) {
    const amount = (scenario === 'stale' && camp.id === '900001') ? 1650000000 : camp.budgetMicros;
    out = { results: [{ campaign: { id: camp.id, campaignBudget: camp.budget }, campaignBudget: { resourceName: camp.budget, amountMicros: String(amount) } }] };
  } else {
    out = { results: [{ campaign: { id: camp.id }, campaignBudget: { resourceName: camp.budget, amountMicros: state['last_mutate_micros:' + camp.budget] || String(camp.budgetMicros) } }] };
  }
}
return [{ json: { status_code: 200, response: Object.assign({}, out, tag), state_updates: updates } }];
