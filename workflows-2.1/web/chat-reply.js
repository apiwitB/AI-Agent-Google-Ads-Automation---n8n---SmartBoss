// ตอบข้อความในแชทด้วยตัวเลขจากฐานข้อมูล (ไม่ใช้ AI ไม่แตะ Google / Meta)
// หลัก: เข้าใจไม่ครบทั้งประโยค = บอกว่าไม่เข้าใจ ห้ามตอบยอดของช่วงอื่นแทน
'use strict';
const HELP = 'ตอนนี้ถามได้: "สรุปยอดเมื่อวาน", "สรุปยอดเมื่อวานซืน", "สรุปยอดวันนี้", "สรุปยอด 7 วัน" (ไม่เกิน 90 วัน) · ระบุ Google หรือ Meta ได้';
const ACTION = /หยุด|เปิด|ปิด|เพิ่ม|ลด|ปรับ|แก้|ลบ/;
// คำที่ไม่เปลี่ยนความหมายของคำถาม ตัดทิ้งได้ (คำยาวก่อน เพราะ "ของ" มี "ขอ" อยู่ข้างใน)
const FILLER = ['สรุป', 'ยอด', 'โฆษณา', 'แอด', 'ads', 'ค่าใช้จ่าย', 'ใช้เงิน', 'ใช้งบ', 'เท่าไหร่', 'เท่าไร', 'กี่บาท', 'รวม', 'ทั้งหมด', 'ย้อนหลัง', 'ล่าสุด', 'ที่ผ่านมา', 'ช่วย', 'ของ', 'ขอ', 'ดู', 'ให้', 'หน่อย', 'ครับ', 'ค่ะ', 'คะ', 'นะ', 'ไป'].sort((a, b) => b.length - a.length);
const fmt = v => Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
const thDate = d => new Date(d + 'T00:00:00Z').toLocaleDateString('th-TH', { day: 'numeric', month: 'short', timeZone: 'UTC' });

// คืน { period, platforms } หรือ { unknown: ส่วนที่ไม่เข้าใจ }
function parse(text, today, addDays) {
  let rest = text.toLowerCase();
  const found = [], platforms = [];
  const take = (re, fn) => { rest = rest.replace(re, (...m) => { fn(m); return ' '; }); };
  const oneDay = (label, n) => () => found.push({ label, from: addDays(today, -n), to: addDays(today, -n), days: 1 });
  take(/เมื่อวานซืน/g, oneDay('เมื่อวานซืน', 2));
  take(/เมื่อวาน(นี้)?/g, oneDay('เมื่อวาน', 1));
  take(/วันนี้/g, oneDay('วันนี้', 0));
  take(/(\d+)\s*วัน/g, m => { const n = Number(m[1]); found.push({ label: ` ${n} วันล่าสุด (ไม่รวมวันนี้)`, from: addDays(today, -Math.min(n, 91)), to: addDays(today, -1), days: n }); });
  take(/google/g, () => platforms.push('google'));
  take(/meta|facebook|เฟซบุ๊ก/g, () => platforms.push('meta'));
  for (const w of FILLER) rest = rest.split(w).join(' ');
  rest = rest.replace(/[\s?!.,"'()]+/g, ' ').trim();
  if (rest) return { unknown: rest };
  if (found.length > 1) return { unknown: 'หลายช่วงเวลาในข้อความเดียว' };
  if (found[0] && (found[0].days < 1 || found[0].days > 90)) return { unknown: `${found[0].days} วัน` };
  if (!found.length) oneDay('เมื่อวาน', 1)();
  return { period: found[0], platforms };
}

// span = { first: วันแรกที่มีข้อมูล, synced: ดึงสำเร็จถึงวันไหน, lastSpend } · วันที่ดึงแล้วแต่ไม่มีแถว = ไม่ได้ใช้เงิน (Google ไม่ส่งแถวของวันนั้น · Meta อาจส่งแถวยอด 0)
function platformLine(name, report, p, span, unit) {
  const have = report.daily.filter(d => d.cost > 0).length, t = report.totals, first = span.first;
  const upTo = [span.synced, report.daily.at(-1)?.date].filter(Boolean).sort().at(-1) || null;
  if (!have && !t.conversions) {
    if (!upTo || !first || upTo < p.from || first > p.to) return `${name}: ยังไม่มีข้อมูลช่วงนี้${upTo ? ` (ดึงถึง ${thDate(upTo)})` : ''}`;
    return `${name}: ฿0 ไม่มีการใช้เงิน${span.lastSpend ? ` · ใช้เงินล่าสุด ${thDate(span.lastSpend)}` : ''}${upTo < p.to ? ` (ข้อมูลถึง ${thDate(upTo)})` : ''}`;
  }
  const notes = [have < p.days ? `ใช้เงิน ${have} จาก ${p.days} วัน` : null, first && first > p.from ? `ข้อมูลเริ่ม ${thDate(first)}` : null, upTo < p.to ? `ข้อมูลถึง ${thDate(upTo)}` : null].filter(Boolean);
  const cpa = t.conversions ? ` · เฉลี่ย ฿${fmt(t.cpa)}/${unit}` : '';
  return `${name}: ใช้ไป ฿${fmt(t.cost)} · ${t.link_clicks === undefined || t.link_clicks === null ? `${fmt(t.clicks)} คลิก` : `${fmt(t.link_clicks)} คลิกลิงก์`} · ${fmt(t.conversions)} ${unit}${cpa}${notes.length ? ` (${notes.join(' · ')})` : ''}`;
}

// คืน { summary, text } · summary = false คือไม่เข้าใจหรือทำไม่ได้
async function chatReply(text, { buildReport, socialReport, spanOf, today, addDays }) {
  if (ACTION.test(text)) return { summary: false, text: 'ยังสั่งแก้โฆษณาทางแชทไม่ได้ ไม่มีอะไรเปลี่ยน · ' + HELP };
  if (!/สรุป|ยอด|ใช้เงิน|ใช้งบ/.test(text)) return { summary: false, text: HELP };
  const { period: p, platforms, unknown } = parse(text, today, addDays);
  if (unknown) return { summary: false, text: `ไม่เข้าใจ "${unknown.slice(0, 60)}" จึงยังไม่ตอบตัวเลข · ${HELP}` };
  const q = { from: p.from, to: p.to, compare: 'none' }, want = k => !platforms.length || platforms.includes(k);
  const lines = [`สรุปยอด${p.label} (${p.days === 1 ? p.from : `${p.from} ถึง ${p.to}`})`];
  if (want('google')) lines.push(platformLine('Google Ads', await buildReport(q), p, await spanOf('google'), 'conversion'));
  if (want('meta')) lines.push(platformLine('Meta Ads', await socialReport('meta', q), p, await spanOf('meta'), 'คนทักแชท'));
  return { summary: true, text: lines.join('\n') };
}

module.exports = { chatReply };
