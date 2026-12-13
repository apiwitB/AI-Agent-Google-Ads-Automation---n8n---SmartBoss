const isPost = $('SmartBoss Mock (POST)').isExecuted;
const req = isPost ? $('SmartBoss Mock (POST)').first().json : $('SmartBoss Mock (GET)').first().json;
const method = isPost ? 'POST' : 'GET';
const q = req.query || {};
const body = req.body || {};
const state = Object.fromEntries($input.all().map(i => i.json).filter(r => r.state_key).map(r => [r.state_key, r.state_value]));
const scenario = String(q.scenario || state.scenario || 'auto').trim().toLowerCase();
const KNOWN = ['auto', 'human', 'reject', 'stale', 'revise', 'nodata', 'kw_auto', 'kw_human', 'kw_stale', 'kw_undo'];
const ep = String(q.ep || '').replace(/^\/api\/agent\/ads/, '');
const tag = { _mock: true, _mock_note: 'ข้อมูลจำลอง (MOCK) จาก Smartboss Ads - Mock API ไม่ใช่ข้อมูลจริง', _mock_scenario: scenario, _mock_warning: KNOWN.includes(scenario) ? undefined : 'ไม่รู้จัก mock_scenario "' + scenario + '" ใช้ค่าแบบ auto แทน' };
const SC = { auto: { to: 1800, score: 92 }, human: { to: 2400, score: 67 }, reject: { to: 2400, score: 67 }, stale: { to: 1800, score: 92 }, revise: { to: 1800, score: 92 }, nodata: { to: 1500, score: 0 }, kw_auto: { to: 1800, score: 92 }, kw_human: { to: 2400, score: 67 }, kw_stale: { to: 1800, score: 92 }, kw_undo: { to: 1800, score: 92 } };
const s = SC[scenario] || SC.auto;
const stamp = Date.now();
const m = ep.match(/^\/proposals\/([^/]+)\/(claim|result|measurement)$/);
let status = 200;
let out;
if (ep === '/heartbeat') out = { ok: true, received: body };
else if (ep === '/ingest/campaigns') out = { ok: true, rows_upserted: (body.rows || []).length };
else if (ep === '/ingest/complete') out = { ok: true, status: body.status };
else if (ep === '/summaries') out = { ok: true, id: 'MOCK-SUM-' + stamp, chat_message_id: 'MOCK-MSG-' + stamp, received: body };
else if (ep === '/messages') out = { ok: true, message_id: 'MOCK-MSG-' + stamp, members: 3, echo: body.text };
else if (ep === '/proposals' && method === 'GET') out = { ok: true, proposals: [
  { id: 'MOCK-P-0090', code: 'MOCK-2569-0090', status: 'applied', type: 'set_campaign_budget', campaign_name: '[MOCK] ค้นหา — แบรนด์', before: { amount: 1250 }, approved: { amount: 1500 }, reason: '[MOCK] เพิ่มงบ 20% เมื่อ ROAS 5.8 และงบหมดเร็ว', measurement: { day: 14, roas_before: 5.8, roas_after: 6.2, conversions_change_pct: 18 } },
  { id: 'MOCK-P-0091', code: 'MOCK-2569-0091', status: 'rejected', type: 'set_campaign_budget', campaign_name: '[MOCK] ค้นหา — แบรนด์', before: { amount: 1500 }, proposed: { amount: 2500 }, decision_note: '[MOCK] เพิ่มทีเดียว 67% มากไป ยังไม่เคยลองงบระดับนี้' },
  { id: 'MOCK-P-0092', code: 'MOCK-2569-0092', status: 'applied', type: 'set_campaign_budget', campaign_name: '[MOCK] ค้นหา — พูลวิลล่า พัทยา', before: { amount: 1800 }, approved: { amount: 2000 }, reason: '[MOCK] เพิ่มงบ 11% ช่วงต้นเดือน ROAS 3.4', measurement: { day: 14, roas_before: 3.4, roas_after: 3.3, conversions_change_pct: 2 } },
  { id: 'MOCK-P-0093', code: 'MOCK-2569-0093', status: 'rejected', type: 'set_campaign_budget', campaign_name: '[MOCK] Performance Max — ทั้งเว็บ', before: { amount: 3000 }, proposed: { amount: 3600 }, decision_note: '[MOCK] ROAS ยังไม่ถึงเป้า รอปรับกลยุทธ์ก่อนเพิ่มงบ' },
  { id: 'MOCK-P-0094', code: 'MOCK-2569-0094', status: 'failed', type: 'set_campaign_budget', campaign_name: '[MOCK] Display — รีมาร์เก็ตติ้ง', before: { amount: 800 }, approved: { amount: 900 }, reason: '[MOCK] ลองเพิ่มงบ 12% แต่ Google ไม่ยอมรับการแก้ไข', error: '[MOCK] ค่างบปัจจุบันเปลี่ยนไประหว่างทาง ระบบยกเลิกการปรับ' }
].concat(scenario.indexOf('kw_') === 0 ? [
  { id: 'MOCK-P-0095', code: 'MOCK-2569-0095', status: 'applied', type: 'pause_keyword', campaign_name: '[MOCK] ค้นหา — พูลวิลล่า พัทยา', target_name: 'พูลวิลล่า พัทยา ถูกที่สุด', before: { status: 'ENABLED' }, approved: { status: 'PAUSED' }, reason: '[MOCK] คลิก 64 ครั้ง ค่าใช้จ่าย ฿2,100 ไม่มีคอนเวอร์ชัน', measurement: { day: 14, conversions_change_pct: 0 } },
  { id: 'MOCK-P-0096', code: 'MOCK-2569-0096', status: 'rejected', type: 'add_negative_keywords', campaign_name: '[MOCK] ค้นหา — พูลวิลล่า พัทยา', proposed: { level: 'campaign', keywords: ['พูลวิลล่า พัทยา รีวิว'] }, decision_note: '[MOCK] คำนี้เคยพาออเดอร์มา ไม่ควรกัน' }
] : []) };
else if (ep === '/proposals' && method === 'POST') out = { ok: true, id: 'MOCK-P-' + stamp, code: 'MOCK-2569-' + String(stamp).slice(-4), status: 'pending', group_members: 3, received: body };
else if (m && m[2] === 'claim') {
  if (/409/.test(m[1])) {
    status = 409;
    out = { ok: false, error: '[MOCK] คำขอนี้ถูกจองไปแล้ว หรือหมดอายุ ห้ามยิง', id: m[1] };
  } else if (/KWUNDO/i.test(m[1]) || /KW-/i.test(m[1]) || /NEG-/i.test(m[1])) {
    const base = { id: m[1], code: 'MOCK-2569-0001', status: 'executing', customer_id: '0000000000', evidence: [{ label: 'ความมั่นใจ Manager', value: s.score + '%' }], decided_by_name: '[MOCK] คุณสมชาย (ผู้จัดการการตลาด)' };
    if (/KWUNDO/i.test(m[1])) out = { ok: true, proposal: Object.assign(base, { type: 'enable_keyword', campaign_id: '900001', campaign_name: '[MOCK] ค้นหา — แบรนด์', ad_group_id: '7002', target_id: '80022', target_name: 'ห้องพัก ราคาถูก ที่สุด', before: { status: 'PAUSED' }, proposed: { status: 'ENABLED' }, approved: { status: 'ENABLED' }, reason: '[MOCK] ยกเลิกการหยุดคีย์เวิร์ด (undo)', edited_by_approver: false }) };
    else if (/KW-/i.test(m[1])) out = { ok: true, proposal: Object.assign(base, { type: 'pause_keyword', campaign_id: '900001', campaign_name: '[MOCK] ค้นหา — แบรนด์', ad_group_id: '7002', target_id: '80022', target_name: 'ห้องพัก ราคาถูก ที่สุด', before: { status: 'ENABLED' }, proposed: { status: 'PAUSED' }, approved: { status: 'PAUSED' }, reason: '[MOCK] คลิก 340 ครั้ง ค่าใช้จ่าย ฿5,200 ไม่มีคอนเวอร์ชัน', edited_by_approver: false }) };
    else out = { ok: true, proposal: Object.assign(base, { type: 'add_negative_keywords', campaign_id: '900003', campaign_name: '[MOCK] ค้นหา — พูลวิลล่า พัทยา', proposed: { level: 'campaign', keywords: ['พูลวิลล่า พัทยา ฟรี', 'งานพาร์ทไทม์ พูลวิลล่า'] }, approved: { level: 'campaign', keywords: ['พูลวิลล่า พัทยา ฟรี'] }, reason: '[MOCK] คำค้นหาไม่ตรงธุรกิจ คลิกแล้วไม่มีคอนเวอร์ชัน', edited_by_approver: true }) };
  } else {
    const approvedAmount = /EDIT/i.test(m[1]) ? 2000 : s.to;
    out = { ok: true, proposal: {
      id: m[1], code: 'MOCK-2569-0001', status: 'executing', customer_id: '0000000000', type: 'set_campaign_budget',
      campaign_id: '900001', campaign_name: '[MOCK] ค้นหา — แบรนด์',
      before: { amount: 1500 }, proposed: { amount: s.to }, approved: { amount: approvedAmount },
      reason: '[MOCK] ROAS 6.2 แต่งบหมดเร็ว เสียการแสดงผล 38%',
      evidence: [{ label: 'ความมั่นใจ Manager', value: s.score + '%' }],
      decided_by_name: '[MOCK] คุณสมชาย (ผู้จัดการการตลาด)',
      edited_by_approver: approvedAmount !== s.to
    } };
  }
}
else if (m) out = { ok: true, id: m[1], status: body.status || 'ok', received: body };
else { status = 404; out = { ok: false, error: '[MOCK] ไม่รู้จัก endpoint: ' + method + ' ' + ep }; }
return [{ json: { status_code: status, response: Object.assign({}, out, tag), state_updates: [{ state_key: 'scenario', state_value: scenario }] } }];