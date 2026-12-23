// W3 Weekly AI — โค้ดส่วนที่ไม่ใช้ AI (ใช้ใน Code node ของ W3 และทดสอบด้วย workflows-2.1/test-workflows.js)
//   buildAiInput(report, compare, cfg)       → ข้อมูลย่อที่ส่งให้ AI + ดัชนีไว้ตรวจ
//   checkProposals(input, proposals, reviews, cfg) → การ์ดที่ส่งได้ / ทิ้ง (คะแนนต่ำ) / ปฏิเสธ (ผิดกฎ) พร้อมเหตุผล
// หลักการ: AI เสนอได้แค่ "จะทำอะไรกับอะไร" ค่าเดิม (before) และตัวเลขทั้งหมดมาจากข้อมูลจริง ไม่เชื่อตัวเลขจาก AI
// คะแนน ≥ star_score = การ์ด ⭐ แนะนำ · ≥ min_score = การ์ดปกติ · ต่ำกว่า = ไม่ส่งการ์ด (ทุกใบยังต้องกดอนุมัติ ไม่มีการปรับเอง)
'use strict';

// ทุกระดับ: แคมเปญ (งบ / หยุด) · กลุ่มโฆษณา (หยุด) · คีย์เวิร์ด (หยุด / คำเชิงลบ) · โฆษณา (หยุด)
// ไม่ให้ AI เสนอหยุดทั้งแคมเปญ (ตกลง 2026-12-18) · โค้ดตรวจ pause_campaign ยังเก็บไว้ถ้าจะเปิดคืน: ใส่กลับในรายการนี้
// add_keywords = เพิ่มคำค้นที่ได้ลูกค้าดีเป็นคีย์เวิร์ด PHRASE · set_keyword_bid = เฉพาะแคมเปญ Manual CPC (ตกลง 2026-12-18)
const ALLOWED_TYPES = ['set_campaign_budget', 'pause_ad_group', 'add_keywords', 'set_keyword_bid', 'pause_keyword', 'add_negative_keywords', 'pause_ad'];
const LEVEL_OF = { set_campaign_budget: 'campaign', pause_campaign: 'campaign', pause_ad_group: 'ad_group', add_keywords: 'keyword', set_keyword_bid: 'keyword', pause_keyword: 'keyword', add_negative_keywords: 'keyword', pause_ad: 'ad' };
const r2 = v => (v === null || v === undefined || !isFinite(v) ? null : Math.round(Number(v) * 100) / 100);
const isId = v => /^\d+$/.test(String(v ?? ''));
const DEFAULTS = { max_change_pct: 30, big_change_pct: 20, min_clicks: 30, star_score: 80, min_score: 50, max_negatives: 10, max_cards: 10, top_campaigns: 20, top_keywords: 40, top_terms: 30, top_ad_groups: 40, top_ads: 40, top_good_terms: 30, max_new_keywords: 5, min_new_kw_conv: 2 };

// ---------- ธีมของกลุ่มโฆษณา (กฎ 2026-12-18): คีย์เวิร์ดใหม่ต้องเข้ากลุ่มที่ธีมตรงเท่านั้น ----------
// ธีม = คำจากชื่อกลุ่ม + คำที่ซ้ำในคีย์เวิร์ดเดิมของกลุ่ม (ตัดคำทั่วไปอย่าง พูลวิลล่า / pool villa ออก) · เทียบแบบไม่สนเว้นวรรค ("บาง แสน" = "บางแสน")
const GENERIC = new Set(['พูลวิลล่า', 'พูล', 'วิลล่า', 'บ้านพัก', 'บ้าน', 'ที่พัก', 'บ้านพักพูลวิลล่า', 'บ้านพูลวิลล่า', 'pool', 'villa', 'villas', 'poolvilla', 'thailand', 'ไทย', 'focus', 'bpv', 'eng', 'the', 'and', 'with', 'in']);
// ชื่อสถานที่ไทย/อังกฤษที่หมายถึงที่เดียวกัน + สถานที่ที่ยังไม่มีกลุ่ม (คำค้นที่มีแค่สถานที่เหล่านี้ห้ามเข้ากลุ่ม Category / Focus)
const PLACE_ALIASES = [['พัทยา', 'pattaya'], ['บางแสน', 'bangsaen'], ['สัตหีบ', 'sattahip'], ['ชลบุรี', 'chonburi'], ['ระยอง', 'rayong'], ['หัวหิน', 'huahin'], ['จอมเทียน', 'jomtien'], ['บางเสร่'], ['ศรีราชา', 'sriracha'], ['เขาใหญ่', 'khaoyai'], ['นาเกลือ'], ['พระตำหนัก']];
const normText = t => String(t || '').toLowerCase().replace(/\s+/g, '');
const KNOWN_PLACES = new Set(PLACE_ALIASES.flat().map(normText));
const tokensOf = t => String(t || '').toLowerCase().replace(/[_\-|/(),.+]+/g, ' ').split(/\s+/).filter(x => x.length > 1 && !GENERIC.has(x) && !/^\d+$/.test(x));
function groupThemes(report) {
  const campName = new Map((report.campaigns || []).map(c => [String(c.campaign_id), c.name || '']));
  const groups = (report.ad_groups || []).map(g => ({ ad_group_id: String(g.ad_group_id), campaign_id: String(g.campaign_id), name: g.name, campaign_name: campName.get(String(g.campaign_id)) || g.campaign_name || '', kws: [] }));
  const byId = new Map(groups.map(g => [g.ad_group_id, g]));
  for (const k of report.keywords || []) byId.get(String(k.ad_group_id))?.kws.push(k.text);
  const df = new Map();
  for (const g of groups) for (const t of new Set(g.kws.flatMap(tokensOf))) df.set(t, (df.get(t) || 0) + 1);
  for (const g of groups) {
    const cnt = new Map();
    for (const k of g.kws) for (const t of new Set(tokensOf(k))) cnt.set(t, (cnt.get(t) || 0) + 1);
    const fromData = [...cnt].filter(([t, c]) => c / g.kws.length >= (g.kws.length >= 3 ? 0.2 : 0.5) && (df.get(t) || 0) <= Math.max(2, groups.length * 0.35)).map(([t]) => t);
    g.theme = [...new Set([...tokensOf(g.name), ...fromData].map(normText))].filter(Boolean);
    // กลุ่มสถานที่ = อยู่ในแคมเปญชื่อ Location หรือชื่อกลุ่มคือชื่อสถานที่ตรงตัว (เช่น "พัทยา" · "Focus BPV Bangsaen" ไม่นับ)
    g.is_location = /location/i.test(g.campaign_name) || KNOWN_PLACES.has(normText(g.name));
    g.is_eng = /_eng\b|english/i.test(g.name);
  }
  // คำสถานที่ = ธีมของกลุ่มในแคมเปญ Location + ชื่ออังกฤษ/ไทยของที่เดียวกัน + สถานที่อื่นที่รู้จัก
  // กลุ่ม Location ได้ธีมเพิ่มเป็นชื่ออีกภาษา (พัทยา ↔ pattaya) · กลุ่มอื่นนับเฉพาะธีมที่ไม่ใช่สถานที่ (ราคาถูก / ติดทะเล / ชื่อที่พัก)
  const placeWords = new Set(KNOWN_PLACES);
  for (const g of groups.filter(x => x.is_location)) {
    for (const a of PLACE_ALIASES.filter(a => a.some(w => g.theme.includes(normText(w))))) for (const w of a) if (!g.theme.includes(normText(w))) g.theme.push(normText(w));
    for (const w of g.theme) placeWords.add(w);
  }
  for (const g of groups) g.intent = g.is_location ? g.theme : g.theme.filter(x => !placeWords.has(x));
  return groups;
}
// คำไทยเทียบแบบมีอยู่ในข้อความ (ไม่สนเว้นวรรค) · คำอังกฤษต้องตรงทั้งคำ ("me" ไม่ไปตรงกับ "home")
const hasTok = (term, tok) => /^[a-z0-9]+$/.test(tok)
  ? (tok.length >= 3 && new RegExp(`(^|[^a-z0-9])${tok}([^a-z0-9]|$)`).test(String(term).toLowerCase())) || (tok.length >= 6 && normText(term).includes(tok))
  : normText(term).includes(tok);
