// W8 Meta Weekly AI — ส่วนที่ต่างจาก Google (ใช้ต่อท้าย w3-proposals.js ใน Code node ของ W8)
// ใช้ร่วมกับ Google: ตรวจตัวเลข, คะแนน, ผล Reviewer, รูปแบบการ์ด (finishCard / resolveRefs)
// แยกเฉพาะ Meta: ข้อมูลที่ส่งให้ AI, แหล่งอ้างอิง, ชนิดคำขอ และกฎ
'use strict';
const { r2, isId, DEFAULTS, resolveRefs, finishCard, rankCards, periodDays } = require('./w3-proposals.js');

const META_TYPES = ['meta_set_campaign_budget', 'meta_set_adset_budget', 'meta_pause_adset', 'meta_pause_ad'];
const META_LEVEL = { meta_set_campaign_budget: 'campaign', meta_set_adset_budget: 'ad_group', meta_pause_adset: 'ad_group', meta_pause_ad: 'ad' };
// เป้าหมายที่สั่งให้ Meta หาคนทักแชท · เป้าอื่น (คนเห็น, ดูวิดีโอ, มีส่วนร่วม) ราคาต่อแชทแพงเป็นปกติ
const isChatGoal = g => /CONVERSATION|MESSAGING/.test(String(g || ''));

const metaRefs = (scope, name, pick) => ({
  [scope + '.cost']: ['ค่าใช้จ่าย' + name, 'baht', x => pick(x)?.cost, 'period'],
  [scope + '.results']: [name + 'มีคนเริ่มแชท', 'times', x => pick(x)?.results, 'period'],
  [scope + '.cost_per_result']: ['ต้นทุนต่อ 1 แชทของ' + name, 'baht', x => pick(x)?.cost_per_result, 'period'],
  [scope + '.link_clicks']: [name + 'มีคนคลิกลิงก์', 'times', x => pick(x)?.link_clicks, 'period'],
  [scope + '.link_ctr_pct']: ['อัตราคนเห็นแล้วคลิกลิงก์ของ' + name, 'pct', x => pick(x)?.link_ctr_pct, 'period']
});
const META_REF_SOURCES = {
  ...metaRefs('campaign', 'แคมเปญ', x => x.c),
  'campaign.daily_budget': ['งบรายวันของแคมเปญตอนนี้', 'baht', x => x.c.daily_budget, 'now'],
  'campaign.last_7d.cost': ['ค่าใช้จ่ายแคมเปญ', 'baht', x => x.c.last_7d_avg_per_day?.cost, 'last7'],
  'campaign.last_7d.results': ['แคมเปญมีคนเริ่มแชท', 'n2', x => x.c.last_7d_avg_per_day?.results, 'last7'],
  'campaign.last_7d.cost_per_result': ['ต้นทุนต่อ 1 แชทของแคมเปญ', 'baht', x => x.c.last_7d_avg_per_day?.cost_per_result, 'last7cpa'],
  ...metaRefs('adset', 'ชุดโฆษณา', x => x.g),
  'adset.daily_budget': ['งบรายวันของชุดโฆษณาตอนนี้', 'baht', x => x.g?.daily_budget, 'now'],
  'adset.frequency': ['คนเดิมเห็นชุดโฆษณานี้ซ้ำเฉลี่ย', 'times1', x => x.g?.frequency, 'period'],
  ...metaRefs('ad', 'โฆษณาชิ้นนี้', x => x.a),
  ...metaRefs('account', 'บัญชีโฆษณานี้', x => x.t)
};

const metaRow = m => ({
  cost: r2(m.cost), results: r2(m.conversions), cost_per_result: r2(m.cpa),
  link_clicks: m.link_clicks ?? null, link_ctr_pct: m.link_ctr === null || m.link_ctr === undefined ? null : r2(m.link_ctr * 100)
});

