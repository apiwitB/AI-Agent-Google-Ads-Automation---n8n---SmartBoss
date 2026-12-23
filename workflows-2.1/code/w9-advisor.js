// AI ตัวแนะนำรวม (W9): เตรียมข้อมูลให้ AI และตรวจคำตอบก่อนส่งเข้าแชท
// หลักการ: แนะนำอย่างเดียว · ตัวเลขต้องมีในข้อมูลของฝั่งนั้น · ห้ามเทียบความคุ้มหรือย้ายงบข้ามฝั่ง · ส่วนที่ไม่ผ่านใช้ข้อความที่โค้ดเขียนแทน
'use strict';

const MAX_FIRST = 3, MAX_UNCLEAR = 2;
const SIDE_NAME = { google: 'Google', meta: 'Meta' };

function buildAdvisorInput(review) {
  if (!review || review.ok !== true || !review.google || !review.meta) throw new Error('เว็บตอบ /weekly-review ไม่ตรงรูปแบบ');
  const cards = (review.cards || []).map((c, i) => ({ ref: i + 1, ...c }));
  const skip_reason = !review.google.result && !review.meta.result ? `รอบนี้ไม่มีผลของ AI ให้สรุป · Google: ${review.google.no_result_reason} · Meta: ${review.meta.no_result_reason}` : '';
  return { ai_input: { period: review.period, google: review.google, meta: review.meta, cards, line_clicks: review.line_clicks || null }, skip_reason };
}

const baht = n => '฿' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 });
const count = n => Number(n).toLocaleString('en-US', { maximumFractionDigits: 1 });

// ตัวเลขทุกตัวที่อยู่ในข้อมูล (ทั้งค่าและในข้อความ) ปัดได้ 0–2 ตำแหน่ง
function numbersOf(value, set = new Set()) {
  if (typeof value === 'number' && isFinite(value)) for (const d of [0, 1, 2]) set.add(Math.round(Math.abs(value) * 10 ** d) / 10 ** d);
  else if (typeof value === 'string') for (const m of value.match(/\d[\d,]*(?:\.\d+)?/g) || []) numbersOf(Number(m.replace(/,/g, '')), set);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) numbersOf(v, set);
  return set;
}
// "7 วัน" "3 ใบ" เป็นคำบอกจำนวนทั่วไป ไม่ใช่ผลโฆษณา
function badNumbers(text, data, names) {
  const known = numbersOf(data);
  const clean = names.filter(n => typeof n === 'string' && n.length >= 4 && /[^\d\s.,%-]/.test(n)).sort((a, b) => b.length - a.length).reduce((t, n) => t.split(n).join(' '), text);
  return [...clean.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(วัน|ใบ|ข้อ|สัปดาห์)?/g)].map(m => [Number(m[1].replace(/,/g, '')), m[2]]).filter(([n, unit]) => !(unit && Number.isInteger(n) && n <= 31) && !known.has(n)).map(([n]) => n);
}

const GOOGLE = /google|กูเกิล/i, META = /meta|facebook|instagram|เฟซบุ๊ก|เฟสบุ๊ก|ไอจี|\bfb\b|\big\b/i;
// เทียบความคุ้ม / ย้ายงบข้ามฝั่ง: นับผลคนละแบบ จึงยังตัดสินไม่ได้
function crossPlatform(text) {
  if (/(ย้าย|โยก|โอน|แบ่ง)\s*(เงิน|งบ)/.test(text)) return true;
  const both = GOOGLE.test(text) && META.test(text);
  return (both || /อีกฝั่ง|ทั้งสองฝั่ง|ทั้ง 2 ฝั่ง|ฝั่งไหน/.test(text)) && /กว่า|คุ้ม|งบ|เทียบ/.test(text);
}

const pct = v => (v === null || v === undefined || Math.round(v) === 0 ? '' : ` (${v > 0 ? 'เพิ่มขึ้น' : 'ลดลง'} ${count(Math.abs(Math.round(v)))}% จากช่วงก่อน)`);
// ข้อมูลไม่ถึงวันสุดท้ายของช่วง ต้องบอกคนอ่าน ไม่งั้นยอดที่ขาดจะดูเหมือนยอดตก
const staleNote = (d, period) => (d.last_data && period?.to && d.last_data < period.to ? ` ⚠️ ข้อมูลมีถึงวันที่ ${d.last_data} เท่านั้น` : '');
function codeLine(side, d) {
  const t = d.totals || {}, c = d.change_pct || {}, res = side === 'google' ? 'conversion' : 'คนเริ่มแชท', unit = side === 'google' ? '' : ' ครั้ง';
  if (!t.cost) return 'ไม่มีการใช้เงินในช่วงนี้';
  return `ใช้เงิน ${baht(t.cost)}${pct(c.cost)} · ${res} ${count(t.conversions || 0)}${unit}${pct(c.conversions)}`;
}