// กลุ่มที่เหมาะกับคำค้น: มีคำเจตนา (ราคาถูก, ติดทะเล, ชื่อที่พัก ...) → กลุ่มนั้น · มีแค่ชื่อสถานที่ → กลุ่มสถานที่ในแคมเปญ Location · ไม่ตรงอะไรเลย → null
// ธีมตรงเท่ากัน: คำค้นภาษาอังกฤษไปกลุ่ม _ENG, ภาษาไทยไปกลุ่มไทย
function fitGroup(term, groups) {
  const thai = /[\u0E00-\u0E7F]/.test(String(term));
  const best = list => list.map(g => ({ g, hit: g.intent.filter(x => hasTok(term, x)).length + (g.is_eng !== thai ? 0.5 : 0) }))
    .filter(x => x.hit >= 1).sort((a, b) => b.hit - a.hit)[0]?.g || null;
  return best(groups.filter(g => !g.is_location)) || best(groups.filter(g => g.is_location));
}

function buildAiInput(report, compare, cfg = {}) {
  const C = { ...DEFAULTS, ...cfg };
  // ค่าเฉลี่ยต่อวันของ 7 วันก่อนวันล่าสุด (จาก /compare) ไว้ดูว่าช่วงหลังดีขึ้นหรือแย่ลงจากภาพ 28 วัน
  const w7 = new Map((compare?.campaigns || []).map(x => [String(x.campaign_id), (x.windows || []).find(w => w.days === 7)]));
  const last7 = id => { const w = w7.get(String(id)); return w && w.avg && w.avg.days_with_data ? { cost: r2(w.avg.cost), conversions: r2(w.avg.conversions), cpa: r2(w.avg.cpa), days_with_data: w.avg.days_with_data } : null; };
  const campaigns = (report.campaigns || []).filter(c => c.status !== 'REMOVED').slice(0, C.top_campaigns).map(c => ({
    campaign_id: String(c.campaign_id), name: c.name, status: c.status, channel_type: c.channel_type || null, bidding: c.bidding_strategy_type || null,
    daily_budget: r2(c.daily_budget), cost: r2(c.cost), clicks: c.clicks, conversions: r2(c.conversions), cpa: r2(c.cpa),
    ctr_pct: c.ctr === null || c.ctr === undefined ? null : r2(c.ctr * 100),
    budget_lost_is_pct: c.search_budget_lost_is === null || c.search_budget_lost_is === undefined ? null : r2(c.search_budget_lost_is * 100),
    shared_budget: !!c.budget_shared, has_budget_resource: !!c.budget_resource,
    last_7d_avg_per_day: last7(c.campaign_id)
  }));
  const enabledAg = {}, enabledAds = {};
  for (const g of report.ad_groups || []) if (String(g.status || 'ENABLED') === 'ENABLED') enabledAg[g.campaign_id] = (enabledAg[g.campaign_id] || 0) + 1;
  for (const a of report.ads || []) if (String(a.status || 'ENABLED') === 'ENABLED') enabledAds[a.ad_group_id] = (enabledAds[a.ad_group_id] || 0) + 1;
  for (const c of campaigns) c.enabled_ad_groups = enabledAg[c.campaign_id] || 0;
  const ctrPct = v => v === null || v === undefined ? null : r2(v * 100);
  const themes = groupThemes(report);
  const ad_groups = (report.ad_groups || []).filter(g => String(g.status || 'ENABLED') === 'ENABLED').slice(0, C.top_ad_groups).map(g => ({
    ad_group_id: String(g.ad_group_id), campaign_id: String(g.campaign_id), name: g.name, cost: r2(g.cost), clicks: g.clicks, conversions: r2(g.conversions), cpa: r2(g.cpa), ctr_pct: ctrPct(g.ctr),
    enabled_ads: enabledAds[g.ad_group_id] || 0, theme: (themes.find(x => x.ad_group_id === String(g.ad_group_id)) || {}).theme || []
  }));
  const ads = (report.ads || []).filter(a => String(a.status || 'ENABLED') === 'ENABLED').slice(0, C.top_ads).map(a => ({
    ad_id: String(a.ad_id), ad_group_id: String(a.ad_group_id), campaign_id: a.campaign_id ? String(a.campaign_id) : null, name: a.name, cost: r2(a.cost), clicks: a.clicks, conversions: r2(a.conversions), cpa: r2(a.cpa), ctr_pct: ctrPct(a.ctr)
  }));
  const keywords = (report.keywords || []).filter(k => String(k.status || 'ENABLED') === 'ENABLED').slice(0, C.top_keywords).map(k => ({
    criterion_id: String(k.criterion_id), ad_group_id: String(k.ad_group_id), campaign_id: k.campaign_id ? String(k.campaign_id) : null,
    text: k.text, match_type: k.match_type, cost: r2(k.cost), clicks: k.clicks, conversions: r2(k.conversions), cpa: r2(k.cpa), cpc: r2(k.cpc), cpc_bid: k.cpc_bid === null || k.cpc_bid === undefined ? null : r2(k.cpc_bid)
  }));
  // คำค้นที่ได้ลูกค้า ≥ min_new_kw_conv ราย → จัดเข้ากลุ่มที่ธีมตรง (ไม่ใช่กลุ่มที่บังเอิญจับได้) · CPA ไม่แพงกว่าแคมเปญปลายทาง
  // เป็นคีย์เวิร์ดอยู่แล้วในกลุ่มไหนก็ตาม → ไม่เสนอ · ไม่มีกลุ่มที่ธีมตรง → unplaced_terms (ใส่ในบทสรุป ให้คนตัดสินใจสร้างกลุ่มใหม่)
  const campCpa = new Map((report.campaigns || []).map(c => [String(c.campaign_id), c.cpa]));
  const allKw = new Set((report.keywords || []).map(k => normText(k.text)));
  const agg = new Map();
  for (const t of report.search_terms || []) {
    const k = normText(t.search_term), a = agg.get(k) || { search_term: t.search_term, cost: 0, clicks: 0, conversions: 0, from: new Set() };
    a.cost += Number(t.cost) || 0; a.clicks += Number(t.clicks) || 0; a.conversions += Number(t.conversions) || 0;
    if (t.ad_group_id) a.from.add(String(t.ad_group_id));
    agg.set(k, a);
  }
  const converting_terms = [], unplaced_terms = [];
  for (const [k, a] of agg) {
    if (a.conversions < C.min_new_kw_conv || allKw.has(k)) continue;
    const row = { search_term: a.search_term, cost: r2(a.cost), clicks: a.clicks, conversions: r2(a.conversions), cpa: r2(a.cost / a.conversions) };
    const g = fitGroup(a.search_term, themes);
    if (!g) { unplaced_terms.push(row); continue; }
    if (campCpa.get(g.campaign_id) > 0 && row.cpa > campCpa.get(g.campaign_id)) continue;
    converting_terms.push({ ...row, campaign_id: g.campaign_id, ad_group_id: g.ad_group_id, ad_group_name: g.name, came_from_ad_groups: [...a.from] });
  }
  converting_terms.sort((a, b) => b.conversions - a.conversions).splice(C.top_good_terms);
  unplaced_terms.sort((a, b) => b.conversions - a.conversions).splice(10);
  const search_terms = (report.wasted_search_terms || []).slice(0, C.top_terms).map(t => ({
    search_term: t.search_term, campaign_id: t.campaign_id ? String(t.campaign_id) : null, ad_group_id: t.ad_group_id ? String(t.ad_group_id) : null,
    cost: r2(t.cost), clicks: t.clicks, conversions: r2(t.conversions)
  }));
  const trend = compare && compare.date ? {
    date: compare.date,
    today: { cost: r2(compare.totals.cost), conversions: r2(compare.totals.conversions), cpa: r2(compare.totals.cpa) },
    change_pct: Object.fromEntries((compare.windows || []).map(w => [`avg_${w.days}d`, { cost: w.change_pct.cost, conversions: w.change_pct.conversions, cpa: w.change_pct.cpa }])),
    alerts: (compare.alerts || []).slice(0, 8).map(a => a.message)
  } : null;
  const t = report.totals || {};
  const ai_input = {
    period: report.period, totals: { cost: r2(t.cost), clicks: t.clicks, conversions: r2(t.conversions), cpa: r2(t.cpa),
      change_vs_previous_pct: t.change_pct ? { cost: r2(t.change_pct.cost), conversions: r2(t.change_pct.conversions), cpa: r2(t.change_pct.cpa) } : null },
    campaigns, ad_groups, keywords, ads, search_terms, converting_terms, unplaced_terms, trend,
    rules: { allowed_types: ALLOWED_TYPES, max_change_pct: C.max_change_pct, max_negatives_per_card: C.max_negatives, currency: 'THB' }
  };
  const skip_reason = !campaigns.length ? 'ไม่มีข้อมูลแคมเปญในช่วงนี้ (รัน W1 Sync ก่อน)' : null;
  // resource ของงบไม่ส่งให้ AI (ไม่จำเป็นต่อการตัดสินใจ) แต่เก็บไว้สร้างคำสั่งตรวจกับ Google
  const budget_resources = Object.fromEntries((report.campaigns || []).filter(c => c.budget_resource).map(c => [String(c.campaign_id), c.budget_resource]));
  return { ai_input, budget_resources, skip_reason, customer_id: report.account?.customer_id ? String(report.account.customer_id).replace(/-/g, '') : null };
}