// report = GET /report?platform=meta · compare = GET /compare?platform=meta
function buildMetaInput(report, compare, cfg = {}) {
  const C = { ...DEFAULTS, ...cfg };
  const w7 = new Map((compare?.campaigns || []).map(x => [String(x.campaign_id), (x.windows || []).find(w => w.days === 7)]));
  const last7 = id => { const a = w7.get(String(id))?.avg; return a && a.days_with_data ? { cost: r2(a.cost), results: r2(a.conversions), cost_per_result: r2(a.cpa), days_with_data: a.days_with_data } : null; };
  const on = s => s === 'ACTIVE';
  // บัญชีที่ W7 ดึงไม่ได้มาเกิน 3 วัน: สถานะและงบในเว็บเก่าแล้ว ไม่เอามาวิเคราะห์ (บัญชีอื่นทำต่อได้)
  const seenAt = Date.parse(report.last_sync?.received_at || '') || 0;
  const stale = new Set((report.accounts || []).filter(a => a.synced_at && seenAt - Date.parse(a.synced_at) > 3 * 864e5).map(a => String(a.id)));
  const live = x => !stale.has(String(x.account_id));
  // ตัวที่เปิดอยู่มาก่อนเสมอ แล้วค่อยเรียงตามเงินที่ใช้ (รายงานเรียงเงินมาแล้ว) ไม่งั้นตัวที่ปิดไปแล้วจะเบียดจนตก
  const activeFirst = list => [...list].sort((a, b) => on(b.status) - on(a.status));
  const allCampaigns = activeFirst((report.campaigns || []).filter(live)), sets = activeFirst((report.items || []).filter(live));
  const campIds = new Set(allCampaigns.slice(0, C.top_campaigns).map(c => String(c.campaign_id)));
  const inCamp = x => campIds.has(String(x.campaign_id)); // ชุด/โฆษณาส่งเฉพาะที่มีแคมเปญแม่อยู่ในข้อมูล
  const adList = activeFirst((report.details?.ads || []).filter(inCamp));
  // หลายบัญชีในรอบเดียว: เลขบัญชีไม่ส่งให้ AI เก็บไว้ใส่ในการ์ดเท่านั้น
  const accountOf = {}, account_totals = {};
  for (const c of report.campaigns || []) accountOf[String(c.campaign_id)] = String(c.account_id);
  for (const a of report.accounts || []) account_totals[String(a.id)] = metaRow(a);
  const campaigns = allCampaigns.slice(0, C.top_campaigns).map(c => {
    const own = sets.filter(s => String(s.campaign_id) === String(c.campaign_id));
    return {
      campaign_id: String(c.campaign_id), name: c.name, account_name: c.account_name || null, status: c.status || 'UNKNOWN', objective: c.objective || null,
      daily_budget: r2(c.daily_budget), budget_level: c.budget_level || null, ...metaRow(c), frequency: r2(c.frequency),
      active_ad_sets: own.filter(s => on(s.status)).length, last_7d_avg_per_day: last7(c.campaign_id)
    };
  });
  const ad_sets = sets.filter(inCamp).slice(0, C.top_ad_groups).map(s => ({
    adset_id: String(s.id), campaign_id: String(s.campaign_id), name: s.name, status: s.status || 'UNKNOWN', daily_budget: r2(s.daily_budget), budget_level: s.budget_level || null,
    optimization_goal: s.optimization_goal || null, optimized_for_chat: isChatGoal(s.optimization_goal), learning: s.learning || null, ...metaRow(s), frequency: r2(s.frequency),
    name_unique: sets.filter(x => String(x.campaign_id) === String(s.campaign_id) && x.name === s.name).length === 1,
    active_ads: adList.filter(a => on(a.status) && String(a.campaign_id) === String(s.campaign_id) && a.adset_name === s.name).length
  }));
  const ads = adList.slice(0, C.top_ads).map(a => ({
    ad_id: String(a.ad_id), campaign_id: a.campaign_id ? String(a.campaign_id) : null, adset_name: a.adset_name || null, name: a.name || null, status: a.status || 'UNKNOWN',
    quality_ranking: a.quality_ranking || null, ...metaRow(a)
  }));
  const t = report.totals || {}, ch = t.change_pct || {};
  const can_propose = [...allCampaigns, ...sets].some(x => on(x.status));
  const ai_input = {
    platform: 'meta', period: report.period,
    totals: { ...metaRow(t), change_vs_previous_pct: { cost: r2(ch.cost), results: r2(ch.conversions), cost_per_result: r2(ch.cpa) } },
    campaigns, ad_sets, ads,
    rules: { allowed_types: META_TYPES, max_change_pct: C.max_change_pct, currency: 'THB', can_propose,
      note: 'results = จำนวนครั้งที่คนเริ่มแชทจาก Meta เท่านั้น เทียบกับ conversion ของ Google ไม่ได้ · ปรับได้เฉพาะรายการที่ status = ACTIVE · optimized_for_chat = false แปลว่าไม่ได้สั่งให้ Meta หาคนทักแชท จึงห้ามตัดสินว่าแย่จากราคาต่อแชทอย่างเดียว' }
  };
  const synced = report.last_sync?.date_to || null;
  const failed = report.last_sync?.status === 'failed' && !report.last_sync.rows_upserted;
  const old = synced && report.period?.to ? Math.round((Date.parse(report.period.to) - Date.parse(synced)) / 864e5) : null;
  const skip_reason = !campaigns.length ? 'ไม่มีข้อมูล Meta ในช่วงนี้ (รัน W7 Meta Sync ก่อน)'
    : failed ? 'W7 Meta Sync รอบล่าสุดดึงข้อมูลไม่ได้เลย ตัวเลขอาจเก่า แก้ W7 ก่อน'
    : old === null || old > 3 ? `ข้อมูล Meta เก่าเกินไป (ดึงล่าสุดถึง ${synced || 'ไม่ทราบ'}) รัน W7 Meta Sync ก่อน` : null;
  return { ai_input, account_of: accountOf, account_totals, stale_accounts: stale.size, skip_reason };
}

