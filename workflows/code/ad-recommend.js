// ขั้น AI Recommend (skill ad-performance-report Phase 3–4): เตรียมข้อมูลให้ AI และตรวจคำตอบของ AI
// AI เขียนได้แค่ executive_summary + recommendations (ข้อความแนะนำให้คนอ่าน) ไม่มี tool ไม่สร้าง proposal ไม่แตะ Ads
// กฎเหล็กข้อ 5–6: คำตอบต้องตรง schema และทุกตัวเลขที่ AI เขียนต้องมีอยู่ในข้อมูลที่ส่งให้ ไม่ผ่าน = ทิ้งและบันทึกเหตุผล ห้ามเดา
//
// ใช้ได้ 2 ที่: require() ใน node (ทดสอบ) และฝังใน n8n Code node (scripts/lib/ai-recommend-nodes.js)

const RECOMMEND_LIMITS = { max_recommendations: 5, max_summary_chars: 700, max_text_chars: 400, max_evidence: 4, small_int: 10 };

// ---------- ข้อมูลที่ส่งให้ AI (ตัดให้สั้น เหลือแต่ข้อเท็จจริงที่ตัววิเคราะห์คิดไว้แล้ว) ----------
// แปลงหน่วยด้วยโค้ดก่อนส่ง เพื่อให้ AI คัดลอกตัวเลขไปใช้ได้เลยโดยไม่ต้องคำนวณ:
// อัตราส่วน (0.6288) → % (62.88) ในชื่อ field ที่ลงท้าย _pct · เงินเป็นบาทอยู่แล้ว (บอกหน่วยใน units)
// ผลวิเคราะห์ที่บันทึก (/analyses) ยังเก็บอัตราส่วนแบบเดิม แปลงเฉพาะสำเนาที่ส่งให้ AI
const RATIO_KEYS = ['ctr', 'cvr', 'share_of_spend', 'share_of_conversions', 'search_budget_lost_is'];
const MONEY_KEYS = ['spend', 'revenue', 'cpa', 'cpc', 'daily_budget'];
const toPct = v => (typeof v === 'number' && isFinite(v) ? Math.round(v * 10000) / 100 : v);
// คัด field ที่ต้องการ และเปลี่ยน field อัตราส่วนเป็น <ชื่อ>_pct
function pickPct(o, keys) {
  const out = {};
  for (const k of keys) {
    if (!o || o[k] === undefined || o[k] === null) continue;
    if (RATIO_KEYS.includes(k)) out[k + '_pct'] = toPct(o[k]); else out[k] = o[k];
  }
  return out;
}
function buildRecommendInput(analysis) {
  const a = analysis || {};
  if (a.status === 'blocked') return { skip_reason: 'gate ไม่ผ่าน (' + ((a.gate && a.gate.missing) || []).join(', ') + ') ไม่มีข้อมูลพอให้แนะนำ' };
  if (!Array.isArray(a.campaigns) || !a.campaigns.length) return { skip_reason: 'ไม่มีแคมเปญในช่วงที่วิเคราะห์' };
  const kw = k => pickPct(k, ['id', 'text', 'match_type', 'campaign_id', 'spend', 'clicks', 'conversions', 'cpa', 'roas']);
  const campaigns = a.campaigns.slice(0, 15).map(c => pickPct(c, ['platform', 'id', 'name', 'status', 'serving_status', 'bidding_strategy_type', 'daily_budget', 'spend', 'clicks', 'ctr', 'conversions', 'cpa', 'roas', 'share_of_spend', 'share_of_conversions', 'search_budget_lost_is', 'label', 'label_th', 'action_hint']));
  const unit = k => (RATIO_KEYS.includes(k) ? '%' : MONEY_KEYS.includes(k) ? '฿' : k === 'roas' ? 'x' : 'count');
  const core = (a.core_metrics || []).filter(m => m.usable !== false).map(m => {
    const r = RATIO_KEYS.includes(m.key);
    return Object.assign(pickPct(m, ['key', 'label', 'change_pct', 'verdict', 'primary']), { unit: unit(m.key), current: r ? toPct(m.current) : m.current, previous: r ? toPct(m.previous) : m.previous });
  });
  const totalSpend = ((a.core_metrics || []).find(m => m.key === 'spend') || {}).current || 0;
  const shareOfTotal = v => (totalSpend ? Math.round(v / totalSpend * 10000) / 100 : null);
  const kwWasted = a.keywords ? a.keywords.wasted_spend || 0 : 0, stWasted = a.search_terms ? a.search_terms.wasted_spend || 0 : 0;
  const facts = JSON.parse(JSON.stringify(a.facts || {}));
  for (const f of Object.values(facts)) if (f && typeof f === 'object') for (const k of RATIO_KEYS) if (k in f) { f[k + '_pct'] = toPct(f[k]); delete f[k]; }
  if (facts.biggest_concern && facts.biggest_concern.spend !== undefined) facts.biggest_concern.share_of_total_spend_pct = shareOfTotal(facts.biggest_concern.spend);
  return {
    ai_input: {
      units: { money: 'บาท (เขียน ฿ นำหน้า)', '*_pct / change_pct / gap_pct': 'เปอร์เซ็นต์แล้ว (เขียน % ต่อท้าย ห้ามแปลงซ้ำ)', roas: 'เท่า', core_metrics: 'ดู unit ของแต่ละตัว' },
      platforms: a.platforms || [],
      period: a.period || null, compare: a.compare || null,
      status: a.status, primary_kpi: a.primary_kpi, revenue_tracked: !!a.revenue_tracked,
      flags: (a.flags || []).map(f => pickPct(f, ['code', 'severity', 'message'])),
      core_metrics: core,
      platform_breakdown: (a.platform_breakdown || []).map(p => pickPct(p, ['platform', 'spend', 'revenue', 'roas', 'cpa', 'ctr', 'conversions', 'share_of_spend'])),
      benchmarks: (a.benchmarks || []).map(b => {
        const r = RATIO_KEYS.includes(b.metric);
        return Object.assign(pickPct(b, ['metric', 'source', 'status', 'gap_pct']), { unit: unit(b.metric), value: r ? toPct(b.value) : b.value, benchmark: r ? toPct(b.benchmark) : b.benchmark });
      }),
      campaigns, campaigns_total: a.campaigns.length,
      performers: { top_ids: ((a.performers && a.performers.top) || []).map(c => c.id), under_ids: ((a.performers && a.performers.under) || []).map(c => c.id), basis: a.performers && a.performers.basis },
      keywords: { top: ((a.keywords && a.keywords.top) || []).map(kw), wasted: ((a.keywords && a.keywords.wasted) || []).map(kw), wasted_spend: kwWasted, wasted_share_of_total_spend_pct: shareOfTotal(kwWasted) },
      search_terms: { wasted: ((a.search_terms && a.search_terms.wasted) || []).map(s => pickPct(s, ['search_term', 'campaign_id', 'spend', 'clicks'])), wasted_count: a.search_terms ? a.search_terms.wasted_count : 0, wasted_spend: stWasted, wasted_share_of_total_spend_pct: shareOfTotal(stWasted) },
      facts
    }
  };
}