// ตัวเลขทุกตัวในเหตุผลต้องมาจากข้อมูล (กฎเหล็กข้อ 6) · ยอมให้ปัดเศษ 0–2 ตำแหน่ง และจำนวนเต็มเล็ก ≤ 31 (เช่น 7 วัน, 3 คำ)
function numbersIn(text) {
  return (String(text).match(/\d[\d,]*(?:\.\d+)?/g) || []).map(s => Number(s.replace(/,/g, ''))).filter(n => isFinite(n));
}
function allowedNumbers(values) {
  const set = new Set();
  for (const v of values) {
    if (v === null || v === undefined || !isFinite(v)) continue;
    const n = Math.abs(Number(v));
    for (const d of [0, 1, 2]) set.add(Math.round(n * 10 ** d) / 10 ** d);
  }
  return set;
}
const numberOk = (n, set) => (Number.isInteger(n) && n <= 31) || set.has(n) || set.has(Math.round(n)) || set.has(Math.round(n * 10) / 10);

// แหล่งอ้างอิงที่ AI เลือกได้ (references[].source) · ค่าจริงโค้ดเติมจากข้อมูลเอง AI ใส่ตัวเลขเองไม่ได้
// [label, หน่วย, (ctx) => ค่า] · ctx = { c: แคมเปญ, k: คีย์เวิร์ด, terms: คำค้นที่เลือก, t: ทั้งบัญชี, days }
// [label, หน่วย, (ctx) => ค่า, ช่วง] · ช่วง: period = "ใน N วัน", last7 = "เฉลี่ยต่อวัน ช่วง 7 วันล่าสุด", prev = "เทียบ N วันก่อนหน้า", now = ค่าปัจจุบัน
// ประโยคที่แสดง = label + ค่า + ช่วง เช่น "ค่าใช้จ่ายคีย์เวิร์ด 338.91 บาท ใน 30 วัน"
const REF_SOURCES = {
  'campaign.cost': ['ค่าใช้จ่ายแคมเปญ', 'baht', x => x.c.cost, 'period'],
  'campaign.clicks': ['แคมเปญถูกคลิก', 'times', x => x.c.clicks, 'period'],
  'campaign.conversions': ['แคมเปญได้ลูกค้า (conversion)', 'n2', x => x.c.conversions, 'period'],
  'campaign.cpa': ['ต้นทุนต่อลูกค้า (CPA) ของแคมเปญ', 'baht', x => x.c.cpa, 'period'],
  'campaign.ctr_pct': ['อัตราคนเห็นแล้วกด (CTR) ของแคมเปญ', 'pct', x => x.c.ctr_pct, 'period'],
  'campaign.daily_budget': ['งบรายวันของแคมเปญตอนนี้', 'baht', x => x.c.daily_budget, 'now'],
  'campaign.budget_lost_is_pct': ['โฆษณาไม่ได้แสดงเพราะงบรายวันหมด', 'pct', x => x.c.budget_lost_is_pct, 'period'],
  'campaign.last_7d.cost': ['ค่าใช้จ่ายแคมเปญ', 'baht', x => x.c.last_7d_avg_per_day?.cost, 'last7'],
  'campaign.last_7d.conversions': ['แคมเปญได้ลูกค้า (conversion)', 'n2', x => x.c.last_7d_avg_per_day?.conversions, 'last7'],
  'campaign.last_7d.cpa': ['ต้นทุนต่อลูกค้า (CPA) ของแคมเปญ', 'baht', x => x.c.last_7d_avg_per_day?.cpa, 'last7cpa'],
  'account.cost': ['ค่าใช้จ่ายทั้งบัญชี', 'baht', x => x.t.cost, 'period'],
  'account.conversions': ['ทั้งบัญชีได้ลูกค้า (conversion)', 'n2', x => x.t.conversions, 'period'],
  'account.cpa': ['ต้นทุนต่อลูกค้า (CPA) เฉลี่ยทั้งบัญชี', 'baht', x => x.t.cpa, 'period'],
  'account.change.cpa': ['CPA ทั้งบัญชีเปลี่ยนไป', 'chg', x => x.t.change_vs_previous_pct?.cpa, 'prev'],
  'account.change.conversions': ['ลูกค้าทั้งบัญชีเปลี่ยนไป', 'chg', x => x.t.change_vs_previous_pct?.conversions, 'prev'],
  'keyword.cost': ['ค่าใช้จ่ายคีย์เวิร์ด', 'baht', x => x.k?.cost, 'period'],
  'keyword.clicks': ['คีย์เวิร์ดถูกคลิก', 'times', x => x.k?.clicks, 'period'],
  'keyword.conversions': ['คีย์เวิร์ดได้ลูกค้า (conversion)', 'n2', x => x.k?.conversions, 'period'],
  'keyword.cpa': ['ต้นทุนต่อลูกค้า (CPA) ของคีย์เวิร์ด', 'baht', x => x.k?.cpa, 'period'],
  'ad_group.cost': ['ค่าใช้จ่ายกลุ่มโฆษณา', 'baht', x => x.g?.cost, 'period'],
  'ad_group.clicks': ['กลุ่มโฆษณาถูกคลิก', 'times', x => x.g?.clicks, 'period'],
  'ad_group.conversions': ['กลุ่มโฆษณาได้ลูกค้า (conversion)', 'n2', x => x.g?.conversions, 'period'],
  'ad_group.cpa': ['ต้นทุนต่อลูกค้า (CPA) ของกลุ่มโฆษณา', 'baht', x => x.g?.cpa, 'period'],
  'ad_group.ctr_pct': ['อัตราคนเห็นแล้วกด (CTR) ของกลุ่มโฆษณา', 'pct', x => x.g?.ctr_pct, 'period'],
  'ad.cost': ['ค่าใช้จ่ายโฆษณาชิ้นนี้', 'baht', x => x.a?.cost, 'period'],
  'ad.clicks': ['โฆษณาชิ้นนี้ถูกคลิก', 'times', x => x.a?.clicks, 'period'],
  'ad.conversions': ['โฆษณาชิ้นนี้ได้ลูกค้า (conversion)', 'n2', x => x.a?.conversions, 'period'],
  'ad.cpa': ['ต้นทุนต่อลูกค้า (CPA) ของโฆษณาชิ้นนี้', 'baht', x => x.a?.cpa, 'period'],
  'ad.ctr_pct': ['อัตราคนเห็นแล้วกด (CTR) ของโฆษณาชิ้นนี้', 'pct', x => x.a?.ctr_pct, 'period'],
  'keyword.cpc': ['ค่าคลิกเฉลี่ยของคีย์เวิร์ด', 'baht', x => x.k?.cpc, 'period'],
  'keyword.cpc_bid': ['ราคาประมูลต่อคลิกของคีย์เวิร์ดตอนนี้', 'baht', x => x.k?.cpc_bid, 'now'],
  'new_keywords.cost': ['คำค้นที่จะเพิ่มเป็นคีย์เวิร์ดใช้เงินรวม', 'baht', x => x.newTerms && x.newTerms.reduce((s, t) => s + (t.cost || 0), 0), 'period'],
  'new_keywords.clicks': ['คำค้นที่จะเพิ่มถูกคลิกรวม', 'times', x => x.newTerms && x.newTerms.reduce((s, t) => s + (t.clicks || 0), 0), 'period'],
  'new_keywords.conversions': ['คำค้นที่จะเพิ่มได้ลูกค้ารวม', 'n2', x => x.newTerms && x.newTerms.reduce((s, t) => s + (t.conversions || 0), 0), 'period'],
  'new_keywords.cpa': ['ต้นทุนต่อลูกค้าของคำค้นที่จะเพิ่ม', 'baht', x => { if (!x.newTerms) return null; const cost = x.newTerms.reduce((s, t) => s + (t.cost || 0), 0), conv = x.newTerms.reduce((s, t) => s + (t.conversions || 0), 0); return conv ? cost / conv : null; }, 'period'],
  'search_terms.cost': ['คำค้นที่จะกันใช้เงินรวม', 'baht', x => x.terms && x.terms.reduce((s, t) => s + (t.cost || 0), 0), 'period'],
  'search_terms.clicks': ['คำค้นที่จะกันถูกคลิกรวม', 'times', x => x.terms && x.terms.reduce((s, t) => s + (t.clicks || 0), 0), 'period'],
  'search_terms.conversions': ['คำค้นที่จะกันได้ลูกค้ารวม', 'n2', x => x.terms && x.terms.reduce((s, t) => s + (t.conversions || 0), 0), 'period']
};
const PERIOD_TH = { period: 'ใน {d} วัน', last7: 'ต่อวัน (เฉลี่ย 7 วันล่าสุด)', last7cpa: 'ช่วง 7 วันล่าสุด', prev: 'เทียบกับ {d} วันก่อนหน้า', now: '' };
const fmtRef = (unit, v) => {
  const n = Number(v);
  if (unit === 'baht') return '฿' + n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (unit === 'pct') return r2(n) + '%';
  if (unit === 'chg') return (n > 0 ? '+' : '') + r2(n) + '%';
  if (unit === 'times1') return n.toLocaleString('en-US', { maximumFractionDigits: 1 }) + ' ครั้ง';
  if (unit === 'times') return n.toLocaleString('en-US', { maximumFractionDigits: 0 }) + ' ครั้ง';
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
};
function resolveRefs(list, ctx, sources = REF_SOURCES) {
  const out = [], seen = new Set();
  for (const r of Array.isArray(list) ? list : []) {
    const src = String(typeof r === 'string' ? r : r?.source || '');
    const def = sources[src];
    if (!def || seen.has(src)) continue;
    const v = def[2](ctx);
    if (v === null || v === undefined || !isFinite(v)) continue;
    seen.add(src);
    const text = fmtRef(def[1], v), period_th = PERIOD_TH[def[3]].replace('{d}', ctx.days);
    out.push({ source: src, label: def[0], value: r2(v), text, period_th, sentence: [def[0], text, period_th].filter(Boolean).join(' ') });
  }
  return out;
}
const periodDays = p => p && p.from && p.to ? Math.round((Date.parse(p.to) - Date.parse(p.from)) / 864e5) + 1 : '?';

