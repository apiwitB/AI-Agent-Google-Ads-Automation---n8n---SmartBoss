// วิเคราะห์ผลโฆษณาตาม skill "ad-performance-report" (.claude/skills/ad-performance-report/SKILL.md)
// ทำเฉพาะส่วนที่คิดจากตัวเลขได้: Phase 1 (gate), Phase 2 (core metrics, platform breakdown, benchmarks),
// การจัดกลุ่มผู้ทำผลงานดี/แย่ และ Recovery flags · Phase 3–4 (คำแนะนำ, executive summary) เว้นไว้ให้ขั้น AI
// ไม่มีการแต่งตัวเลข: ทุกค่ามาจาก /report ของ Smartboss · benchmark อุตสาหกรรมไม่มีในระบบจึงไม่เทียบ
//
// ใช้ได้ 2 ที่: require() ใน node (ทดสอบ) และฝังใน n8n Code node (scripts/build-step1-workflow.js)
// input: { platforms: [{ platform: 'google', report: <GET /report> }], options: { primary_kpi: 'auto'|'ROAS'|'CPA' } }

function analyzeAdPerformance(input) {
  const SKILL = { name: 'ad-performance-report', version: '1.0', engine: 'rules-v1' };
  const opts = Object.assign({ primary_kpi: 'auto', flat_pct: 1, star_ratio: 0.8, good_ratio: 1.2, high_ratio: 2, low_data_share: 0.01 }, input.options || {});
  const platforms = (input.platforms || []).filter(p => p && p.report);
  const r2 = v => (v === null || v === undefined || !isFinite(v) ? null : Math.round(v * 100) / 100);
  const r4 = v => (v === null || v === undefined || !isFinite(v) ? null : Math.round(v * 10000) / 10000);
  const div = (a, b) => (b ? a / b : null);
  const pct = (a, b) => (a === null || b === null || b === undefined || b === 0 ? null : r2((a - b) / b * 100));

  // ---------- รวมทุก platform (blended) ----------
  function derive(t) {
    return {
      spend: r2(t.spend), revenue: r2(t.revenue), impressions: t.impressions, clicks: t.clicks, conversions: r2(t.conversions),
      roas: r2(div(t.revenue, t.spend)), cpa: r2(div(t.spend, t.conversions)), ctr: r4(div(t.clicks, t.impressions)),
      cpc: r2(div(t.spend, t.clicks)), cvr: r4(div(t.conversions, t.clicks))
    };
  }
  const zero = () => ({ spend: 0, revenue: 0, impressions: 0, clicks: 0, conversions: 0 });
  const cur = zero(), prev = zero();
  const add = (acc, t) => { if (!t) return; acc.spend += +t.cost || 0; acc.revenue += +t.conversions_value || 0; acc.impressions += +t.impressions || 0; acc.clicks += +t.clicks || 0; acc.conversions += +t.conversions || 0; };
  for (const p of platforms) { add(cur, p.report.totals); add(prev, p.report.totals && p.report.totals.previous); }
  const C = derive(cur), P = derive(prev);
  const first = platforms[0] ? platforms[0].report : {};
  const goal = first.goal || {}, bench = first.benchmarks || {};

  // ---------- Phase 1: gate + primary KPI ----------
  // conversion value ถือว่า "ไม่ได้ตั้ง" ถ้าเป็น 0 หรือเฉลี่ยต่ำกว่า 1 หน่วยเงินต่อ conversion (เช่นทั้งบัญชีมี ฿20)
  const revenueTracked = cur.revenue > 0 && (cur.conversions === 0 || cur.revenue / cur.conversions >= 1);
  const primary = opts.primary_kpi === 'auto' ? (revenueTracked ? 'ROAS' : 'CPA') : opts.primary_kpi;
  const flags = [];
  const flag = (code, severity, message, extra) => flags.push(Object.assign({ code, severity, message }, extra || {}));
  const missing = [];
  if (!(cur.spend > 0)) missing.push('spend');
  if (!(cur.conversions > 0) && !(cur.revenue > 0)) missing.push('conversions_or_revenue');
  const gate = { passed: missing.length === 0, missing, rule: 'ต้องมีค่าใช้จ่าย และ conversion หรือรายได้ (Phase 1 GATE)' };
  if (!platforms.length) flag('NO_DATA', 'critical', 'ไม่มีข้อมูลจาก platform ใดเลย');
  if (missing.includes('spend')) flag('NO_SPEND', 'critical', 'ช่วงนี้ไม่มีค่าใช้จ่าย วิเคราะห์ไม่ได้');
  else if (missing.includes('conversions_or_revenue')) flag('NO_CONVERSION_TRACKING', 'critical', `ใช้ไป ${r2(cur.spend)} แต่ไม่มี conversion และรายได้เลย ต้องตั้ง conversion tracking ก่อน`);
  if (cur.conversions > 0 && !revenueTracked) flag('REVENUE_NOT_TRACKED', 'warn', `มูลค่า conversion รวม ${r2(cur.revenue)} จาก ${r2(cur.conversions)} conversion จึงคิด ROAS ไม่ได้ ใช้ CPA เป็น KPI หลักแทน ควรตั้งค่า conversion value`);
  if (revenueTracked && C.roas !== null && C.roas < 1) flag('ROAS_BELOW_1', 'critical', `ROAS ${C.roas} ต่ำกว่า 1 (ขาดทุนค่าโฆษณา) ควรหยุดตัวที่แย่และย้ายงบก่อนรอบถัดไป`);
  const hasPrev = prev.spend > 0;
  if (!hasPrev) flag('NO_COMPARISON', 'info', 'ไม่มีข้อมูลช่วงก่อนหน้า เทียบได้แค่เป้าในตั้งค่า (ดึงข้อมูลย้อนหลังให้ยาวขึ้นจะเทียบได้)');
  for (const p of platforms) {
    const per = p.report.period || {};
    const daysWith = (p.report.daily || []).length;
    if (per.days && daysWith < per.days) flag('INCOMPLETE_DATA', 'warn', `${p.platform}: มีข้อมูล ${daysWith} จาก ${per.days} วัน`, { platform: p.platform, days_with_data: daysWith, period_days: per.days });
  }
  flag('NO_CREATIVE_DATA', 'info', 'ยังไม่ได้ดึงข้อมูลระดับโฆษณา (creative) จึงวิเคราะห์ระดับแคมเปญและคีย์เวิร์ดแทน');
  if (!goal.target_cpa && primary === 'CPA') flag('NO_TARGET', 'info', 'ยังไม่ได้ตั้ง goal.target_cpa จึงเทียบ CPA กับเป้าไม่ได้');
  if (!goal.target_roas && primary === 'ROAS') flag('NO_TARGET', 'info', 'ยังไม่ได้ตั้ง goal.target_roas จึงเทียบ ROAS กับเป้าไม่ได้');

  // ---------- Phase 2: core metrics ----------
  const DEF = [
    ['spend', 'Total Spend', 'neutral'], ['revenue', 'Revenue (conversion value)', 'up'], ['roas', 'ROAS', 'up'], ['cpa', 'CPA', 'down'],
    ['impressions', 'Impressions', 'up'], ['clicks', 'Clicks', 'up'], ['ctr', 'CTR', 'up'], ['cpc', 'CPC', 'down'],
    ['conversions', 'Conversions', 'up'], ['cvr', 'Conversion Rate', 'up']
  ];
  const HINT = {
    cpa: { worse: 'CPA แย่ลง: ดูคีย์เวิร์ด/คำค้นที่ใช้เงินแต่ไม่มี conversion', better: 'CPA ดีขึ้น: ดูว่าแคมเปญไหนดึงให้ดีขึ้นแล้วขยาย' },
    roas: { worse: 'ROAS แย่ลง: ดูแคมเปญที่ ROAS ต่ำสุดก่อน', better: 'ROAS ดีขึ้น: พิจารณาขยายงบแคมเปญที่ ROAS สูง' },
    ctr: { worse: 'CTR ลดลง: ตรวจข้อความโฆษณาและ match type', better: null },
    cpc: { worse: 'CPC แพงขึ้น: ตรวจการแข่งขันและ bid strategy', better: null },
    cvr: { worse: 'Conversion rate ลดลง: ตรวจหน้า landing page และคำค้นที่ไม่ตรง', better: null },
    conversions: { worse: 'Conversion ลดลง: ดูว่าแคมเปญไหนหายไป', better: null }
  };
  const core = DEF.map(([key, label, better]) => {
    const current = C[key], previous = hasPrev ? P[key] : null;
    const change = previous === null ? null : pct(current, previous);
    let verdict = 'n/a';
    if (change !== null) verdict = Math.abs(change) < opts.flat_pct ? 'flat' : better === 'neutral' ? (change > 0 ? 'increased' : 'decreased') : (change > 0) === (better === 'up') ? 'better' : 'worse';
    const usable = !((key === 'roas' || key === 'revenue') && !revenueTracked);
    const hint = HINT[key] && (verdict === 'worse' || verdict === 'better') ? HINT[key][verdict] : null;
    return { key, label, current, previous, change_pct: change, better, verdict, usable, primary: key === primary.toLowerCase(), action_hint: usable ? hint : null };
  });

  // ---------- platform breakdown ----------
  const breakdown = platforms.map(p => {
    const t = p.report.totals || {};
    const d = derive({ spend: +t.cost || 0, revenue: +t.conversions_value || 0, impressions: +t.impressions || 0, clicks: +t.clicks || 0, conversions: +t.conversions || 0 });
    return { platform: p.platform, spend: d.spend, revenue: d.revenue, roas: revenueTracked ? d.roas : null, cpa: d.cpa, ctr: d.ctr, conversions: d.conversions, share_of_spend: r4(div(d.spend, cur.spend)) };
  });

  // ---------- benchmarks: เป้าในตั้งค่า + ประวัติบัญชี (ไม่มี benchmark อุตสาหกรรม) ----------
  const benchmarks = [];
  if (goal.target_cpa && C.cpa !== null) benchmarks.push({ metric: 'cpa', value: C.cpa, benchmark: goal.target_cpa, source: 'goal.target_cpa', status: C.cpa <= goal.target_cpa ? 'meets' : 'misses', gap_pct: pct(C.cpa, goal.target_cpa) });
  if (goal.target_roas && revenueTracked && C.roas !== null) benchmarks.push({ metric: 'roas', value: C.roas, benchmark: goal.target_roas, source: 'goal.target_roas', status: C.roas >= goal.target_roas ? 'meets' : 'misses', gap_pct: pct(C.roas, goal.target_roas) });
  if (bench.ctr_min && C.ctr !== null) benchmarks.push({ metric: 'ctr', value: C.ctr, benchmark: bench.ctr_min, source: 'kpi.ctr_min', status: C.ctr >= bench.ctr_min ? 'meets' : 'misses', gap_pct: pct(C.ctr, bench.ctr_min) });
  if (hasPrev) for (const k of ['cpa', 'ctr', 'cvr']) if (C[k] !== null && P[k] !== null) benchmarks.push({ metric: k, value: C[k], benchmark: P[k], source: 'account_history.previous_period', status: (k === 'cpa' ? C[k] <= P[k] : C[k] >= P[k]) ? 'meets' : 'misses', gap_pct: pct(C[k], P[k]) });
  const benchmarkNote = 'ไม่มี benchmark อุตสาหกรรมในระบบ จึงเทียบกับเป้าในตั้งค่าและช่วงก่อนหน้าของบัญชีเท่านั้น';

  // ---------- campaigns: ป้ายกำกับตาม KPI หลัก ----------
  const avgCpa = C.cpa, avgRoas = C.roas;
  const LABEL_TH = { star: 'ดาวเด่น', good: 'ผลดี', watch: 'เฝ้าดู', high_cost: 'ต้นทุนสูง', no_conversion: 'ใช้เงินแต่ไม่มี conversion', low_data: 'ข้อมูลน้อย', no_spend: 'ไม่มีค่าใช้จ่าย' };
  const campaigns = [];
  for (const p of platforms) for (const c of p.report.campaigns || []) {
    const spend = +c.cost || 0, conv = +c.conversions || 0, rev = +c.conversions_value || 0;
    const cpa = conv ? r2(spend / conv) : null, roas = spend ? r2(rev / spend) : null;
    let label;
    if (!spend) label = 'no_spend';
    else if (!conv && spend < cur.spend * opts.low_data_share) label = 'low_data';
    else if (!conv) label = 'no_conversion';
    else if (primary === 'ROAS' && avgRoas) label = roas >= avgRoas / opts.star_ratio ? 'star' : roas >= avgRoas / opts.good_ratio ? 'good' : roas <= avgRoas / opts.high_ratio ? 'high_cost' : 'watch';
    else if (avgCpa) label = cpa <= avgCpa * opts.star_ratio ? 'star' : cpa <= avgCpa * opts.good_ratio ? 'good' : cpa >= avgCpa * opts.high_ratio ? 'high_cost' : 'watch';
    else label = 'watch';
    const hint = {
      star: c.search_budget_lost_is > 0.1 ? `เสีย impression share เพราะงบ ${r2(c.search_budget_lost_is * 100)}% ขยายงบได้` : 'ผลดีที่สุด ใช้เป็นต้นแบบ',
      no_conversion: 'ตรวจคำค้น/คีย์เวิร์ด หรือพิจารณาหยุด', high_cost: `${primary} แย่กว่าค่าเฉลี่ยบัญชีมาก ตรวจคีย์เวิร์ดและ bid`, low_data: 'ข้อมูลน้อย รอเก็บเพิ่ม'
    }[label] || null;
    campaigns.push({
      platform: p.platform, id: c.campaign_id, name: c.name, status: c.status, serving_status: c.primary_status || null, bidding_strategy_type: c.bidding_strategy_type || null,
      daily_budget: c.daily_budget, spend: r2(spend), clicks: c.clicks, ctr: c.ctr, conversions: r2(conv), cpa, roas: revenueTracked ? roas : null,
      share_of_spend: r4(div(spend, cur.spend)), share_of_conversions: r4(div(conv, cur.conversions)),
      search_budget_lost_is: c.search_budget_lost_is ?? null, label, label_th: LABEL_TH[label], action_hint: hint
    });
  }
  campaigns.sort((a, b) => b.spend - a.spend);
  const byKpi = (a, b) => primary === 'ROAS' ? (b.roas ?? -1) - (a.roas ?? -1) : (a.cpa ?? Infinity) - (b.cpa ?? Infinity);
  const top = campaigns.filter(c => c.conversions > 0 && (c.label === 'star' || c.label === 'good')).sort(byKpi).slice(0, 3);
  const under = campaigns.filter(c => c.label === 'no_conversion' || c.label === 'high_cost').sort((a, b) => b.spend - a.spend).slice(0, 5);

  // ---------- keywords / search terms (แทน creative จนกว่าจะดึงข้อมูลระดับโฆษณา) ----------
  const kws = [];
  for (const p of platforms) for (const k of p.report.keywords || []) kws.push({ platform: p.platform, id: k.criterion_id, ad_group_id: k.ad_group_id, campaign_id: k.campaign_id, text: k.text, match_type: k.match_type, spend: r2(+k.cost || 0), clicks: k.clicks, conversions: r2(+k.conversions || 0), cpa: k.cpa, roas: revenueTracked && +k.cost ? r2((+k.conversions_value || 0) / +k.cost) : null });
  // "ดีที่สุด" ต้องดีกว่าหรือใกล้ค่าเฉลี่ยบัญชีจริง ไม่ใช่แค่มี conversion
  const goodKw = k => primary === 'ROAS' ? (avgRoas ? k.roas !== null && k.roas >= avgRoas / opts.good_ratio : true) : (avgCpa ? k.cpa !== null && k.cpa <= avgCpa * opts.good_ratio : true);
  const topKw = kws.filter(k => k.conversions > 0 && goodKw(k)).sort((a, b) => primary === 'ROAS' ? (b.roas ?? -1) - (a.roas ?? -1) : (a.cpa ?? Infinity) - (b.cpa ?? Infinity) || b.conversions - a.conversions).slice(0, 5);
  const wasteKw = kws.filter(k => k.conversions === 0 && k.spend > 0).sort((a, b) => b.spend - a.spend).slice(0, 10);
  const wasteSt = [];
  for (const p of platforms) for (const s of p.report.wasted_search_terms || []) wasteSt.push({ platform: p.platform, search_term: s.search_term, ad_group_id: s.ad_group_id, campaign_id: s.campaign_id, spend: s.cost, clicks: s.clicks });
  const sum = (a, f) => r2(a.reduce((x, y) => x + (+y[f] || 0), 0));

  // ---------- สิ่งที่ขั้น AI ใช้เขียน executive summary (ข้อเท็จจริงล้วน) ----------
  const biggestWin = top[0] ? { type: 'campaign', id: top[0].id, name: top[0].name, cpa: top[0].cpa, roas: top[0].roas, share_of_conversions: top[0].share_of_conversions } : null;
  const concern = under[0] ? { type: 'campaign', id: under[0].id, name: under[0].name, spend: under[0].spend, conversions: under[0].conversions, label: under[0].label }
    : wasteSt.length ? { type: 'search_terms', count: wasteSt.length, spend: sum(wasteSt, 'spend') } : null;

  const status = !gate.passed ? 'blocked' : flags.some(f => f.severity === 'critical') ? 'critical' : flags.some(f => f.severity === 'warn') ? 'warn' : 'ok';
  return {
    skill: SKILL.name, skill_version: SKILL.version, engine: SKILL.engine,
    status, primary_kpi: primary, revenue_tracked: revenueTracked,
    customer_id: first.account ? String(first.account.customer_id || '').replace(/-/g, '') : (input.customer_id || null),
    account: first.account || null,
    platforms: platforms.map(p => p.platform),
    period: first.period || null, compare: first.compare || null,
    gate, flags,
    core_metrics: core,
    platform_breakdown: breakdown,
    benchmarks, benchmark_note: benchmarkNote,
    campaigns, active_campaigns: campaigns.filter(c => c.status === 'ENABLED' && c.spend > 0).length,
    performers: { top, under, basis: primary },
    keywords: { top: topKw, wasted: wasteKw, wasted_spend: sum(wasteKw, 'spend') },
    search_terms: { wasted: wasteSt.slice(0, 10), wasted_count: wasteSt.length, wasted_spend: sum(wasteSt, 'spend') },
    facts: { biggest_win: biggestWin, biggest_concern: concern },
    // Phase 3–4: ให้ขั้น AI เติม (ยังไม่ทำในขั้นนี้)
    recommendations: [], executive_summary: null, next_step: 'ai_suggestion'
  };
}

if (typeof module !== 'undefined') module.exports = { analyzeAdPerformance };
