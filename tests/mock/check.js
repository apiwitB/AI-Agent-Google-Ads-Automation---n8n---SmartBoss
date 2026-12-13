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

// ---- v3 keyword checks ----
const assertEq = (label, a, b) => { const ok = JSON.stringify(a) === JSON.stringify(b); console.log(ok ? 'OK  ' : 'FAIL', label, ok ? '' : JSON.stringify(a) + ' != ' + JSON.stringify(b)); if (!ok) process.exitCode = 1; };
const KWQ = "SELECT campaign.id FROM keyword_view WHERE segments.date DURING LAST_30_DAYS AND campaign.status = 'ENABLED'";
const STQ = "SELECT campaign.id FROM search_term_view WHERE segments.date DURING LAST_30_DAYS";
const kwr = gq(KWQ, { scenario: 'kw_auto' }).response.results;
const sumBy = (rows, id, f) => rows.filter(x => x.campaign.id === id).reduce((a, x) => a + Number(x.metrics[f]), 0);
assertEq('kw rows', kwr.length, 10);
assertEq('900001 sums', [sumBy(kwr, '900001', 'clicks'), sumBy(kwr, '900001', 'costMicros') / 1e6, sumBy(kwr, '900001', 'conversions')], [4820, 44900, 144]);
assertEq('900003 sums', [sumBy(kwr, '900003', 'clicks'), sumBy(kwr, '900003', 'costMicros') / 1e6, sumBy(kwr, '900003', 'conversions')], [6300, 58000, 96]);
assertEq('900002 sums', [sumBy(kwr, '900002', 'clicks'), sumBy(kwr, '900002', 'costMicros') / 1e6, sumBy(kwr, '900002', 'conversions')], [300, 6000, 4]);
assertEq('v2 scenario keyword_view empty', gq(KWQ, { scenario: 'auto' }).response.results, []);
assertEq('v2 scenario search_term empty', gq(STQ, { scenario: 'human' }).response.results, []);
assertEq('v2 scenario tags', gq(KWQ, { scenario: 'auto' }).response._mock, true);
assertEq('search terms count', gq(STQ, { scenario: 'kw_human' }).response.results.length, 9);
assertEq('no _mock_warning for kw_auto', gq(KWQ, { scenario: 'kw_auto' }).response._mock_warning, undefined);
const adg = (ag, sc) => gq('SELECT ad_group.id FROM ad_group_criterion WHERE ad_group.id = ' + ag, { scenario: sc }).response.results;
assertEq('80022 ENABLED kw_auto', adg('7002', 'kw_auto').find(r => r.adGroupCriterion.criterionId === '80022').adGroupCriterion.status, 'ENABLED');
assertEq('80022 PAUSED kw_stale', adg('7002', 'kw_stale').find(r => r.adGroupCriterion.criterionId === '80022').adGroupCriterion.status, 'PAUSED');
assertEq('80022 PAUSED kw_undo', adg('7002', 'kw_undo').find(r => r.adGroupCriterion.criterionId === '80022').adGroupCriterion.status, 'PAUSED');
assertEq('AG 7032 rows', adg('7032', 'kw_auto').map(r => r.adGroupCriterion.criterionId + ':' + r.adGroupCriterion.status), ['80321:ENABLED', '80322:PAUSED']);
const rn = 'customers/0000000000/adGroupCriteria/7002~80022';
const mut = (coll, ops, sc = 'kw_auto') => run('gads.js', { 'Google Ads Mock': { query: { scenario: sc, op: 'mutate', collection: coll }, body: { operations: ops } } }, []).state_updates;
assertEq('adGroupCriteria mutate state', mut('adGroupCriteria', [{ update: { resourceName: rn, status: 'PAUSED' }, updateMask: 'status' }]).slice(1), [{ state_key: 'crit_status:7002~80022', state_value: 'PAUSED' }]);
const rb = (state) => run('gads.js', { 'Google Ads Mock': { query: { scenario: 'kw_auto' }, body: { query: 'SELECT x FROM ad_group_criterion WHERE ad_group.id = 7002 AND ad_group_criterion.criterion_id = 80022' } } }, state).response.results[0].adGroupCriterion.status;
assertEq('read-back from state', rb([{ state_key: 'crit_status:7002~80022', state_value: 'PAUSED' }]), 'PAUSED');
assertEq('read-back fixture', rb([]), 'ENABLED');
assertEq('blank customer id same key', mut('adGroupCriteria', [{ update: { resourceName: 'customers//adGroupCriteria/7002~80022', status: 'PAUSED' }, updateMask: 'status' }]).slice(1)[0].state_key, 'crit_status:7002~80022');
const NEGQ = "SELECT campaign.id FROM campaign_criterion WHERE campaign.id = 900003 AND campaign_criterion.negative = TRUE AND campaign_criterion.type = 'KEYWORD'";
const negq = (sc, state, inl) => run('gads.js', { 'Google Ads Mock': { query: { scenario: sc }, body: { query: NEGQ + (inl || '') } } }, state || []).response.results.map(r => r.campaignCriterion.keyword.text + '/' + r.campaignCriterion.keyword.matchType);
assertEq('negatives kw_auto', negq('kw_auto'), ['สมัครงาน/EXACT']);
assertEq('negatives kw_stale', negq('kw_stale'), ['สมัครงาน/EXACT', 'พูลวิลล่า พัทยา ฟรี/EXACT', 'งานพาร์ทไทม์ พูลวิลล่า/EXACT']);
const IN = " AND campaign_criterion.keyword.text IN ('พูลวิลล่า พัทยา ฟรี','a\\'b')";
assertEq('neg read-back empty', negq('kw_auto', [], IN), []);
assertEq('neg read-back after mutate', negq('kw_auto', [{ state_key: 'neg:900003:พูลวิลล่า พัทยา ฟรี', state_value: 'EXACT' }], IN), ['พูลวิลล่า พัทยา ฟรี/EXACT']);
const nm = mut('campaignCriteria', [{ create: { campaign: 'customers/0000000000/campaigns/900003', negative: true, keyword: { text: 'พูลวิลล่า พัทยา ฟรี', matchType: 'EXACT' } } }]);
assertEq('campaignCriteria mutate state', nm.slice(1), [{ state_key: 'neg:900003:พูลวิลล่า พัทยา ฟรี', state_value: 'EXACT' }]);
assertEq('budget mutate still v2 path', mut('campaignBudgets', [{ update: { resourceName: 'customers/0000000000/campaignBudgets/900001', amountMicros: '1800000000' } }]).slice(1)[0].state_key, 'last_mutate_micros:customers/0000000000/campaignBudgets/900001');
const sbc = (id, sc) => new Function('$', '$input', fs.readFileSync(__dirname + '/smartboss.js', 'utf8'))(
  (n) => ({ first: () => ({ json: { query: { ep: '/api/agent/ads/proposals/' + id + '/claim', scenario: sc }, body: {} } }), isExecuted: n.includes('POST') }), { all: () => [] })[0].json.response.proposal;