function checkAdvice(ai_input, output) {
  const out = output && typeof output === 'object' ? output : {}, dropped = [];
  const names = ai_input.cards.flatMap(c => [c.name, c.campaign]);
  const pass = (text, data, where) => {
    const t = String(text || '').trim();
    if (t.length < 10) return null;
    const bad = badNumbers(t, data, names);
    const why = bad.length ? 'ตัวเลขไม่อยู่ในข้อมูล: ' + bad.join(', ') : crossPlatform(t) ? 'เทียบหรือย้ายงบข้ามฝั่ง' : '';
    if (why) { dropped.push({ where, text: t, reason: why }); return null; }
    return t;
  };
  // ฝั่งที่ไม่มีผลของรอบนี้ ไม่ใช้ข้อความของ AI เพราะไม่มีอะไรให้มันอ่าน
  const sideText = side => {
    const d = ai_input[side];
    if (!d.result) return `ไม่มีผลวิเคราะห์รอบนี้ (${d.no_result_reason}) · ${codeLine(side, d)}`;
    return pass(out[side + '_th'], { d, cards: ai_input.cards.filter(c => c.platform === side) }, side) || codeLine(side, d);
  };
  const google = sideText('google') + staleNote(ai_input.google, ai_input.period), meta = sideText('meta') + staleNote(ai_input.meta, ai_input.period);

  const first = [], used = new Set();
  for (const x of Array.isArray(out.do_first) ? out.do_first : []) {
    if (first.length >= MAX_FIRST) break;
    const ref = x?.card_ref ?? null, card = ref === null ? null : ai_input.cards.find(c => c.ref === Number(ref));
    const text = String(x?.text_th || '');
    if (ref !== null && !card) { dropped.push({ where: 'do_first', text, reason: 'อ้างการ์ดที่ไม่มีจริง' }); continue; }
    if (!card && /การ์ด/.test(text)) { dropped.push({ where: 'do_first', text, reason: 'พูดถึงการ์ดแต่ไม่บอกว่าใบไหน' }); continue; }
    if (card && used.has(card.ref)) continue;
    // ข้อที่อ้างการ์ด ใช้ได้แค่ตัวเลขของฝั่งเดียวกับการ์ด
    const ok = pass(text, card ? { card, d: ai_input[card.platform] } : ai_input, 'do_first');
    if (!ok) continue;
    if (card) used.add(card.ref);
    first.push(ok + (card ? ` → การ์ด ${SIDE_NAME[card.platform]}: ${card.name}` : ''));
  }
  if (!first.length) first.push(...ai_input.cards.slice(0, MAX_FIRST).map(c => `ดูการ์ด ${SIDE_NAME[c.platform]}: ${c.name} (คะแนน ${c.score})`));
  const unclear = (Array.isArray(out.unclear_th) ? out.unclear_th : []).map(t => pass(t, ai_input, 'unclear')).filter(Boolean).slice(0, MAX_UNCLEAR - 1);
  unclear.push('Google กับ Meta ฝั่งไหนคุ้มกว่า เพราะนับผลคนละแบบ (conversion กับคนเริ่มแชท)');

  const p = ai_input.period || {};
  const body = [
    '🔵 Google: ' + google, '🟣 Meta: ' + meta,
    '📌 ควรทำก่อน\n' + (first.length ? first.map((t, i) => `${i + 1}. ${t}`).join('\n') : 'ไม่มีเรื่องที่ต้องรีบทำ และไม่มีการ์ดรออนุมัติ'),
    '❓ ยังสรุปไม่ได้\n' + unclear.map(t => '• ' + t).join('\n'),
    output ? null : 'รอบนี้ AI ตอบไม่ได้ ข้อความนี้ระบบเขียนจากตัวเลขจริง',
    `ข้อมูล ${p.from || '?'} ถึง ${p.to || '?'} · เป็นคำแนะนำเท่านั้น ไม่ได้แก้โฆษณา`
  ].filter(Boolean).join('\n\n');
  return { summary: { platform: 'all', customer_id: '', period_from: p.from, period_to: p.to, title: '🧭 ภาพรวมสัปดาห์นี้ (Google + Meta)', body, notify: true, highlights: [] }, dropped };
}

if (typeof module !== 'undefined') module.exports = { buildAdvisorInput, checkAdvice, crossPlatform, badNumbers };
