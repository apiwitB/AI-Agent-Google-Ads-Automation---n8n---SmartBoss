const body = $('OpenAI Mock').first().json.body || {};
const state = Object.fromEntries($input.all().map(i => i.json).filter(r => r.state_key).map(r => [r.state_key, r.state_value]));
const scenario = String(state.scenario || 'auto').trim().toLowerCase();
const msgs = body.messages || [];
const asText = (c) => typeof c === 'string' ? c : JSON.stringify(c || '');
const text = msgs.map(mm => asText(mm.content)).join('\n');
const sys = asText((msgs.find(mm => mm.role === 'system') || {}).content);
const tools = (body.tools || []).map(t => (t.function || {}).name);
const hasToolResult = msgs.some(mm => mm.role === 'tool');
const SC = { auto: { to: 1800, score: 92 }, human: { to: 2400, score: 67 }, reject: { to: 2400, score: 67 }, stale: { to: 1800, score: 92 }, revise: { to: 1800, score: 92 }, nodata: { to: 1500, score: 0 }, kw_auto: { to: 1800, score: 92 }, kw_human: { to: 2400, score: 67 }, kw_stale: { to: 1800, score: 92 }, kw_undo: { to: 1800, score: 92 } };
const isKw = scenario.indexOf('kw_') === 0;
const merged = text.includes('(โหมดรวม)');
const s = SC[scenario] || SC.auto;
// หา JSON object ที่มี campaign_id ในข้อความ (สแกนจับคู่ปีกกา)
const objectAt = (t, start) => {
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < t.length; i++) {
    const ch = t[i];
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return t.slice(start, i + 1); }
  }
  return null;
};
const findKpi = () => {
  for (const mm of msgs) {
    if (mm.role === 'system') continue;
    const t = asText(mm.content);
    let from = 0;
    while (true) {
      const st = t.indexOf('{', from);
      if (st < 0) break;
      const raw = objectAt(t, st);
      if (!raw) break;
      try {
        const o = JSON.parse(raw);
        // ข้อเสนอจาก Draft Proposal เก็บ KPI ไว้ใน o.kpi ให้รวมเข้าด้วยกัน
        if (o && o.campaign_id !== undefined) return (o.kpi && typeof o.kpi === 'object') ? Object.assign({}, o.kpi, { before_amount: o.before_amount, proposed_amount: o.proposed_amount, change_pct: o.change_pct }) : o;
      } catch (e) {}
      from = st + 1;
    }
  }
  return null;
};
const findObj = (pred) => {
  for (const mm of msgs) {
    if (mm.role === 'system' || mm.role === 'tool') continue;
    const t = asText(mm.content);
    let from = 0;
    while (true) {
      const st = t.indexOf('{', from);
      if (st < 0) break;
      const raw = objectAt(t, st);
      if (!raw) break;
      try { const o = JSON.parse(raw); if (o && pred(o)) return o; } catch (e) {}
      from = st + 1;
    }
  }
  return null;
};
const kpi = findKpi() || { campaign_id: '900001', campaign_name: '[MOCK] ค้นหา — แบรนด์', roas: 6.2, budget_lost_is_pct: 38, budget_amount: 1500, cost: 44900, conversions: 144, cpa: 311.8, ctr_pct: 4.02, channel_type: 'SEARCH' };
const roas = Number(kpi.roas) || 0;
const lostPct = Number(kpi.budget_lost_is_pct) || 0;
const isBrand = String(kpi.campaign_id) === '900001';
const fmt = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const nm = String(kpi.campaign_name || '').replace(/^\[MOCK\]\s*/, '');
const before = Number(kpi.before_amount ?? kpi.budget_amount) || 0;
const after = Number(kpi.proposed_amount ?? s.to) || s.to;
const chg = kpi.change_pct ?? (before ? Math.round((after - before) / before * 1000) / 10 : 0);
let kind = 'summary';
if (text.includes('did not satisfy the constraints')) kind = 'fixer';
else if (sys.includes('AI Keyword Manager')) kind = 'keyword_manager';
else if (sys.includes('ผู้เชี่ยวชาญคีย์เวิร์ด')) kind = 'keyword';
else if (sys.includes('AI Manager')) kind = 'manager';
else if (sys.includes('ผู้เชี่ยวชาญปรับ Google Ads')) kind = 'optimization';
else if (sys.includes('นักวิเคราะห์ Google Ads')) kind = 'analysis';
// v3 โหมดรวม: เลนเดียวทำทั้งงบและคีย์เวิร์ด — route ใช้เลือกสาขา ส่วน kind ยังเป็นค่าที่แท็กใน _mock_agent
let route = kind;
if (merged && kind === 'optimization') route = 'optimization_merged';
else if (merged && kind === 'manager') {
  const mi = findObj(o => o.change_type !== undefined);
  if (mi && mi.change_type !== 'set_campaign_budget') route = 'keyword_manager';
}
// ข้อเสนอคีย์เวิร์ดจากรายการที่คัดกรองแล้ว (ใช้ทั้ง keyword เดิมและโหมดรวม)
const kwProposals = (cand, cn) => {
  const props = [];
  for (const k of cand.pause_candidates) {
    props.push({ action: 'pause_keyword', criterion_id: String(k.criterion_id), search_terms: [],
      reason: '[MOCK] คีย์เวิร์ด "' + k.text + '" ใน ' + cn + ' คลิก ' + fmt(k.clicks) + ' ครั้ง ใช้ไป ฿' + fmt(k.cost) + ' ได้ ' + fmt(k.conversions) + ' คอนเวอร์ชัน (30 วัน)',
      evidence: [{ label: '[MOCK] คลิก 30 วัน', value: fmt(k.clicks) }, { label: '[MOCK] ค่าใช้จ่าย 30 วัน', value: '฿' + fmt(k.cost) }, { label: '[MOCK] คอนเวอร์ชัน', value: fmt(k.conversions) }],
      expected_impact: '[MOCK] ประหยัดประมาณ ฿' + fmt(k.cost) + ' ต่อ 30 วัน โดยไม่เสียคอนเวอร์ชัน', risk: 'low' });
  }
  const negs = cand.negative_candidates || [];
  if (negs.length) {
    const tc = negs.reduce((a, n) => a + Number(n.clicks || 0), 0);
    const tcost = negs.reduce((a, n) => a + Number(n.cost || 0), 0);
    props.push({ action: 'add_negative_keywords', criterion_id: '', search_terms: negs.map(n => n.search_term),
      reason: '[MOCK] คำค้นหา ' + negs.length + ' คำใน ' + cn + ' คลิกรวม ' + fmt(tc) + ' ครั้ง ใช้ไป ฿' + fmt(tcost) + ' ไม่มีคอนเวอร์ชัน (30 วัน)',
      evidence: negs.map(n => ({ label: '[MOCK] ' + n.search_term, value: 'คลิก ' + fmt(n.clicks) + ' · ฿' + fmt(n.cost) + ' · ' + fmt(n.conversions) + ' conv' })),
      expected_impact: '[MOCK] ประหยัดประมาณ ฿' + fmt(tcost) + ' ต่อ 30 วัน', risk: 'low' });
  }
  return { props, negs };
};
let toolCall = null;
let content = null;
let payload = null;
if (route === 'analysis') {
  const limited = lostPct >= 10;
  const findings = [];
  if (roas >= 3 && limited) {
    findings.push({ kind: 'opportunity', title: '[MOCK] งบหมดก่อนสิ้นวัน', metric: 'budget_lost_is_pct', value: fmt(lostPct) + '%' });
    findings.push({ kind: 'opportunity', title: '[MOCK] ผลตอบแทนสูง', metric: 'roas', value: fmt(roas) });
  } else if (roas >= 3) {
    findings.push({ kind: 'opportunity', title: '[MOCK] ผลตอบแทนดี งบยังไม่ตัน', metric: 'roas', value: fmt(roas) });
    findings.push({ kind: 'opportunity', title: '[MOCK] เสียการแสดงผลเพราะงบน้อย', metric: 'budget_lost_is_pct', value: fmt(lostPct) + '%' });
  } else if (roas < 1) {
    findings.push({ kind: 'problem', title: '[MOCK] ใช้เงินมากกว่ายอดขาย', metric: 'roas', value: fmt(roas) });
    findings.push({ kind: 'problem', title: '[MOCK] ต้นทุนต่อคอนเวอร์ชันสูง', metric: 'cpa', value: fmt(kpi.cpa) });
  } else if (roas < 2) {
    findings.push({ kind: 'problem', title: '[MOCK] ผลตอบแทนต่ำ', metric: 'roas', value: fmt(roas) });
    findings.push({ kind: 'problem', title: '[MOCK] ต้นทุนต่อคอนเวอร์ชัน', metric: 'cpa', value: fmt(kpi.cpa) });
  } else {
    findings.push({ kind: 'opportunity', title: '[MOCK] ผลตอบแทนพอใช้ ติดตามต่อ', metric: 'roas', value: fmt(roas) });
  }
  let summary;
  if (roas >= 3 && limited) summary = '[MOCK] ' + nm + ' ROAS ' + fmt(roas) + ' คุ้มค่าสูง แต่งบหมดก่อนสิ้นวัน เสียการแสดงผล ' + fmt(lostPct) + '%';
  else if (roas >= 3) summary = '[MOCK] ' + nm + ' ROAS ' + fmt(roas) + ' คุ้มค่า งบยังไม่ตัน เสียการแสดงผลเพียง ' + fmt(lostPct) + '%';
  else if (roas < 1) summary = '[MOCK] ' + nm + ' ROAS ' + fmt(roas) + ' ใช้เงิน ฿' + fmt(kpi.cost) + ' มากกว่ายอดขาย ควรทบทวนกลยุทธ์';
  else if (roas < 2) summary = '[MOCK] ' + nm + ' ROAS ' + fmt(roas) + ' ผลตอบแทนต่ำ ต้นทุนต่อคอนเวอร์ชัน ฿' + fmt(kpi.cpa);
  else summary = '[MOCK] ' + nm + ' ROAS ' + fmt(roas) + ' ผลตอบแทนพอใช้ ยังไม่มีเหตุให้ปรับ';
  payload = { summary, budget_limited: limited, findings };
  if (merged) {
    const kc = findObj(o => Array.isArray(o.pause_candidates)) || { pause_candidates: [], negative_candidates: [] };
    const kf = [];
    for (const k of kc.pause_candidates) kf.push({ kind: 'problem', title: '[MOCK] คีย์เวิร์ดใช้เงินแต่ไม่มีคอนเวอร์ชัน', metric: 'pause_candidate', value: k.text + ' · ฿' + fmt(k.cost) + ' · ' + fmt(k.conversions) + ' conv' });
    for (const n of (kc.negative_candidates || [])) kf.push({ kind: 'problem', title: '[MOCK] คำค้นหาไม่มีคอนเวอร์ชัน', metric: 'negative_candidate', value: n.search_term + ' · ฿' + fmt(n.cost) + ' · ' + fmt(n.conversions) + ' conv' });
    payload.keyword_findings = kf;
  }
} else if (route === 'keyword') {
  const cand = findObj(o => Array.isArray(o.pause_candidates)) || { campaign_name: '', pause_candidates: [], negative_candidates: [] };
  const cn = String(cand.campaign_name || '').replace(/^\[MOCK\]\s*/, '');
  const { props, negs } = kwProposals(cand, cn);
  payload = { summary: '[MOCK] ' + cn + ' พบคีย์เวิร์ดควรหยุด ' + cand.pause_candidates.length + ' คำ และคำเชิงลบ ' + negs.length + ' คำ', proposals: props };
} else if (route === 'keyword_manager') {
  const it = findObj(o => o.change_type !== undefined) || { change_type: 'pause_keyword', metrics: {}, negatives: [] };
  const mt = it.metrics || {};
  let desc;
  if (it.change_type === 'add_negative_keywords') desc = 'เพิ่มคำเชิงลบ ' + fmt((it.negatives || []).length) + ' คำ ใน ' + String(it.campaign_name || '').replace(/^\[MOCK\]\s*/, '') + ' คลิกรวม ' + fmt(mt.clicks) + ' ครั้ง ค่าใช้จ่าย ฿' + fmt(mt.cost) + ' คอนเวอร์ชัน ' + fmt(mt.conversions);
  else desc = 'หยุดคีย์เวิร์ด "' + (it.keyword_text || '') + '" คลิก ' + fmt(mt.clicks) + ' ครั้ง ค่าใช้จ่าย ฿' + fmt(mt.cost) + ' คอนเวอร์ชัน ' + fmt(mt.conversions);
  if (tools.includes('get_past_proposals') && !hasToolResult) {
    toolCall = { name: 'get_past_proposals', args: {} };
  } else if (s.score >= 80) {
    payload = { verdict: 'approve', confidence: s.score, scores: { data_quality: 95, evidence_support: 93, change_risk: 92, past_similarity: 85 },
      why: '[MOCK] ' + desc + ' ตัวเลขตรงกับข้อมูล เสี่ยงต่ำ ย้อนกลับได้', revision_notes: '' };
  } else {
    payload = { verdict: 'approve', confidence: s.score, scores: { data_quality: 85, evidence_support: 70, change_risk: 55, past_similarity: 60 },
      why: '[MOCK] ' + desc + ' ยังไม่แน่ใจว่าควรให้คนตรวจก่อน', revision_notes: '' };
  }
} else if (route === 'optimization_merged') {
  const ut = msgs.filter(mm => mm.role !== 'system').map(mm => asText(mm.content)).join('\n');
  const revised = ut.includes('ข้อติจาก Manager รอบก่อน') && !ut.includes('ไม่มี (รอบแรก)');
  const props = [];
  if (isBrand && !isKw) {
    props.push({ action: 'set_campaign_budget', proposed_amount: s.to, criterion_id: '', search_terms: [],
      reason: '[MOCK] ROAS ' + fmt(roas) + ' แต่เสียการแสดงผล ' + fmt(lostPct) + '% เพราะงบหมด' + (revised ? ' (แก้ตาม Manager แล้ว: ตัวเลขเป็นช่วง 30 วัน)' : ''),
      evidence: [{ label: '[MOCK] ROAS 30 วัน', value: fmt(roas) }, { label: '[MOCK] เสียการแสดงผลเพราะงบหมด', value: fmt(lostPct) + '%' }],
      expected_impact: '[MOCK] ยอดขายเพิ่มประมาณ ' + (s.to >= 2400 ? '40%' : '15%'), risk: s.to >= 2400 ? 'high' : 'low' });
  }
  if (!revised) {
    const kc = findObj(o => Array.isArray(o.pause_candidates)) || { pause_candidates: [], negative_candidates: [] };
    for (const p of kwProposals(kc, nm).props) props.push(Object.assign({ proposed_amount: 0 }, p));
  }
  payload = { proposals: props };
} else if (route === 'optimization') {
  if (isBrand && !isKw) {
    const revised = text.includes('ข้อติจาก Manager รอบก่อน') && !text.includes('ไม่มี (รอบแรก)');
    payload = { action: 'set_campaign_budget', proposed_amount: s.to,
      reason: '[MOCK] ROAS ' + fmt(roas) + ' แต่เสียการแสดงผล ' + fmt(lostPct) + '% เพราะงบหมด' + (revised ? ' (แก้ตาม Manager แล้ว: ตัวเลขเป็นช่วง 30 วัน)' : ''),
      evidence: [{ label: '[MOCK] ROAS 30 วัน', value: fmt(roas) }, { label: '[MOCK] เสียการแสดงผลเพราะงบหมด', value: fmt(lostPct) + '%' }],
      expected_impact: '[MOCK] ยอดขายเพิ่มประมาณ ' + (s.to >= 2400 ? '40%' : '15%'), risk: s.to >= 2400 ? 'high' : 'low' };
  } else {
    let why;
    if (isKw) why = 'ROAS ' + fmt(roas) + ' รอบนี้ไม่เสนอปรับงบ ให้ดูที่คีย์เวิร์ดและคำค้นหาแทน';
    else if (roas >= 3) why = 'ROAS ' + fmt(roas) + ' คุ้มค่า แต่เสียการแสดงผลเพราะงบเพียง ' + fmt(lostPct) + '% งบยังไม่ตัน ยังไม่ต้องเพิ่มงบ';
    else if (roas < 1) why = 'ROAS ' + fmt(roas) + ' ใช้เงินมากกว่ายอดขาย การเพิ่มงบจะยิ่งขาดทุน ควรแก้กลยุทธ์ก่อน ไม่ใช่ปรับงบ';
    else if (roas < 2) why = 'ROAS ' + fmt(roas) + ' ผลตอบแทนต่ำ ยังไม่ควรเพิ่มงบ ควรปรับประสิทธิภาพก่อน';
    else why = 'ROAS ' + fmt(roas) + ' เสียการแสดงผลเพราะงบ ' + fmt(lostPct) + '% ยังไม่มีเหตุชัดเจนให้ปรับงบ';
    payload = { action: 'none', proposed_amount: 0, reason: '[MOCK] ' + why,
      evidence: [{ label: '[MOCK] ROAS 30 วัน', value: fmt(roas) }, { label: '[MOCK] เสียการแสดงผลเพราะงบหมด', value: fmt(lostPct) + '%' }],
      expected_impact: '[MOCK] ไม่มีการเปลี่ยนแปลง', risk: 'low' };
  }
} else if (route === 'manager') {
  if (tools.includes('get_past_proposals') && !hasToolResult) {
    toolCall = { name: 'get_past_proposals', args: {} };
  } else if (scenario === 'revise' && !text.includes('แก้ตาม Manager แล้ว')) {
    payload = { verdict: 'revise', confidence: 55, scores: { data_quality: 90, evidence_support: 50, change_risk: 85, past_similarity: 80 },
      why: '[MOCK] evidence ไม่ระบุช่วงเวลาของตัวเลข', revision_notes: '[MOCK] ระบุให้ชัดว่า ROAS และ % ที่เสียการแสดงผลเป็นค่าช่วง 30 วัน' };
  } else if (s.score >= 80) {
    payload = { verdict: 'approve', confidence: s.score, scores: { data_quality: 95, evidence_support: 93, change_risk: 90, past_similarity: 88 },
      why: '[MOCK] เพิ่มงบ ' + fmt(chg) + '% (฿' + fmt(before) + ' → ฿' + fmt(after) + ') อยู่ในช่วงที่เคยทดลองแล้วได้ผลดี ROAS ' + fmt(roas) + ' หลักฐานชัด', revision_notes: '' };
  } else {
    payload = { verdict: 'approve', confidence: s.score, scores: { data_quality: 85, evidence_support: 70, change_risk: 55, past_similarity: 60 },
      why: '[MOCK] เพิ่มงบ ' + fmt(chg) + '% (฿' + fmt(before) + ' → ฿' + fmt(after) + ') มากกว่าที่เคยทำ ไม่มีข้อมูลผลลัพธ์ที่ระดับงบนี้ ROAS ' + fmt(roas), revision_notes: '' };
  }
} else if (route === 'fixer') {
  const after = (text.split('Completion:')[1] || text).split('Above, the Completion')[0];
  const found = after.match(/\{[\s\S]*\}/);
  let obj = {};
  try { obj = found ? JSON.parse(found[0]) : {}; } catch (e) { obj = {}; }
  content = JSON.stringify(obj && obj.output !== undefined ? obj : { output: obj });
} else if (merged && (() => { const si = findObj(o => o.change_type !== undefined); return si && si.change_type !== 'set_campaign_budget'; })()) {
  const si = findObj(o => o.change_type !== undefined);
  const sm = si.metrics || {};
  content = '[MOCK] ' + (si.target_label || '') + ' คลิก ' + fmt(sm.clicks) + ' ครั้ง ใช้ไป ฿' + fmt(sm.cost) + ' ได้ ' + fmt(sm.conversions) + ' conversion (30 วัน)\n[MOCK] ' + (si.before_value || '') + ' → ' + (si.after_value || '') + '\n[MOCK] Manager มั่นใจ ' + (si.confidence ?? s.score) + '%';
} else {
  content = '[MOCK] ROAS ' + fmt(roas) + ' แต่งบหมดเร็ว เสียการแสดงผล ' + fmt(lostPct) + '%\n[MOCK] งบ ฿' + fmt(kpi.budget_amount) + ' → ฿' + s.to.toLocaleString('en-US') + '/วัน\n[MOCK] Manager มั่นใจ ' + s.score + '%: ' + (s.score >= 80 ? 'หลักฐานชัด' : 'ไม่มีข้อมูลผลลัพธ์ที่ระดับงบนี้');
}
if (payload) {
  if (tools.includes('format_final_json_response')) toolCall = { name: 'format_final_json_response', args: { output: payload } };
  else content = JSON.stringify({ output: payload });
}
const now = Date.now();
const message = toolCall
  ? { role: 'assistant', content: null, tool_calls: [{ id: 'call_mock_' + now, type: 'function', function: { name: toolCall.name, arguments: JSON.stringify(toolCall.args) } }] }
  : { role: 'assistant', content: content };
const response = {
  id: 'chatcmpl-mock-' + now, object: 'chat.completion', created: Math.floor(now / 1000), model: body.model || 'mock',
  choices: [{ index: 0, message, logprobs: null, finish_reason: toolCall ? 'tool_calls' : 'stop' }],
  usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
  system_fingerprint: 'mock', _mock: true, _mock_note: 'คำตอบจำลอง (MOCK) แทน OpenAI ไม่ใช่ AI จริง', _mock_scenario: scenario, _mock_agent: kind
};
return [{ json: { status_code: 200, response, state_updates: [] } }];
