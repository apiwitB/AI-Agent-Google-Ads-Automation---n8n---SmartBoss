// ข้อมูลก้อนเดียวให้ AI ตัวแนะนำรวม (W9) · อ่านอย่างเดียว · ไม่มีเลขบัญชี
'use strict';
const MAX_AGE_DAYS = 6; // น้อยกว่า 1 สัปดาห์ เพื่อไม่หยิบผลของรอบก่อนมาใช้
const FIELDS = ['cost', 'clicks', 'conversions', 'cpa'];
// เลขยาว 9 หลักขึ้นไป = เลขบัญชี / ไอดีแคมเปญ ไม่มีประโยชน์กับคนอ่าน
const noIds = t => String(t || '').replace(/\b\d{3}-\d{3}-\d{4}\b|\b\d{9,}\b/g, '').replace(/\(\s*\)/g, '').trim();
const pick = o => Object.fromEntries(FIELDS.map(f => [f, o?.[f] ?? null]));
const parse = s => { try { return JSON.parse(s) || {}; } catch { return {}; } };

async function weeklyReview({ S, buildReport, socialReport, expireOld, ga4, now = Date.now() }, q) {
  await expireOld();
  const since = new Date(now - MAX_AGE_DAYS * 864e5).toISOString();
  const base = { from: q.from, to: q.to };
  const [g, m] = [await buildReport({ ...base, customer_id: q.customer_id || '' }), await socialReport('meta', base)];
  const sums = (await S('SELECT data, created_at FROM summaries WHERE created_at >= ? ORDER BY created_at DESC').all(since)).map(r => ({ ...parse(r.data), created_at: r.created_at }));
  const skips = await S("SELECT text, sent_at FROM messages WHERE sent_at >= ? AND text LIKE '🤖 AI รายสัปดาห์%ไม่ได้ทำงาน:%' ORDER BY sent_at DESC").all(since);
  const firstGoogle = (await S('SELECT MIN(date) AS d FROM campaign_daily').get())?.d;

  const side = (platform, r, comparable) => {
    const s = sums.find(x => x.platform === platform);
    const k = skips.find(x => /รายสัปดาห์ของ Meta/.test(x.text) === (platform === 'meta'));
    // ข้ามหลังจากมีผลแล้ว (กดรันซ้ำ) = ผลเดิมยังใช้ได้
    return {
      result: s ? { date: s.created_at, body: noIds(s.body) } : null,
      no_result_reason: s ? null : k ? noIds(k.text.split('ไม่ได้ทำงาน:')[1]) : 'AI ฝั่งนี้ยังไม่มีผลในรอบนี้',
      last_data: r.coverage?.last || null, totals: pick(r.totals),
      // ข้อมูลไม่ถึงวันสุดท้ายของช่วง = ยอดขาดไปหลายวัน เทียบแล้วจะดูเหมือนลดลงทั้งที่ไม่จริง
      change_pct: comparable && r.coverage?.last >= r.period.to ? pick(r.totals?.change_pct) : null
    };
  };
  const cards = (await S("SELECT data FROM proposals WHERE status = 'pending' AND created_at >= ? ORDER BY created_at DESC LIMIT 200").all(since)).map(r => parse(r.data))
    .filter(p => p.source === 'ai')
    .map(p => ({ platform: String(p.type || '').startsWith('meta_') ? 'meta' : 'google', name: noIds(p.target_name || p.campaign_name), campaign: noIds(p.campaign_name), plan: noIds(p.plan), reason: noIds(p.reason), score: Number(p.score) || 0 }))
    .sort((a, b) => b.score - a.score).slice(0, 20);
  const web = await ga4.report(S, 30);
  const line = web.has_data && !web.is_test && web.line ? { period: web.period, total: web.line.customer, from_google_ads: web.line.customer_paid, from_facebook_instagram: web.line.customer_social } : null;
  return { ok: true, period: g.period || m.period, google: side('google', g, !!firstGoogle && !!g.compare && firstGoogle <= g.compare.from), meta: side('meta', m, !!m.totals?.change_pct && m.totals.change_pct.cost !== null), cards, line_clicks: line };
}
module.exports = { weeklyReview, noIds, MAX_AGE_DAYS };