// ---------- ตัวเลขที่ AI อ้างได้ ----------
function allowedNumbers(input) {
  const set = new Set();
  const add = v => { if (typeof v === 'number' && isFinite(v)) for (const x of variants(v)) set.add(x); };
  const walk = o => { if (o === null || o === undefined) return; if (typeof o === 'number') return add(o); if (typeof o === 'string') { for (const n of numbersIn(o)) add(n); return; } if (Array.isArray(o)) return o.forEach(walk); if (typeof o === 'object') Object.values(o).forEach(walk); };
  walk(input);
  return set;
}
// ค่าเดียวกันที่เขียนได้หลายแบบ: ปัดเศษ 0–2 ตำแหน่ง และค่าสัมบูรณ์ (−5.13% → ลดลง 5.13%) · ไม่ยอมคูณ 100 เอง เพราะ Build AI Input แปลงเป็น % ให้แล้ว
function variants(v) {
  const out = [];
  for (const x of [v, Math.abs(v)]) {
    for (const d of [0, 1, 2]) out.push(Math.round(x * 10 ** d) / 10 ** d);
  }
  return out;
}
// ดึงตัวเลขจากข้อความ ตัดวันที่ (YYYY-MM-DD) และ id ยาวในวงเล็บเหลี่ยมออกก่อน · "1,240" → 1240
function numbersIn(text) {
  const s = String(text || '').replace(/\d{4}-\d{2}-\d{2}/g, ' ');
  return (s.match(/\d[\d,]*(?:\.\d+)?/g) || []).map(x => Number(x.replace(/,/g, ''))).filter(isFinite);
}
function unknownNumbers(text, allowed) {
  return numbersIn(text).filter(n => !(Number.isInteger(n) && n <= RECOMMEND_LIMITS.small_int) && !allowed.has(Math.round(n * 100) / 100));
}