const u = sbc('MOCK-P-KWUNDO-1', 'kw_undo');
assertEq('claim KWUNDO', [u.type, u.target_id, u.ad_group_id, u.campaign_id, u.before.status], ['enable_keyword', '80022', '7002', '900001', 'PAUSED']);
const kp = sbc('MOCK-P-KW-1', 'kw_auto');
assertEq('claim KW-', [kp.type, kp.target_name, kp.before.status], ['pause_keyword', 'ห้องพัก ราคาถูก ที่สุด', 'ENABLED']);
const np = sbc('MOCK-P-NEG-1', 'kw_auto');
assertEq('claim NEG-', [np.type, np.campaign_id, np.approved.keywords, np.proposed.keywords.length], ['add_negative_keywords', '900003', ['พูลวิลล่า พัทยา ฟรี'], 2]);
assertEq('claim EDIT still budget', sbc('MOCK-P-EDIT-0002', 'kw_auto').type, 'set_campaign_budget');
// openai keyword roles
const FT = [{ function: { name: 'format_final_json_response' } }];
const out = (r) => JSON.parse(r.choices[0].message.tool_calls[0].function.arguments).output;
const cand = { campaign_id: '900003', campaign_name: '[MOCK] ค้นหา — พูลวิลล่า พัทยา', pause_candidates: [], negative_candidates: [{ search_term: 'พูลวิลล่า พัทยา ฟรี', clicks: 85, cost: 760, conversions: 0 }, { search_term: 'งานพาร์ทไทม์ พูลวิลล่า', clicks: 40, cost: 420, conversions: 0 }] };
const cand1 = { campaign_id: '900001', campaign_name: '[MOCK] ค้นหา — แบรนด์', pause_candidates: [{ criterion_id: '80022', text: 'ห้องพัก ราคาถูก ที่สุด', clicks: 340, cost: 5200, conversions: 0 }], negative_candidates: [] };
const ka = (c) => out(oa([{ role: 'system', content: 'คุณคือผู้เชี่ยวชาญคีย์เวิร์ด Google Ads ของ SmartBoss' }, { role: 'user', content: 'ข้อมูลคีย์เวิร์ดและคำค้นหา 30 วัน (คัดกรองตามกฎแล้ว):\n' + K(c) }], FT, 'kw_auto'));
assertEq('keyword agent 900001', ka(cand1).proposals.map(p => p.action + ':' + p.criterion_id), ['pause_keyword:80022']);
assertEq('keyword agent 900003', ka(cand).proposals.map(p => p.action + ':' + p.search_terms.join('|')), ['add_negative_keywords:พูลวิลล่า พัทยา ฟรี|งานพาร์ทไทม์ พูลวิลล่า']);
const item = { change_type: 'pause_keyword', campaign_id: '900001', campaign_name: '[MOCK] ค้นหา — แบรนด์', keyword_text: 'ห้องพัก ราคาถูก ที่สุด', metrics: { clicks: 340, cost: 5200, conversions: 0, impressions: 8500 }, negatives: [] };
const km = (msgs, sc) => oa([{ role: 'system', content: 'คุณคือหัวหน้าทีม Google Ads (AI Keyword Manager)' }, { role: 'user', content: K(item) }].concat(msgs), [{ function: { name: 'get_past_proposals' } }, { function: { name: 'format_final_json_response' } }], sc);
assertEq('keyword manager tool first', km([], 'kw_auto').choices[0].message.tool_calls[0].function.name, 'get_past_proposals');
const kmv = (sc) => out(km([{ role: 'tool', content: '[]' }], sc));
assertEq('keyword manager auto/human', [kmv('kw_auto').confidence, kmv('kw_human').confidence, kmv('kw_auto').verdict], [92, 67, 'approve']);
assertEq('keyword manager quotes metrics', kmv('kw_auto').why.includes('340') && kmv('kw_auto').why.includes('5,200'), true);
const optBrand = out(oa([{ role: 'system', content: 'คุณคือผู้เชี่ยวชาญปรับ Google Ads' }, { role: 'user', content: 'KPI:\n' + K(brand) + '\n\nข้อติจาก Manager รอบก่อน (ต้องแก้ตามนี้): ไม่มี (รอบแรก)' }], FT, 'kw_auto'));
assertEq('optimization none for brand under kw_auto', optBrand.action, 'none');