// ---------- ด่านสุดท้ายที่ Google (W3) และ Meta (W8) ใช้ร่วมกัน ----------
// ตรวจเหตุผล/อ้างอิง/ตัวเลข → ผล Reviewer → คะแนน → การ์ด · คืน { error } (ตีกลับ) หรือ { card }
// extra = [[คะแนนที่หัก, เหตุผล]] ของแต่ละแพลตฟอร์ม · base = field ประจำแพลตฟอร์ม (type, level, platform, customer_id)
// ชื่อแคมเปญ/ชุด/โฆษณามักมีตัวเลข (เช่น "หญิง 25-44 2026") ตัดชื่อออกก่อนตรวจตัวเลข ไม่งั้นข้อเสนอที่ถูกต้องจะโดนตีกลับ
// ชื่อที่เป็นตัวเลขล้วนไม่ตัด (กันใช้ชื่อเป็นทางลัดผ่านการตรวจ)
function dropNames(text, names) {
  return names.filter(n => typeof n === 'string' && n.length >= 4 && /[^\d\s.,%-]/.test(n)).sort((a, b) => b.length - a.length).reduce((t, n) => t.split(n).join(' '), text);
}
function finishCard({ p, card, names = [], refs, nums, review, changePct = 0, clicks = 0, extra = [], risk, base, period, C }) {
  const reason = String(p.reason_th || '').trim(), plan = String(p.plan_th || '').trim(), followUp = String(p.follow_up_th || '').trim();
  if (plan.length < 10) return { error: 'ไม่มีแผน (plan_th) ภาษาไทย' };
  if (reason.length < 10) return { error: 'ไม่มีเหตุผลภาษาไทย' };
  if (!refs.length) return { error: 'ไม่มีข้อมูลอ้างอิง (references) ที่ใช้ได้' };
  const allowed = allowedNumbers([...nums, ...refs.map(r => r.value)]);
  const bad = numbersIn(dropNames([plan, reason, followUp].join(' '), [card.campaign_name, card.ad_group_name, card.target_name, ...names])).filter(n => !numberOk(n, allowed));
  if (bad.length) return { error: 'ตัวเลขในแผน/เหตุผลไม่อยู่ในข้อมูล: ' + bad.join(', ') };
  if (!review) return { error: 'Reviewer ไม่ได้ตรวจข้อนี้' };
  if (review.pass !== true) return { error: 'Reviewer ไม่ผ่าน: ' + String(review.comment_th || '').slice(0, 200) };
  let score = Math.max(0, Math.min(100, Math.round(Number(review.score) || 0)));
  const penalties = [];
  if (clicks < C.min_clicks) { score -= 30; penalties.push(`ข้อมูลน้อย (คลิก ${clicks} < ${C.min_clicks})`); }
  if (changePct > C.big_change_pct) { score -= 20; penalties.push(`เปลี่ยนแรง ${changePct}%`); }
  for (const [points, why] of extra) { score -= points; penalties.push(why); }
  score = Math.max(0, score);
  const tier = score >= C.star_score ? 'star' : score >= C.min_score ? 'normal' : 'discard';
  return { card: { ...card, ...base, source: 'ai', risk, score, tier, score_penalties: penalties,
    plan, reason: (tier === 'star' ? '⭐ แนะนำ · ' : '') + reason + ` (คะแนน ${score})`, follow_up: followUp || null,
    references: refs,
    // evidence = ชิปในการ์ด: ข้อมูลอ้างอิง (ค่าจริงจากข้อมูล) ก่อน แล้วคะแนน / Reviewer / ช่วงข้อมูล
    evidence: [...refs.map(r => ({ label: r.label + (r.period_th ? ' ' + r.period_th : ''), value: r.text })), { label: 'คะแนน', value: String(score) }, { label: 'Reviewer', value: String(review.comment_th || '').slice(0, 200) }, { label: 'ช่วงข้อมูล', value: `${period?.from || '?'} ถึง ${period?.to || '?'}` }] } };
}
// เรียงคะแนน แล้วตัดที่เกินจำนวนการ์ดต่อรอบ
function rankCards(list, C) {
  const cards = list.filter(x => x.tier !== 'discard').sort((a, b) => b.score - a.score), discarded = list.filter(x => x.tier === 'discard');
  const overflow = cards.splice(C.max_cards);
  discarded.push(...overflow.map(x => ({ ...x, tier: 'discard', discard_reason: `เกินจำนวนการ์ดสูงสุด ${C.max_cards} ใบต่อรอบ` })));
  return { cards, discarded };
}