// ---------- ตรวจคำตอบของ AI แล้วรวมเข้าผลวิเคราะห์ ----------
// raw: item ที่ออกจาก node AI ({ output } เมื่อมี output parser, { text } ถ้าไม่มี, { error } เมื่อ AI ล้ม) หรือ { skip_reason }
function applyRecommendations(analysis, input, raw, meta) {
  const out = JSON.parse(JSON.stringify(analysis || {}));
  out.flags = out.flags || [];
  const m = meta || {};
  const ai = { step: 'ai_recommend', model: m.model || null, status: 'ok', rejected: [], checked_at: m.now || new Date().toISOString() };
  const finish = (status, flag) => {
    ai.status = status;
    if (flag) out.flags.push(flag);
    out.ai = ai;
    if (!Array.isArray(out.recommendations)) out.recommendations = [];
    if (out.executive_summary === undefined) out.executive_summary = null;
    out.next_step = status === 'ok' || status === 'partial' ? 'human_review' : 'ai_suggestion';
    return out;
  };
  const r = raw || {};
  if (input && input.skip_reason) { ai.reason = input.skip_reason; return finish('skipped', { code: 'AI_SKIPPED', severity: 'info', message: 'ไม่ได้เรียก AI: ' + input.skip_reason }); }
  if (r.skip_reason) { ai.reason = r.skip_reason; return finish('skipped', { code: 'AI_SKIPPED', severity: 'info', message: 'ไม่ได้เรียก AI: ' + r.skip_reason }); }
  if (r.error) { ai.reason = String(r.error.message || r.error).slice(0, 300); return finish('failed', { code: 'AI_FAILED', severity: 'warn', message: 'เรียก AI ไม่สำเร็จ จึงยังไม่มีคำแนะนำ: ' + ai.reason }); }

  let o = r.output !== undefined ? r.output : r.text;
  if (typeof o === 'string') { try { o = JSON.parse(o.replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch (e) { o = null; } }
  if (!o || typeof o !== 'object' || Array.isArray(o)) { ai.reason = 'คำตอบไม่ใช่ JSON object'; return finish('rejected', { code: 'AI_OUTPUT_REJECTED', severity: 'warn', message: 'คำตอบ AI อ่านไม่ได้ (ไม่ใช่ JSON ตาม schema) จึงทิ้งทั้งหมด' }); }

  const data = (input && input.ai_input) || {};
  const allowed = allowedNumbers(data);
  const L = RECOMMEND_LIMITS;
  const str = v => (typeof v === 'string' ? v.trim() : '');

  // executive summary
  const summary = str(o.executive_summary);
  if (!summary) ai.rejected.push({ part: 'executive_summary', reasons: ['ว่างหรือไม่ใช่ข้อความ'] });
  else if (summary.length > L.max_summary_chars) ai.rejected.push({ part: 'executive_summary', reasons: ['ยาวเกิน ' + L.max_summary_chars + ' ตัวอักษร'] });
  else { const bad = unknownNumbers(summary, allowed); if (bad.length) ai.rejected.push({ part: 'executive_summary', reasons: ['ตัวเลขไม่มีในข้อมูล: ' + bad.join(', ')], text: summary }); else out.executive_summary = summary; }

  // recommendations
  const ids = {
    campaign: new Set((data.campaigns || []).map(c => String(c.id))),
    keyword: new Set([...((data.keywords && data.keywords.top) || []), ...((data.keywords && data.keywords.wasted) || [])].map(k => String(k.id))),
    search_term: new Set(((data.search_terms && data.search_terms.wasted) || []).map(s => String(s.search_term))),
    platform: new Set((data.platforms || []).map(String)),
    account: null
  };
  const recs = Array.isArray(o.recommendations) ? o.recommendations : [];
  if (!Array.isArray(o.recommendations)) ai.rejected.push({ part: 'recommendations', reasons: ['ไม่ใช่ array'] });
  const kept = [];
  recs.forEach((rec, i) => {
    const reasons = [];
    if (!rec || typeof rec !== 'object') { ai.rejected.push({ part: 'recommendations[' + i + ']', reasons: ['ไม่ใช่ object'] }); return; }
    if (kept.length >= L.max_recommendations) reasons.push('เกิน ' + L.max_recommendations + ' ข้อ');
    if (!['high', 'medium', 'low'].includes(rec.priority)) reasons.push('priority ต้องเป็น high | medium | low');
    const title = str(rec.title), action = str(rec.action), why = str(rec.why);
    if (!title || !action || !why) reasons.push('ต้องมี title, action, why');
    if ([title, action, why].some(t => t.length > L.max_text_chars)) reasons.push('ข้อความยาวเกิน ' + L.max_text_chars + ' ตัวอักษร');
    const t = rec.target || {};
    if (!Object.prototype.hasOwnProperty.call(ids, t.type)) reasons.push('target.type ไม่รู้จัก: ' + t.type);
    else if (ids[t.type] && !ids[t.type].has(String(t.id))) reasons.push(t.type + ' "' + t.id + '" ไม่มีในข้อมูล');
    const ev = Array.isArray(rec.evidence) ? rec.evidence : [];
    if (!ev.length || ev.length > L.max_evidence) reasons.push('evidence ต้องมี 1–' + L.max_evidence + ' ข้อ');
    for (const e of ev) {
      if (!e || !str(e.metric) || typeof e.value !== 'number' || !isFinite(e.value)) { reasons.push('evidence ต้องเป็น { metric, value: number }'); break; }
      if (!allowed.has(Math.round(e.value * 100) / 100)) reasons.push('evidence ' + e.metric + ' = ' + e.value + ' ไม่มีในข้อมูล');
    }
    const bad = [title, action, why].flatMap(x => unknownNumbers(x, allowed));
    if (bad.length) reasons.push('ตัวเลขในข้อความไม่มีในข้อมูล: ' + [...new Set(bad)].join(', '));
    if (reasons.length) { ai.rejected.push({ part: 'recommendations[' + i + ']', title: title || null, reasons }); return; }
    kept.push({ priority: rec.priority, title, action, why, target: { type: t.type, id: t.type === 'account' ? null : String(t.id), name: str(t.name) || null }, evidence: ev.map(e => ({ metric: str(e.metric), value: e.value })), source: 'ai' });
  });
  const order = { high: 0, medium: 1, low: 2 };
  out.recommendations = kept.sort((a, b) => order[a.priority] - order[b.priority]);

  if (!kept.length && out.executive_summary === null) return finish('rejected', { code: 'AI_OUTPUT_REJECTED', severity: 'warn', message: 'คำตอบ AI ไม่ผ่านการตรวจทั้งหมด (ดู ai.rejected) จึงไม่มีคำแนะนำ' });
  if (ai.rejected.length) return finish('partial', { code: 'AI_OUTPUT_PARTIAL', severity: 'info', message: 'ทิ้งคำตอบ AI ' + ai.rejected.length + ' ส่วนที่ไม่ผ่านการตรวจ (ดู ai.rejected)' });
  return finish('ok');
}

if (typeof module !== 'undefined') module.exports = { buildRecommendInput, applyRecommendations, allowedNumbers, numbersIn, RECOMMEND_LIMITS };