function checkMetaProposals(input, proposals, reviews, cfg = {}) {
  const C = { ...DEFAULTS, ...cfg }, data = input.ai_input;
  const camp = new Map(data.campaigns.map(c => [c.campaign_id, c]));
  const setMap = new Map(data.ad_sets.map(s => [s.adset_id, s]));
  const adMap = new Map(data.ads.map(a => [a.ad_id, a]));
  const reviewOf = new Map((reviews || []).map(r => [Number(r.index), r]));
  const days = periodDays(data.period), found = [], rejected = [], seen = new Set(), paused = {}; // paused = จำนวนที่เสนอหยุดไปแล้วในรอบนี้ ต่อแคมเปญ / ต่อชุด
  const numsOf = m => m ? [m.cost, m.results, m.cost_per_result, m.link_clicks, m.link_ctr_pct, m.frequency, m.daily_budget] : [];

  (proposals || []).forEach((p, index) => {
    const reject = why => rejected.push({ index, type: p && p.type, reason: why });
    if (!p || typeof p !== 'object') return reject('ไม่ใช่ object');
    if (!META_TYPES.includes(p.type)) return reject(`ชนิด ${p.type} ไม่อยู่ในรายการที่อนุญาต`);
    const c = camp.get(String(p.campaign_id || ''));
    if (!c) return reject(`ไม่พบแคมเปญ ${p.campaign_id} ในข้อมูล`);
    const account = (input.account_of || {})[c.campaign_id];
    if (!isId(account)) return reject('ไม่รู้ว่าแคมเปญนี้อยู่บัญชีไหน');
    const t = (input.account_totals || {})[account] || {}, l7 = c.last_7d_avg_per_day || {};
    let g = null, ad = null, card, changePct = 0;
    const nums = [...numsOf(c), ...numsOf(t), l7.cost, l7.results, l7.cost_per_result, data.totals.cost, data.totals.results, data.totals.cost_per_result, ...Object.values(data.totals.change_vs_previous_pct || {})];

    if (p.type === 'meta_set_adset_budget' || p.type === 'meta_pause_adset') {
      g = setMap.get(String(p.adset_id || ''));
      if (!g) return reject(`ไม่พบชุดโฆษณา ${p.adset_id} ในข้อมูล`);
      if (g.campaign_id !== c.campaign_id) return reject('ชุดโฆษณาไม่อยู่ในแคมเปญที่อ้าง');
      if (g.status !== 'ACTIVE') return reject('ชุดโฆษณานี้ไม่ได้เปิดอยู่');
    }
    if (p.type === 'meta_pause_ad') {
      ad = adMap.get(String(p.ad_id || ''));
      if (!ad) return reject(`ไม่พบโฆษณา ${p.ad_id} ในข้อมูล`);
      if (ad.campaign_id !== c.campaign_id) return reject('โฆษณาไม่อยู่ในแคมเปญที่อ้าง');
      if (ad.status !== 'ACTIVE') return reject('โฆษณานี้ไม่ได้เปิดอยู่');
      // ข้อมูลโฆษณามีแค่ชื่อชุด ไม่มี id · ชื่อซ้ำในแคมเปญเดียวกัน = ไม่รู้ว่าชุดไหน จึงไม่เสนอ
      const same = data.ad_sets.filter(s => s.campaign_id === c.campaign_id && s.name === ad.adset_name);
      if (same.length !== 1 || same[0].name_unique === false) return reject('ไม่แน่ใจว่าโฆษณานี้อยู่ชุดไหน (ชื่อชุดซ้ำหรือไม่พบ)');
      g = same[0];
      if (g.active_ads - (paused['set:' + g.adset_id] || 0) < 2) return reject('ถ้าหยุดโฆษณานี้ ชุดโฆษณาจะไม่เหลือโฆษณาที่เปิดอยู่');
    }
    if (p.type === 'meta_pause_adset' && c.active_ad_sets - (paused['camp:' + c.campaign_id] || 0) < 2) return reject('ถ้าหยุดชุดนี้ แคมเปญจะไม่เหลือชุดโฆษณาที่เปิดอยู่');
    // เทียบกับตัวอื่นในแคมเปญเดียวกันได้ (AI เห็นค่าเหล่านี้) จึงรับทั้งตัวเลขและชื่อของตัวข้างเคียง
    const near = [...data.ad_sets, ...data.ads].filter(x => x.campaign_id === c.campaign_id);
    for (const x of near) nums.push(...numsOf(x));

    const place = { campaign_id: c.campaign_id, campaign_name: c.name, ...(g ? { ad_group_id: g.adset_id, ad_group_name: g.name } : {}) };
    if (/budget/.test(p.type)) {
      const isCamp = p.type === 'meta_set_campaign_budget', s = isCamp ? c : g;
      if (isCamp && c.status !== 'ACTIVE') return reject('แคมเปญนี้ไม่ได้เปิดอยู่');
      if (s.budget_level !== (isCamp ? 'campaign' : 'adset')) return reject(isCamp ? 'แคมเปญนี้ไม่ได้ตั้งงบรายวันที่ระดับแคมเปญ' : 'งบรายวันของชุดนี้ไม่ได้ตั้งที่ระดับชุดโฆษณา');
      const before = Number(s.daily_budget), after = r2(Number(p.proposed_amount));
      if (!(before > 0)) return reject('ไม่รู้งบปัจจุบัน');
      if (!(after > 0)) return reject('งบใหม่ต้องมากกว่า 0');
      changePct = r2(Math.abs(after - before) / before * 100);
      if (changePct > C.max_change_pct + 1e-9) return reject(`เปลี่ยนงบ ${changePct}% เกินเพดาน ${C.max_change_pct}%`);
      if (changePct === 0) return reject('งบใหม่เท่าเดิม');
      nums.push(before, after, changePct, Math.abs(after - before));
      card = { ...place, target_level: isCamp ? 'campaign' : 'adset', target_id: isCamp ? c.campaign_id : g.adset_id, target_name: s.name, before: { amount: before }, proposed: { amount: after } };
    } else {
      const s = ad || g;
      card = { ...place, target_level: ad ? 'ad' : 'adset', target_id: ad ? ad.ad_id : g.adset_id, target_name: s.name || s.ad_id, before: { status: 'ACTIVE' }, proposed: { status: 'PAUSED' } };
    }
    // 1 เป้าหมายต่อ 1 ข้อเสนอต่อรอบ (ไม่ให้ทั้งปรับงบและหยุดชุดเดียวกัน)
    const target = card.target_level + ':' + card.target_id;
    if (seen.has(target)) return reject('ซ้ำกับข้อเสนออื่นในรอบนี้');

    const subject = ad || g || c, extra = [];
    const goals = g ? [g] : data.ad_sets.filter(s => s.campaign_id === c.campaign_id);
    if (/pause/.test(p.type) && !g.optimized_for_chat) extra.push([20, 'ไม่ได้ตั้งให้ Meta หาคนทักแชท ราคาต่อแชทจึงใช้ตัดสินได้ไม่เต็มที่']);
    if (/budget/.test(p.type) && goals.some(s => s.learning === 'LEARNING')) extra.push([20, 'Meta ยังอยู่ช่วงเรียนรู้ ปรับงบตอนนี้อาจทำให้เริ่มเรียนรู้ใหม่']);
    const done = finishCard({
      p, card, C, changePct, extra, names: near.map(x => x.name), review: reviewOf.get(index), nums, period: data.period,
      refs: resolveRefs(p.references, { c, g, a: ad, t, days }, META_REF_SOURCES),
      clicks: subject.link_clicks ?? 0, risk: p.type === 'meta_pause_adset' || changePct > C.big_change_pct ? 'medium' : 'low',
      base: { type: p.type, level: META_LEVEL[p.type], platform: 'meta', customer_id: account, account_id: account }
    });
    if (done.error) return reject(done.error);
    seen.add(target);
    if (done.card.tier !== 'discard' && /pause/.test(p.type)) { const k = ad ? 'set:' + g.adset_id : 'camp:' + c.campaign_id; paused[k] = (paused[k] || 0) + 1; }
    found.push(done.card);
  });
  return { ...rankCards(found, C), rejected };
}

if (typeof module !== 'undefined') module.exports = { META_TYPES, META_LEVEL, META_REF_SOURCES, isChatGoal, buildMetaInput, checkMetaProposals };