function checkProposals(input, proposals, reviews, cfg = {}) {
  const C = { ...DEFAULTS, ...cfg };
  const data = input.ai_input;
  const cid = String(input.customer_id || '').replace(/-/g, '');
  const camp = new Map(data.campaigns.map(c => [c.campaign_id, c]));
  const kw = new Map(data.keywords.map(k => [k.ad_group_id + '~' + k.criterion_id, k]));
  const agMap = new Map((data.ad_groups || []).map(g => [g.ad_group_id, g]));
  const adMap = new Map((data.ads || []).map(a => [a.ad_group_id + '~' + a.ad_id, a]));
  const enabledCampaigns = data.campaigns.filter(c => String(c.status || 'ENABLED') === 'ENABLED').length;
  const reviewOf = new Map((reviews || []).map(r => [Number(r.index), r]));
  const t = data.totals || {}, days = periodDays(data.period);
  const tc = t.change_vs_previous_pct || {};
  const tr = data.trend || {};
  const accountNums = [t.cost, t.clicks, t.conversions, t.cpa, tc.cost, tc.conversions, tc.cpa, tr.today?.cost, tr.today?.conversions, tr.today?.cpa,
    ...Object.values(tr.change_pct || {}).flatMap(o => [o.cost, o.conversions, o.cpa])];
  const found = [], rejected = [], seen = new Set();

  (proposals || []).forEach((p, index) => {
    const reject = why => rejected.push({ index, type: p && p.type, reason: why });
    if (!p || typeof p !== 'object') return reject('ไม่ใช่ object');
    if (!ALLOWED_TYPES.includes(p.type)) return reject(`ชนิด ${p.type} ไม่อยู่ในรายการที่อนุญาต`);
    const reason = String(p.reason_th || '').trim();
    const plan = String(p.plan_th || '').trim();
    if (plan.length < 10) return reject('ไม่มีแผน (plan_th) ภาษาไทย');
    if (reason.length < 10) return reject('ไม่มีเหตุผลภาษาไทย');
    const c = camp.get(String(p.campaign_id || ''));
    if (!c) return reject(`ไม่พบแคมเปญ ${p.campaign_id} ในข้อมูล`);

    const l7 = c.last_7d_avg_per_day || {};
    let card, target, k = null, terms = null, newTerms = null, g = null, ad = null, changePct = 0, nums = [...accountNums, c.cost, c.clicks, c.conversions, c.cpa, c.daily_budget, c.ctr_pct, c.budget_lost_is_pct, l7.cost, l7.conversions, l7.cpa];
    if (p.type === 'set_campaign_budget') {
      if (!c.has_budget_resource) return reject('ไม่มี resource ของงบแคมเปญ (รัน W1 Sync รุ่น 2.1 ก่อน)');
      if (c.shared_budget) return reject('งบนี้ใช้ร่วมหลายแคมเปญ ไม่เสนอให้');
      const before = Number(c.daily_budget), after = r2(Number(p.proposed_amount));
      if (!(before > 0)) return reject('ไม่รู้งบปัจจุบัน');
      if (!(after > 0)) return reject('งบใหม่ต้องมากกว่า 0');
      changePct = r2(Math.abs(after - before) / before * 100);
      if (changePct > C.max_change_pct + 1e-9) return reject(`เปลี่ยนงบ ${changePct}% เกินเพดาน ${C.max_change_pct}%`);
      if (changePct === 0) return reject('งบใหม่เท่าเดิม');
      target = 'campaign:' + c.campaign_id;
      nums.push(before, after, changePct, Math.abs(after - before));
      card = { campaign_id: c.campaign_id, campaign_name: c.name, before: { amount: before }, proposed: { amount: after },
        validate: { collection: 'campaignBudgets', operations: [{ update: { resourceName: (input.budget_resources || {})[c.campaign_id], amountMicros: String(Math.round(after * 1e6)) }, updateMask: 'amount_micros' }] } };
    } else if (p.type === 'pause_campaign') {
      if (String(c.status || 'ENABLED') !== 'ENABLED') return reject('แคมเปญนี้ไม่ได้เปิดอยู่');
      if (enabledCampaigns < 2) return reject('เป็นแคมเปญเดียวที่เปิดอยู่ หยุดแล้วโฆษณาจะไม่ขึ้นเลย');
      target = 'campaign-status:' + c.campaign_id;
      card = { campaign_id: c.campaign_id, campaign_name: c.name, before: { status: 'ENABLED' }, proposed: { status: 'PAUSED' },
        validate: { collection: 'campaigns', operations: [{ update: { resourceName: `customers/${cid}/campaigns/${c.campaign_id}`, status: 'PAUSED' }, updateMask: 'status' }] } };
    } else if (p.type === 'pause_ad_group') {
      g = agMap.get(String(p.ad_group_id || ''));
      if (!g) return reject(`ไม่พบกลุ่มโฆษณา ${p.ad_group_id} ในข้อมูล`);
      if (g.campaign_id !== c.campaign_id) return reject('กลุ่มโฆษณาไม่อยู่ในแคมเปญที่อ้าง');
      if ((c.enabled_ad_groups || 0) < 2) return reject('ถ้าหยุดกลุ่มนี้ แคมเปญจะไม่เหลือกลุ่มโฆษณาที่เปิดอยู่');
      target = 'ag:' + g.ad_group_id;
      nums.push(g.cost, g.clicks, g.conversions, g.cpa, g.ctr_pct);
      card = { campaign_id: c.campaign_id, campaign_name: c.name, ad_group_id: g.ad_group_id, ad_group_name: g.name, target_name: g.name, before: { status: 'ENABLED' }, proposed: { status: 'PAUSED' },
        validate: { collection: 'adGroups', operations: [{ update: { resourceName: `customers/${cid}/adGroups/${g.ad_group_id}`, status: 'PAUSED' }, updateMask: 'status' }] }, _clicks: g.clicks };
    } else if (p.type === 'pause_ad') {
      ad = adMap.get(String(p.ad_group_id || '') + '~' + String(p.ad_id || ''));
      if (!ad) return reject(`ไม่พบโฆษณา ${p.ad_id} ในกลุ่ม ${p.ad_group_id}`);
      if (ad.campaign_id && ad.campaign_id !== c.campaign_id) return reject('โฆษณาไม่อยู่ในแคมเปญที่อ้าง');
      g = agMap.get(ad.ad_group_id) || null;
      if (g && g.enabled_ads < 2) return reject('ถ้าหยุดโฆษณานี้ กลุ่มโฆษณาจะไม่เหลือโฆษณาที่เปิดอยู่');
      target = 'ad:' + ad.ad_group_id + '~' + ad.ad_id;
      nums.push(ad.cost, ad.clicks, ad.conversions, ad.cpa, ad.ctr_pct);
      if (g) nums.push(g.cost, g.clicks, g.conversions, g.cpa, g.ctr_pct);
      card = { campaign_id: c.campaign_id, campaign_name: c.name, ad_group_id: ad.ad_group_id, ad_group_name: g?.name || null, target_id: ad.ad_id, target_name: ad.name || 'โฆษณา ' + ad.ad_id, before: { status: 'ENABLED' }, proposed: { status: 'PAUSED' },
        validate: { collection: 'adGroupAds', operations: [{ update: { resourceName: `customers/${cid}/adGroupAds/${ad.ad_group_id}~${ad.ad_id}`, status: 'PAUSED' }, updateMask: 'status' }] }, _clicks: ad.clicks };
    } else if (p.type === 'add_keywords') {
      // เพิ่มได้เฉพาะคำค้นที่ได้ลูกค้าดีในกลุ่มนั้นจริง (AI แต่งคำใหม่ไม่ได้) · PHRASE · ไม่เกิน max_new_keywords คำ
      const agid = String(p.ad_group_id || '');
      // ต้องเป็นคำค้นที่ระบบจัดให้กลุ่มนี้ (ธีมตรง) · ผิดกลุ่ม → บอกกลุ่มที่ถูก · ไม่มีกลุ่มรองรับ → ไม่เสนอ
      const pool = (data.converting_terms || []).filter(t => t.ad_group_id === agid && t.campaign_id === c.campaign_id);
      const words = (Array.isArray(p.keywords) ? p.keywords : []).map(raw => normText(typeof raw === 'string' ? raw : raw?.text || ''));
      if (!pool.some(t => words.includes(normText(t.search_term)))) {
        const other = (data.converting_terms || []).find(t => words.includes(normText(t.search_term)));
        if (other) return reject(`คำ "${other.search_term}" ไม่เข้ากับธีมของกลุ่มนี้ ควรอยู่กลุ่ม "${other.ad_group_name}"`);
        const none = (data.unplaced_terms || []).find(t => words.includes(normText(t.search_term)));
        if (none) return reject(`คำ "${none.search_term}" ยังไม่มีกลุ่มที่ธีมตรง (ไม่เสนอ ให้คนตัดสินใจสร้างกลุ่มใหม่)`);
        return reject('คีย์เวิร์ดที่เสนอไม่ตรงกับคำค้นที่ได้ลูกค้าในกลุ่มนี้');
      }
      const byText = new Map(pool.map(t => [normText(t.search_term), t]));
      const picked = [], dropped = [];
      for (const raw of Array.isArray(p.keywords) ? p.keywords : []) {
        const t = byText.get(normText(typeof raw === 'string' ? raw : raw?.text || ''));
        if (t && !picked.includes(t)) picked.push(t); else dropped.push(raw);
      }
      if (!picked.length) return reject('คีย์เวิร์ดที่เสนอไม่ตรงกับคำค้นที่ได้ลูกค้าในกลุ่มนี้');
      const list = picked.slice(0, C.max_new_keywords); newTerms = list;
      g = agMap.get(agid) || null;
      target = 'addkw:' + agid + ':' + list.map(t => t.search_term).sort().join('|');
      for (const t of list) nums.push(t.cost, t.clicks, t.conversions, t.cpa);
      nums.push(list.reduce((s, t) => s + (t.cost || 0), 0), list.reduce((s, t) => s + (t.conversions || 0), 0), list.length);
      card = { campaign_id: c.campaign_id, campaign_name: c.name, ad_group_id: agid, ad_group_name: g?.name || null, before: {}, proposed: { keywords: list.map(t => ({ text: t.search_term, match_type: 'PHRASE' })) },
        validate: { collection: 'adGroupCriteria', operations: list.map(t => ({ create: { adGroup: `customers/${cid}/adGroups/${agid}`, status: 'ENABLED', keyword: { text: t.search_term, matchType: 'PHRASE' } } })) },
        dropped_keywords: dropped, _clicks: list.reduce((s, t) => s + (t.clicks || 0), 0) };
    } else if (p.type === 'set_keyword_bid') {
      // ปรับ bid รายคีย์เวิร์ดได้เฉพาะแคมเปญที่ตั้งราคาคลิกเอง (Manual CPC) · ±max_change_pct
      k = kw.get(String(p.ad_group_id || '') + '~' + String(p.criterion_id || ''));
      if (!k) return reject(`ไม่พบคีย์เวิร์ด ${p.criterion_id} ในกลุ่ม ${p.ad_group_id}`);
      if (k.campaign_id && k.campaign_id !== c.campaign_id) return reject('คีย์เวิร์ดไม่อยู่ในแคมเปญที่อ้าง');
      if (c.bidding !== 'MANUAL_CPC') return reject('แคมเปญนี้ไม่ได้ตั้งราคาคลิกเอง (Manual CPC) ปรับ bid รายคีย์เวิร์ดไม่ได้');
      const before = Number(k.cpc_bid), after = r2(Number(p.proposed_bid));
      if (!(before > 0)) return reject('ไม่รู้ bid ปัจจุบันของคีย์เวิร์ดนี้ (รัน W1 Sync รุ่นใหม่ก่อน)');
      if (!(after > 0)) return reject('bid ใหม่ต้องมากกว่า 0');
      changePct = r2(Math.abs(after - before) / before * 100);
      if (changePct > C.max_change_pct + 1e-9) return reject(`เปลี่ยน bid ${changePct}% เกินเพดาน ${C.max_change_pct}%`);
      if (changePct === 0) return reject('bid ใหม่เท่าเดิม');
      target = 'bid:' + k.ad_group_id + '~' + k.criterion_id;
      nums.push(k.cost, k.clicks, k.conversions, k.cpa, k.cpc, before, after, changePct, Math.abs(after - before));
      card = { campaign_id: c.campaign_id, campaign_name: c.name, ad_group_id: k.ad_group_id, target_id: k.criterion_id, target_name: k.text, before: { cpc_bid: before }, proposed: { cpc_bid: after },
        validate: { collection: 'adGroupCriteria', operations: [{ update: { resourceName: `customers/${cid}/adGroupCriteria/${k.ad_group_id}~${k.criterion_id}`, cpcBidMicros: String(Math.round(after * 100) * 10000) }, updateMask: 'cpc_bid_micros' }] }, _clicks: k.clicks };
    } else if (p.type === 'pause_keyword') {
      k = kw.get(String(p.ad_group_id || '') + '~' + String(p.criterion_id || ''));
      if (!k) return reject(`ไม่พบคีย์เวิร์ด ${p.criterion_id} ในกลุ่ม ${p.ad_group_id}`);
      if (k.campaign_id && k.campaign_id !== c.campaign_id) return reject('คีย์เวิร์ดไม่อยู่ในแคมเปญที่อ้าง');
      target = 'kw:' + k.ad_group_id + '~' + k.criterion_id;
      nums.push(k.cost, k.clicks, k.conversions, k.cpa);
      card = { campaign_id: c.campaign_id, campaign_name: c.name, ad_group_id: k.ad_group_id, target_id: k.criterion_id, target_name: k.text, before: { status: 'ENABLED' }, proposed: { status: 'PAUSED' },
        validate: { collection: 'adGroupCriteria', operations: [{ update: { resourceName: `customers/${cid}/adGroupCriteria/${k.ad_group_id}~${k.criterion_id}`, status: 'PAUSED' }, updateMask: 'status' }] }, _clicks: k.clicks };
    } else {
      // คำเชิงลบต้องเป็นคำค้นที่มีในข้อมูลของแคมเปญนี้เท่านั้น (AI แต่งคำใหม่ไม่ได้)
      const campTerms = data.search_terms.filter(t => !t.campaign_id || t.campaign_id === c.campaign_id);
      const byText = new Map(campTerms.map(t => [String(t.search_term).toLowerCase(), t]));
      const picked = [], dropped = [];
      for (const raw of Array.isArray(p.keywords) ? p.keywords : []) {
        const t = byText.get(String(typeof raw === 'string' ? raw : raw?.text || '').trim().toLowerCase());
        if (t && !picked.some(x => x.search_term === t.search_term)) picked.push(t); else dropped.push(raw);
      }
      if (!picked.length) return reject('คำเชิงลบไม่ตรงกับคำค้นในข้อมูล');
      const list = picked.slice(0, C.max_negatives); terms = list;
      target = 'neg:' + c.campaign_id + ':' + list.map(t => t.search_term).sort().join('|');
      for (const t of list) nums.push(t.cost, t.clicks, t.conversions);
      nums.push(list.reduce((s, t) => s + (t.cost || 0), 0), list.length);
      card = { campaign_id: c.campaign_id, campaign_name: c.name, before: {}, proposed: { keywords: list.map(t => ({ text: t.search_term, match_type: 'EXACT' })), level: 'campaign' },
        validate: { collection: 'campaignCriteria', operations: list.map(t => ({ create: { campaign: `customers/${cid}/campaigns/${c.campaign_id}`, negative: true, keyword: { text: t.search_term, matchType: 'EXACT' } } })) },
        dropped_keywords: dropped, _clicks: list.reduce((s, t) => s + (t.clicks || 0), 0) };
    }
    if (seen.has(target)) return reject('ซ้ำกับข้อเสนออื่นในรอบนี้');
    const clicks = card._clicks ?? c.clicks ?? 0;
    delete card._clicks;
    const done = finishCard({
      p, card, nums, C, changePct, clicks, review: reviewOf.get(index), period: data.period,
      refs: resolveRefs(p.references, { c, k, terms, newTerms, t, days, g: g || (k ? agMap.get(k.ad_group_id) : null), a: ad }),
      extra: p.type === 'pause_campaign' ? [[20, 'หยุดทั้งแคมเปญ (ผลกระทบใหญ่)']] : [],
      risk: p.type === 'pause_campaign' ? 'high' : p.type === 'pause_ad_group' ? 'medium' : (p.type === 'set_campaign_budget' || p.type === 'set_keyword_bid') ? (changePct > C.big_change_pct ? 'medium' : 'low') : 'low',
      base: { type: p.type, level: LEVEL_OF[p.type], platform: 'google', customer_id: cid }
    });
    if (done.error) return reject(done.error);
    seen.add(target);
    found.push(done.card);
  });
  return { ...rankCards(found, C), rejected };
}

if (typeof module !== 'undefined') module.exports = { groupThemes, fitGroup, buildAiInput, checkProposals, numbersIn, ALLOWED_TYPES, LEVEL_OF, REF_SOURCES, r2, isId, DEFAULTS, resolveRefs, finishCard, rankCards, periodDays };