// ---- v3 merged lane (โหมดรวม) ----
const MK = '(โหมดรวม)';
const kwBlock = (pc, nc) => ({ pause_candidates: pc, negative_candidates: nc, protected: [], blocked_last_enabled: [] });
const PC = [{ criterion_id: '80022', ad_group_id: '7002', text: 'ห้องพัก ราคาถูก ที่สุด', clicks: 340, cost: 5200, conversions: 0 }];
const NC = [{ search_term: 'พูลวิลล่า พัทยา ฟรี', clicks: 85, cost: 760, conversions: 0 }, { search_term: 'งานพาร์ทไทม์ พูลวิลล่า', clicks: 40, cost: 420, conversions: 0 }];
const kpiOf = (id) => id === '900001' ? { ...brand, budget_eligible: true } : id === '900003' ? { campaign_id: '900003', campaign_name: '[MOCK] ค้นหา — พูลวิลล่า พัทยา', roas: 3.1, budget_lost_is_pct: 4, cpa: 600, cost: 58000, budget_amount: 2000, budget_eligible: true } : { ...disp, budget_eligible: true };
// ผู้สมัครคีย์เวิร์ดมีเฉพาะซีนาริโอ kw_* (ตรงกับ gads mock)
const kwFor = (id, sc) => !sc.startsWith('kw_') ? kwBlock([], []) : id === '900001' ? kwBlock(PC, []) : id === '900003' ? kwBlock([], NC) : kwBlock([], []);
const mAn = (id, sc) => oa([{ role: 'system', content: 'คุณคือนักวิเคราะห์ Google Ads\n- ' + MK + ' ดูคีย์เวิร์ด/คำค้นหาที่ระบบคัดกรองตามกฎแล้วด้วย' }, { role: 'user', content: 'KPI 30 วันล่าสุดของแคมเปญนี้ (คำนวณแล้ว):\n' + K(kpiOf(id)) + '\n\nคีย์เวิร์ดและคำค้นหาที่คัดกรองแล้ว (30 วัน):\n' + K(kwFor(id, sc)) }], FT, sc);
const mOp = (id, sc, notes) => oa([{ role: 'system', content: 'คุณคือผู้เชี่ยวชาญปรับ Google Ads ' + MK }, { role: 'user', content: 'KPI:\n' + K(kpiOf(id)) + '\n\n' + K(kwFor(id, sc)) + '\n\nสรุปจากนักวิเคราะห์:\n{"summary":"x","findings":[],"keyword_findings":[]}\n\nงบปัจจุบัน ฿1,500\nข้อมูลพอสำหรับปรับงบ: true\nข้อติจาก Manager รอบก่อน (ต้องแก้ตามนี้): ' + (notes || 'ไม่มี (รอบแรก)') }], FT, sc);
const sig = (ps) => ps.map(p => p.action + ':' + p.criterion_id + ':' + p.proposed_amount + ':' + p.search_terms.join('|'));
const OP = (id, sc, notes) => out(mOp(id, sc, notes)).proposals;
assertEq('merged analysis 900001 keyword_findings', out(mAn('900001', 'kw_auto')).keyword_findings.map(f => f.metric + '|' + f.value), ['pause_candidate|ห้องพัก ราคาถูก ที่สุด · ฿5,200 · 0 conv']);
assertEq('merged analysis 900003 keyword_findings', out(mAn('900003', 'kw_auto')).keyword_findings.map(f => f.metric), ['negative_candidate', 'negative_candidate']);
assertEq('merged analysis keys', Object.keys(out(mAn('900001', 'auto'))), ['summary', 'budget_limited', 'findings', 'keyword_findings']);
assertEq('merged analysis none -> []', out(mAn('900005', 'auto')).keyword_findings, []);
assertEq('v2 analysis has no keyword_findings', out(oa([{ role: 'system', content: 'คุณคือนักวิเคราะห์ Google Ads' }, { role: 'user', content: 'KPI 30 วันล่าสุดของแคมเปญนี้ (คำนวณแล้ว):\n' + K(brand) }], FT)).keyword_findings, undefined);
assertEq('merged opt brand/auto', sig(OP('900001', 'auto')), ['set_campaign_budget::1800:']);
assertEq('merged opt brand/human', sig(OP('900001', 'human')), ['set_campaign_budget::2400:']);
assertEq('merged opt brand/kw_auto', sig(OP('900001', 'kw_auto')), ['pause_keyword:80022:0:']);
assertEq('merged opt 900003/kw_auto', sig(OP('900003', 'kw_auto')), ['add_negative_keywords::0:พูลวิลล่า พัทยา ฟรี|งานพาร์ทไทม์ พูลวิลล่า']);
assertEq('merged opt negatives evidence', OP('900003', 'kw_auto')[0].evidence.length, 2);
assertEq('merged opt others []', [OP('900002', 'auto'), OP('900003', 'auto'), OP('900005', 'auto'), OP('900005', 'kw_auto')], [[], [], [], []]);
assertEq('merged opt revise round only budget', sig(OP('900001', 'revise', '[MOCK] ระบุช่วงเวลา')), ['set_campaign_budget::1800:']);
assertEq('merged opt revise reason', OP('900001', 'revise', 'x')[0].reason.includes('แก้ตาม Manager แล้ว'), true);
assertEq('merged opt first round reason plain', OP('900001', 'auto')[0].reason.includes('แก้ตาม Manager แล้ว'), false);
assertEq('merged opt revise round non-brand', OP('900003', 'kw_auto', 'x'), []);
assertEq('merged opt revise round drops keywords', OP('900001', 'kw_auto', 'x'), []);
// Manager: ข้อมูลเข้าเป็นแถวจาก Split And Validate Proposals
const budItem = { change_type: 'set_campaign_budget', campaign_id: '900001', campaign_name: '[MOCK] ค้นหา — แบรนด์', before_amount: 1500, proposed_amount: 1800, change_pct: 20, reason: '[MOCK] ROAS 6.2', kpi: brand, metrics: {}, negatives: [], negatives_count: 0 };
const pauseItem = { ...item, kpi: brand, negatives_count: 0, valid: true };
const negItem = { change_type: 'add_negative_keywords', campaign_id: '900003', campaign_name: '[MOCK] ค้นหา — พูลวิลล่า พัทยา', keyword_text: '', metrics: { clicks: 125, cost: 1180, conversions: 0 }, negatives: NC, negatives_count: 2, kpi: kpiOf('900003') };
const MT = [{ function: { name: 'get_past_proposals' } }, { function: { name: 'format_final_json_response' } }];
const mMg = (it, sc, extra) => oa([{ role: 'system', content: 'คุณคือหัวหน้าทีม Google Ads (AI Manager) ' + MK }, { role: 'user', content: 'ข้อเสนอที่ต้องตรวจ (ตัวเลขจริงจากระบบอยู่ใน kpi / metrics / negatives):\n' + K(it) }].concat(extra || []), MT, sc);
const MG = (it, sc) => out(mMg(it, sc, [{ role: 'tool', content: '[]' }]));
for (const [n, it] of [['budget', budItem], ['pause', pauseItem], ['negatives', negItem]]) {
  assertEq('merged manager ' + n + ' tool first', mMg(it, 'auto').choices[0].message.tool_calls[0].function.name, 'get_past_proposals');
  assertEq('merged manager ' + n + ' auto/human', [MG(it, 'auto').confidence, MG(it, 'human').confidence, MG(it, 'auto').verdict], [92, 67, 'approve']);
  assertEq('merged manager ' + n + ' kw_auto/kw_human', [MG(it, 'kw_auto').confidence, MG(it, 'kw_human').confidence], [92, 67]);
  assertEq('merged manager ' + n + ' tagged manager', mMg(it, 'auto')._mock_agent, 'manager');
}
assertEq('merged manager budget revise', [MG(budItem, 'revise').verdict, MG(budItem, 'revise').revision_notes.length > 0], ['revise', true]);
const rev2 = { ...budItem, reason: 'x (แก้ตาม Manager แล้ว: y)' };
assertEq('merged manager budget revise round 2', [MG(rev2, 'revise').verdict, MG(rev2, 'revise').confidence], ['approve', 92]);
assertEq('merged manager pause never revise', MG(pauseItem, 'revise').verdict, 'approve');
assertEq('merged manager negatives never revise', MG(negItem, 'revise').verdict, 'approve');
assertEq('merged manager pause why quotes metrics', MG(pauseItem, 'kw_auto').why.includes('340') && MG(pauseItem, 'kw_auto').why.includes('5,200'), true);
assertEq('merged manager negatives why', MG(negItem, 'kw_auto').why.includes('2 คำ'), true);
assertEq('merged manager budget why', MG(budItem, 'auto').why.includes('20%'), true);
// Chat Summary
const mSm = (data, sc) => oa([{ role: 'user', content: 'ตอบเป็นภาษาไทย 3 บรรทัด ' + MK + '\nบรรทัด 2: ...\nข้อมูล:\n' + K(data) }], [], sc).choices[0].message.content;
const sdata = (it, extra) => ({ change_type: it.change_type, target_label: '', before_value: '', after_value: '', metrics: it.metrics, negatives: it.negatives, confidence: 92, reason: 'r', evidence: [], why_not_confident: '', kpi: it.kpi, ...extra });
assertEq('merged summary pause', mSm(sdata(pauseItem, { target_label: 'ห้องพัก ราคาถูก ที่สุด', before_value: 'เปิดอยู่', after_value: 'หยุด' }), 'kw_auto'), '[MOCK] ห้องพัก ราคาถูก ที่สุด คลิก 340 ครั้ง ใช้ไป ฿5,200 ได้ 0 conversion (30 วัน)\n[MOCK] เปิดอยู่ → หยุด\n[MOCK] Manager มั่นใจ 92%');
assertEq('merged summary negatives', mSm(sdata(negItem, { target_label: '2 คำ', before_value: '-', after_value: 'เพิ่ม 2 คำ', confidence: 67 }), 'kw_human'), '[MOCK] 2 คำ คลิก 125 ครั้ง ใช้ไป ฿1,180 ได้ 0 conversion (30 วัน)\n[MOCK] - → เพิ่ม 2 คำ\n[MOCK] Manager มั่นใจ 67%');
assertEq('merged summary budget = v2 text', mSm(sdata(budItem, {}), 'auto').startsWith('[MOCK] ROAS 6.2'), true);
