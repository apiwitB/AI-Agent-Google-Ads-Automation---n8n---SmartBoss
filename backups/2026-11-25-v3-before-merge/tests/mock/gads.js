const req = $('Google Ads Mock').first().json;
const q = req.query || {};
const body = req.body || {};
const state = Object.fromEntries($input.all().map(i => i.json).filter(r => r.state_key).map(r => [r.state_key, r.state_value]));
const scenario = String(q.scenario || state.scenario || 'auto').trim().toLowerCase();
const KNOWN = ['auto', 'human', 'reject', 'stale', 'revise', 'nodata', 'kw_auto', 'kw_human', 'kw_stale', 'kw_undo'];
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
// ---- v3: ad group / keyword / search term fixtures (30-day totals) ----
const isKw = scenario.indexOf('kw_') === 0;
const AGN = { '7001': '[MOCK] แบรนด์ — ชื่อโรงแรม', '7002': '[MOCK] แบรนด์ — โปรโมชัน', '7031': '[MOCK] พูลวิลล่า พัทยา', '7032': '[MOCK] วิลล่า จัดปาร์ตี้', '7021': '[MOCK] โปรปลายปี' };
// camp, ag, crit, text, match, status, clicks, cost THB, conv
const KW = [
  ['900001', '7001', '80011', 'ซีบรีซ พัทยา', 'EXACT', 'ENABLED', 2600, 18000, 110],
  ['900001', '7001', '80012', 'seabreeze pattaya', 'PHRASE', 'ENABLED', 1400, 12500, 30],
  ['900001', '7001', '80013', 'ซีบรีซ รีวิว', 'BROAD', 'ENABLED', 60, 2400, 0],
  ['900001', '7002', '80021', 'โปรโมชั่น โรงแรม พัทยา', 'PHRASE', 'ENABLED', 420, 6800, 4],
  ['900001', '7002', '80022', 'ห้องพัก ราคาถูก ที่สุด', 'BROAD', 'ENABLED', 340, 5200, 0],
  ['900003', '7031', '80311', 'พูลวิลล่า พัทยา', 'PHRASE', 'ENABLED', 3900, 33000, 80],
  ['900003', '7031', '80312', 'พูลวิลล่า พัทยา ราคาถูก', 'BROAD', 'ENABLED', 1500, 14000, 16],
  ['900003', '7032', '80321', 'วิลล่า จัดปาร์ตี้ พัทยา', 'PHRASE', 'ENABLED', 900, 11000, 0],
  ['900003', '7032', '80322', 'บ้านพัก ปาร์ตี้', 'PHRASE', 'PAUSED', 0, 0, 0],
  ['900002', '7021', '80201', 'โปรปลายปี โรงแรม พัทยา', 'PHRASE', 'ENABLED', 300, 6000, 4]
].map(r => ({ camp: r[0], ag: r[1], crit: r[2], text: r[3], match: r[4], status: r[5], clicks: r[6], cost: r[7], conv: r[8] }));
// camp, ag, term, clicks, cost THB, conv
const ST = [
  ['900003', '7031', 'พูลวิลล่า พัทยา', 2100, 17500, 52],
  ['900003', '7031', 'พูลวิลล่า พัทยา ราคาถูก', 600, 5200, 9],
  ['900003', '7031', 'พูลวิลล่า พัทยา ฟรี', 85, 760, 0],
  ['900003', '7031', 'งานพาร์ทไทม์ พูลวิลล่า', 40, 420, 0],
  ['900003', '7031', 'พูลวิลล่า พัทยา รีวิว pantip', 25, 310, 1],
  ['900003', '7031', 'ซีบรีซ พูลวิลล่า', 30, 350, 0],
  ['900003', '7031', 'วิลล่า เชียงใหม่', 12, 140, 0],
  ['900001', '7001', 'ซีบรีซ พัทยา', 2300, 15800, 98],
  ['900001', '7001', 'ซีบรีซ สมัครงาน', 22, 330, 0]
].map(r => ({ camp: r[0], ag: r[1], term: r[2], clicks: r[3], cost: r[4], conv: r[5] }));
const NEG_TERMS = ['พูลวิลล่า พัทยา ฟรี', 'งานพาร์ทไทม์ พูลวิลล่า'];
const campOf = (id) => CAMPAIGNS.find(c => c.id === id);
const critStatus = (k) => ((scenario === 'kw_stale' || scenario === 'kw_undo') && k.crit === '80022') ? 'PAUSED' : k.status;
const critRn = (k) => CID + '/adGroupCriteria/' + k.ag + '~' + k.crit;
const metricsOf = (clicks, cost, conv) => ({ impressions: String(clicks * 25), clicks: String(clicks), costMicros: String(cost * 1000000), conversions: conv, conversionsValue: conv * 1900 });
const kwRow = (k) => {
  const c = campOf(k.camp);
  return { campaign: { resourceName: CID + '/campaigns/' + c.id, id: c.id, name: c.name, status: 'ENABLED', advertisingChannelType: c.type, biddingStrategyType: 'MAXIMIZE_CONVERSIONS' },
    adGroup: { resourceName: CID + '/adGroups/' + k.ag, id: k.ag, name: AGN[k.ag], status: 'ENABLED' },
    adGroupCriterion: { resourceName: critRn(k), criterionId: k.crit, status: k.status, keyword: { text: k.text, matchType: k.match } },
    metrics: metricsOf(k.clicks, k.cost, k.conv) };
};
const quoted = (str) => { const out = []; const re = /'((?:[^'\\]|\\.)*)'/g; let mm; while ((mm = re.exec(str)) !== null) out.push(mm[1].replace(/\\(.)/g, '$1')); return out; };
const negRows = (cid, texts) => {
  const c = campOf(cid);
  const rows = [];
  const base = cid === '900003' ? [{ id: '990001', text: 'สมัครงาน', match: 'EXACT' }] : [];
  if (scenario === 'kw_stale' && cid === '900003') NEG_TERMS.forEach((t, i) => base.push({ id: '99000' + (i + 2), text: t, match: 'EXACT' }));
  base.forEach(b => { if (!texts || texts.indexOf(b.text) >= 0) rows.push(b); });
  if (texts) texts.forEach((t, i) => {
    const st = state['neg:' + cid + ':' + t];
    if (st && !rows.some(r => r.text === t)) rows.push({ id: '9901' + (i + 1), text: t, match: st });
  });
  return rows.map(r => ({ campaign: { id: cid, name: c ? c.name : '' }, campaignCriterion: { resourceName: CID + '/campaignCriteria/' + cid + '~' + r.id, criterionId: r.id, negative: true, keyword: { text: r.text, matchType: r.match } } }));
};
let out;
const coll = String(q.collection || '');
if (op === 'mutate' && coll === 'adGroupCriteria') {
  const ops = body.operations || [];
  out = { results: ops.map(o => ({ resourceName: (o.update || {}).resourceName })) };
  ops.forEach(o => { const u = o.update || {}; updates.push({ state_key: 'crit_status:' + String(u.resourceName || '').split('/').pop(), state_value: String(u.status || '') }); });
} else if (op === 'mutate' && coll === 'campaignCriteria') {
  const ops = body.operations || [];
  const cidOf = (cr) => String(cr.campaign || '').split('/').pop();
  out = { results: ops.map((o, i) => ({ resourceName: CID + '/campaignCriteria/' + cidOf(o.create || {}) + '~99' + (i + 1) })) };
  ops.forEach(o => { const cr = o.create || {}; updates.push({ state_key: 'neg:' + cidOf(cr) + ':' + ((cr.keyword || {}).text || ''), state_value: String((cr.keyword || {}).matchType || '') }); });
} else if (op === 'mutate') {
  const upd = ((body.operations || [])[0] || {}).update || {};
  out = { results: [{ resourceName: upd.resourceName }] };
  updates.push({ state_key: 'last_mutate_micros:' + upd.resourceName, state_value: String(upd.amountMicros || '') });
} else {
  const query = String(body.query || '');
  const idm = query.match(/campaign\.id\s*=\s*(\d+)/);
  const camp = (idm && CAMPAIGNS.find(c => c.id === idm[1])) || CAMPAIGNS[0];
  if (/from\s+keyword_view/i.test(query)) {
    out = { results: isKw ? KW.map(kwRow) : [], requestId: 'MOCK-REQ-' + Date.now() };
  } else if (/from\s+search_term_view/i.test(query)) {
    const rows = isKw ? ST.slice().sort((a, b) => b.cost - a.cost).map(t => { const c = campOf(t.camp); return { campaign: { id: c.id, name: c.name }, adGroup: { id: t.ag }, searchTermView: { searchTerm: t.term, status: 'NONE' }, metrics: metricsOf(t.clicks, t.cost, t.conv) }; }) : [];
    out = { results: rows, requestId: 'MOCK-REQ-' + Date.now() };
  } else if (/from\s+ad_group_criterion/i.test(query)) {
    const agm = query.match(/ad_group\.id\s*=\s*(\d+)/);
    const crm = query.match(/ad_group_criterion\.criterion_id\s*=\s*(\d+)/);
    const mkRow = (k, status) => ({ adGroup: { id: k.ag }, adGroupCriterion: { resourceName: critRn(k), criterionId: k.crit, status, keyword: { text: k.text, matchType: k.match } } });
    if (crm) {
      const k = KW.find(x => x.crit === crm[1] && (!agm || x.ag === agm[1]));
      out = { results: k ? [mkRow(k, state['crit_status:' + critRn(k).split('/').pop()] || critStatus(k))] : [] };
    } else {
      out = { results: KW.filter(x => agm && x.ag === agm[1]).map(k => mkRow(k, critStatus(k))) };
    }
  } else if (/from\s+campaign_criterion/i.test(query)) {
    const cm = query.match(/campaign\.id\s*=\s*(\d+)/);
    const inm = query.match(/keyword\.text\s+IN\s*\(([\s\S]*)\)/i);
    out = { results: negRows(cm ? cm[1] : '', inm ? quoted(inm[1]) : null) };
  } else if (query.includes('segments.date')) {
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
