'use strict';
const $ = s => document.querySelector(s);
// ไอคอน Font Awesome จาก sprite ใน index.html (ตกแต่ง · ซ่อนจาก screen reader)
const ic = n => `<svg class="fa" aria-hidden="true"><use href="#fa-${n}"/></svg>`;
// สัญญาณดี/แย่: รูปทรงต่างกันด้วย ไม่พึ่งสีอย่างเดียว (มีข้อความกำกับทุกจุด)
const DOT_IC = { good: 'circle-check', warn: 'triangle-exclamation', bad: 'circle-xmark', none: 'circle-minus' };
const dot = t => `<svg class="fa i-${t}" aria-hidden="true"><use href="#fa-${DOT_IC[t]}"/></svg>`;
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (v, d = 0) => v === null || v === undefined || v === '' ? '-' : Number(v).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: 0 });
const baht = v => v === null || v === undefined ? '-' : '฿' + fmt(v, 2);
const pct = (v, d = 2) => v === null || v === undefined ? '-' : fmt(v * 100, d) + '%';
const when = iso => iso ? new Date(iso).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'medium' }) : '-';
const ago = iso => { if (!iso) return 'ไม่เคย'; const s = (Date.now() - Date.parse(iso)) / 1000; return s < 60 ? Math.max(0, Math.round(s)) + ' วินาทีที่แล้ว' : s < 3600 ? Math.round(s / 60) + ' นาทีที่แล้ว' : s < 86400 ? Math.round(s / 3600) + ' ชม.ที่แล้ว' : Math.round(s / 86400) + ' วันที่แล้ว'; };
const STATUS_TH = { pending: 'รออนุมัติ', approved: 'อนุมัติแล้ว รอ n8n', executing: 'กำลังยิง', applied: 'สำเร็จ', simulated: 'จำลองสำเร็จ', failed: 'ล้มเหลว', stale: 'stale', rejected: 'ปฏิเสธ', expired: 'หมดอายุ', success: 'สำเร็จ', retried: 'ลองซ้ำ', good: 'ดี', warn: 'เฝ้าดู', bad: 'แย่', none: '-', opportunity: 'โอกาส' };
const pill = (s, label) => `<span class="pill s-${esc(s)}">${esc(label ?? STATUS_TH[s] ?? s)}</span>`;
const sub = t => t ? `<span class="sub">${esc(t)}</span>` : '';

let S = null; // /ui/state
let tab = 'overview', days = 7, platform = 'google', propFilter = '', logView = 'api', replyTo = null;
let lastDataSig = '';

async function api(path, body) {
  const r = await fetch(path, body === undefined ? { cache: 'no-cache' } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({ ok: false, error: 'HTTP ' + r.status }));
  if (!r.ok || j.ok === false) throw new Error(j.error || 'HTTP ' + r.status);
  return j;
}
function toast(t, ms = 3500) { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => el.hidden = true, ms); }
function whText(wh) { return wh.error ? `ส่ง webhook ${wh.event} ไม่สำเร็จ: ${wh.error}` : `ส่ง webhook ${wh.event} → n8n ตอบ HTTP ${wh.status}`; }

// ---------- building blocks ----------
const panel = (title, body, extra = '') => `<section class="panel"><h2>${title}${extra}</h2>${body}</section>`;
const kpi = (label, value, subline = '') => `<div class="kpi"><div class="label">${esc(label)}</div><div class="value">${value}</div><div class="sub">${subline}</div></div>`;
// heads: 'ชื่อ' | { t, n } (n = ตัวเลข ชิดขวา) · คอลัมน์แรกเป็น row header · data-label ใช้ตอนตารางแคบจนแปลงเป็นการ์ด
function table(label, heads, rows) {
  const H = heads.map(h => typeof h === 'string' ? { t: h } : h);
  const th = H.map(h => `<th scope="col"${h.n ? ' class="n"' : ''}>${esc(h.t)}</th>`).join('');
  const body = rows.map(r => `<tr>${r.map((c, i) => i === 0 ? `<th scope="row">${c}</th>` : `<td data-label="${esc(H[i].t)}"${H[i].n ? ' class="n"' : ''}>${c}</td>`).join('')}</tr>`).join('');
  return `<div class="table-wrap" tabindex="0" role="region" aria-label="${esc(label)}"><table><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table></div>`;
}
const empty = t => `<div class="empty">${t}</div>`;

// ---------- navigation ----------
let propId = '';
function go(name, arg) {
  tab = name;
  if (name === 'proposal') { propId = arg || propId; lastPropSig = ''; }
  const navName = name === 'proposal' ? 'proposals' : name;
  document.querySelectorAll('#nav button').forEach(b => { if (b.dataset.tab === navName) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  document.querySelectorAll('.view').forEach(s => s.hidden = s.id !== 'tab-' + name);
  if (name === 'data') { lastDataSig = ''; loadData(); }
  if (name === 'settings') renderSettings();
  if (name === 'log') renderLog();
  if (name === 'chat' && S) refresh();
  renderActive(true);
  history.replaceState(null, '', '#' + name + (name === 'proposal' ? '/' + propId : ''));
  if (name === 'proposal') window.scrollTo(0, 0);
}
document.querySelectorAll('#nav button').forEach(b => b.onclick = () => go(b.dataset.tab));
function segment(sel, attr, cb) {
  document.querySelectorAll(sel + ' button').forEach(b => b.onclick = () => {
    document.querySelectorAll(sel + ' button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    cb(b.dataset[attr]);
  });
}
segment('#periodSeg', 'days', v => { days = Number(v); loadData(); });
segment('#propFilter', 'f', v => { propFilter = v; renderProposals(); });
// ตัวกรองคำขอ: ระดับ / แคมเปญ / ค้นหา / เรียง
let propLevel = '', propCamp = '', propSort = 'new', propQ = '', propQTimer;
segment('#propLevel', 'l', v => { propLevel = v; renderProposals(); });
$('#propCampaign').onchange = e => { propCamp = e.target.value; renderProposals(); };
$('#propSort').onchange = e => { propSort = e.target.value; renderProposals(); };
$('#propSearch').addEventListener('input', e => { clearTimeout(propQTimer); propQTimer = setTimeout(() => { propQ = e.target.value.trim().toLowerCase(); renderProposals(); }, 200); });
$('#propReset').onclick = () => {
  propLevel = propCamp = propQ = ''; propFilter = '';
  $('#propCampaign').value = ''; $('#propSearch').value = '';
  for (const sel of ['#propLevel', '#propFilter']) document.querySelectorAll(sel + ' button').forEach((b, i) => b.setAttribute('aria-pressed', String(i === 0)));
  renderProposals();
};
segment('#logSeg', 'l', v => { logView = v; renderLog(); });

// ---------- ข้อมูลโฆษณา: แถบควบคุม ----------
// campaign_id / ad_group_id = ขอบเขต (ยอดรวม กราฟ ตาราง) · status / conv / match_type / q = กรองแถวในตาราง (server กรองให้)
const FKEYS = ['campaign_id', 'ad_group_id', 'status', 'conv', 'match_type', 'q'];
const FLABEL = { campaign_id: 'แคมเปญ', ad_group_id: 'กลุ่ม', status: 'สถานะ', conv: 'Conversion', match_type: 'Match', q: 'ค้นหา' };
const CONV_TH = { with: 'มี conversion', without: 'ไม่มี conversion' };
const form = $('#dataFilters');
let filt = {}, optSig = '', qTimer = 0, lastOpts = {}, dataView = 'campaigns';
const sortState = {}; // table id → { index, dir } ที่ผู้ใช้เลือก จำไว้ข้ามการโหลดใหม่
const filterQs = () => FKEYS.filter(k => filt[k]).map(k => `&${k}=${encodeURIComponent(filt[k])}`).join('');
function readFilters() { filt = Object.fromEntries(FKEYS.map(k => [k, form.elements[k].value.trim()]).filter(([, v]) => v)); }
function clearFilters() { for (const k of FKEYS) form.elements[k].value = ''; filt = {}; }
form.addEventListener('submit', e => e.preventDefault());
form.addEventListener('change', e => {
  const n = e.target.name;
  if (n === 'platform') { platform = e.target.value; clearFilters(); loadData(); return; }
  if (!FKEYS.includes(n) || n === 'q') return;
  if (n === 'campaign_id') form.elements.ad_group_id.value = '';
  readFilters(); loadData();
});
form.addEventListener('input', e => { if (e.target.name !== 'q') return; clearTimeout(qTimer); qTimer = setTimeout(() => { readFilters(); loadData(); }, 300); });
form.addEventListener('reset', e => { e.preventDefault(); clearFilters(); loadData(); });
// ชิปตัวกรอง: กด × เพื่อเอาออกทีละตัว
$('#filterChips').addEventListener('click', e => {
  const b = e.target.closest('button[data-k]');
  if (!b) return;
  form.elements[b.dataset.k].value = '';
  if (b.dataset.k === 'campaign_id') form.elements.ad_group_id.value = '';
  readFilters(); loadData();
  (form.elements[b.dataset.k].closest('label').hidden ? form.elements.q : form.elements[b.dataset.k]).focus();
});
// คลิกชื่อแคมเปญ / กลุ่มในตาราง = กรองด้วยค่านั้น
$('#dataBody').addEventListener('click', e => {
  const b = e.target.closest('button[data-pick]');
  if (!b) return;
  form.elements[b.dataset.pick].value = b.dataset.v;
  if (b.dataset.pick === 'campaign_id') form.elements.ad_group_id.value = '';
  if (b.dataset.pick === 'ad_group_id') dataView = 'keywords';
  readFilters(); loadData();
});
function setOptions(sel, list, label) {
  const keep = filt[sel.name] || '';
  const first = sel.options[0].outerHTML;
  sel.innerHTML = first + list.map(o => `<option value="${esc(o.id)}">${esc(label(o))}</option>`).join('');
  if (keep && !list.some(o => String(o.id) === keep)) sel.insertAdjacentHTML('beforeend', `<option value="${esc(keep)}">${esc(keep)} (ไม่มีข้อมูลในช่วงนี้)</option>`);
  sel.value = keep;
}
const optName = (list, id) => (list || []).find(x => String(x.id) === String(id))?.name || id;
function chipText(k, v) {
  if (k === 'campaign_id') return optName(lastOpts.campaigns, v);
  if (k === 'ad_group_id') return optName(lastOpts.ad_groups, v);
  if (k === 'conv') return CONV_TH[v] || v;
  if (k === 'q') return `“${v}”`;
  return STATUS_EN[v] || v;
}
function syncFilters(r) {
  const o = lastOpts = r.options || {};
  form.querySelectorAll('[data-only]').forEach(el => el.hidden = el.dataset.only !== platform);
  // เลือกกลุ่มโดยไม่เลือกแคมเปญ: server หาแคมเปญให้ → ตั้งเมนูให้ตรง
  if (r.filters?.campaign_id && !filt.campaign_id) filt.campaign_id = r.filters.campaign_id;
  const groups = (o.ad_groups || []).filter(g => !filt.campaign_id || g.campaign_id === filt.campaign_id);
  const sig = JSON.stringify([platform, o, filt.campaign_id]);
  if (sig !== optSig) {
    optSig = sig;
    setOptions(form.elements.campaign_id, o.campaigns || [], c => c.name + (c.status && c.status !== 'ENABLED' ? ` · ${STATUS_EN[c.status] || c.status}` : ''));
    setOptions(form.elements.ad_group_id, groups, g => g.name + (filt.campaign_id ? '' : ` · ${optName(o.campaigns, g.campaign_id)}`));
    setOptions(form.elements.status, (o.statuses || []).map(s => ({ id: s })), s => STATUS_EN[s.id] || s.id);
    setOptions(form.elements.match_type, (o.match_types || []).map(s => ({ id: s })), s => s.id);
  }
  for (const k of FKEYS) { if (document.activeElement !== form.elements[k]) form.elements[k].value = filt[k] || ''; form.elements[k].closest('label').classList.toggle('active', !!filt[k]); }
  const active = FKEYS.filter(k => filt[k]);
  $('#filterChips').innerHTML = active.map(k => `<li><button type="button" class="chip" data-k="${k}" aria-label="เอาตัวกรอง ${esc(FLABEL[k])} ${esc(chipText(k, filt[k]))} ออก"><span class="k">${esc(FLABEL[k])}</span> ${esc(chipText(k, filt[k]))} <span aria-hidden="true" class="x">×</span></button></li>`).join('');
  $('#filterReset').hidden = active.length < 2;
  const scope = r.scope === 'ad_group' ? `กลุ่ม “${optName(o.ad_groups, filt.ad_group_id)}”` : r.scope === 'campaign' ? `แคมเปญ “${optName(o.campaigns, filt.campaign_id)}”` : 'ทั้งบัญชี';
  const cov = coverageText(r.coverage);
  $('#filterLine').innerHTML = `ตัวเลขด้านล่างเป็นของ <b>${esc(scope)}</b>` + (cov ? ` · ${cov} (${thRange(r.coverage.first, r.coverage.last)})` : '') + (active.some(k => !['campaign_id', 'ad_group_id'].includes(k)) ? ' · ตัวกรองแถวมีผลกับตารางเท่านั้น' : '');
}
const pick = (key, id, label) => `<button type="button" class="link" data-pick="${key}" data-v="${esc(id)}" title="ดูเฉพาะ ${esc(label)}">${esc(label)}</button>`;
// ค่าที่ Google ส่งมาเป็นรหัส แปลให้อ่านได้
const BIDDING_TH = { MAXIMIZE_CONVERSIONS: 'ประมูลแบบได้ลูกค้ามากสุด', MAXIMIZE_CONVERSION_VALUE: 'ประมูลแบบมูลค่ามากสุด', TARGET_CPA: 'ประมูลตาม CPA เป้าหมาย', TARGET_ROAS: 'ประมูลตาม ROAS เป้าหมาย', MANUAL_CPC: 'ตั้งราคาคลิกเอง (Manual CPC)', TARGET_SPEND: 'ประมูลแบบคลิกมากสุด', MAXIMIZE_CLICKS: 'ประมูลแบบคลิกมากสุด', TARGET_IMPRESSION_SHARE: 'ประมูลตามส่วนแบ่งการแสดงผล' };
const PRIMARY_TH = { ELIGIBLE: 'ทำงานปกติ', LIMITED: 'ถูกจำกัด', PAUSED: 'หยุด', PENDING: 'รอเริ่ม', NOT_ELIGIBLE: 'แสดงไม่ได้', ENDED: 'สิ้นสุดแล้ว', REMOVED: 'ลบแล้ว', MISCONFIGURED: 'ตั้งค่าผิด', LEARNING: 'กำลังเรียนรู้' };
const primaryBadge = v => v && v !== 'ELIGIBLE' ? `<span class="sub" title="สถานะจาก Google (primary status)">Google: ${esc(PRIMARY_TH[v] || v)}</span>` : '';
const AD_TYPE_TH = { RESPONSIVE_SEARCH_AD: 'Responsive Search', EXPANDED_TEXT_AD: 'Text (เก่า)', RESPONSIVE_DISPLAY_AD: 'Responsive Display', CALL_AD: 'โทร', IMAGE_AD: 'รูปภาพ' };
// ข้อความโฆษณา: โชว์หัวข้อ 2 อันแรก กดแล้วเห็นหัวข้อทั้งหมด + คำอธิบาย (ใช้ <details> หาด้วย Ctrl+F เจอแม้ยังไม่กาง)
const STRENGTH_TH = { EXCELLENT: ['good', 'ดีเยี่ยม'], GOOD: ['good', 'ดี'], AVERAGE: ['warn', 'ปานกลาง'], POOR: ['bad', 'ควรปรับ'], PENDING: ['none', 'รอประเมิน'] };
const strengthPill = v => v && STRENGTH_TH[v] ? ` <span class="tone t-${STRENGTH_TH[v][0]}" title="คะแนนคุณภาพโฆษณาจาก Google (Ad strength)">${esc(STRENGTH_TH[v][1])}</span>` : '';
function adCopy(r) {
  const h = r.headlines || [], d = r.descriptions || [];
  const title = esc(r.name || h.slice(0, 2).join(' | ') || 'โฆษณา ' + r.ad_id);
  if (!h.length && !d.length) return title + sub(r.ad_id);
  return `<details class="ad-copy"><summary>${title}${strengthPill(r.ad_strength)}</summary>
    <p class="lbl">หัวข้อ (${h.length})</p><ol class="ad-lines">${h.map(x => `<li>${esc(x)}</li>`).join('')}</ol>
    <p class="lbl">คำอธิบาย (${d.length})</p><ol class="ad-lines desc">${d.map(x => `<li>${esc(x)}</li>`).join('') || '<li class="muted">ไม่มี</li>'}</ol>
    ${sub(r.ad_id)}</details>`;
}
const urlLink = u => { if (!u) return '<span class="muted">-</span>'; try { const x = new URL(u); return `<a href="${esc(x.href)}" target="_blank" rel="noopener noreferrer">${esc(x.host + (x.pathname === '/' ? '' : x.pathname))}</a>`; } catch { return esc(u); } };
const STATUS_EN = { ENABLED: 'เปิด', PAUSED: 'หยุด', REMOVED: 'ลบแล้ว', ACTIVE: 'เปิด', ENABLE: 'เปิด', DISABLE: 'หยุด' };
const state = s => s ? `<span class="state s-${esc(String(s).toLowerCase())}">${esc(STATUS_EN[s] || s)}</span>` : '<span class="muted">-</span>';

// ---------- ตารางเรียงได้ (คลิกหัวคอลัมน์) ----------
// cols: { t, type: 'text' | 'number', sorted?: 'descending' } · rows: [[{ h: html, v: ค่าใช้เรียง }]] คอลัมน์แรกเป็น row header
const C = (h, v) => ({ h, v: v ?? '' });
function dataTable(id, caption, cols, rows, foot = '') {
  const cap = `cap-${id}`;
  const saved = sortState[id];
  const th = cols.map((c, i) => {
    const sort = saved ? (saved.index === i ? saved.dir : null) : c.sorted;
    return `<th scope="col" data-type="${c.type || 'text'}"${c.type === 'number' ? ' class="n"' : ''}${sort ? ` aria-sort="${sort}"` : ''}><button type="button" commandfor="${id}" command="--sort" aria-description="เรียงลำดับได้">${esc(c.t)}<svg class="sort-ico" viewBox="0 0 10 14" aria-hidden="true"><path class="up" d="M5 1 9 6H1z"/><path class="down" d="M5 13 1 8h8z"/></svg></button></th>`;
  }).join('');
  const body = rows.map(r => `<tr${r.cls ? ` class="${r.cls}"` : ''}>${r.map((c, i) => i === 0 ? `<th scope="row" data-value="${esc(c.v)}">${c.h}</th>` : `<td data-label="${esc(cols[i].t)}" data-value="${esc(c.v)}"${cols[i].type === 'number' ? ' class="n"' : ''}>${c.h}</td>`).join('')}</tr>`).join('');
  return `<div class="table-wrap" tabindex="0" role="region" aria-labelledby="${cap}"><table id="${id}"><caption id="${cap}" class="sr">${esc(caption)}</caption><thead><tr>${th}</tr></thead><tbody>${body}</tbody>${foot ? `<tfoot>${foot}</tfoot>` : ''}</table></div>`;
}
const collator = new Intl.Collator('th', { numeric: true, sensitivity: 'base' });
function orderRows(table, index, type, dir) {
  const f = dir === 'ascending' ? 1 : -1;
  const rows = [...table.tBodies[0].rows].map(row => {
    const raw = row.cells[index].dataset.value;
    return { row, v: type === 'number' ? (raw === '' || isNaN(Number(raw)) ? null : Number(raw)) : raw };
  });
  // ค่าว่าง (เช่น CPA ที่ไม่มี conversion) อยู่ท้ายเสมอ ไม่ว่าเรียงทางไหน
  rows.sort((a, b) => a.v === null ? (b.v === null ? 0 : 1) : b.v === null ? -1 : f * (type === 'number' ? a.v - b.v : collator.compare(a.v, b.v)));
  const tb = table.tBodies[0];
  for (const { row } of rows) (tb.moveBefore ? tb.moveBefore(row, null) : tb.append(row));
  return rows.length;
}
function sortBy(button) {
  const th = button.closest('th'), table = th.closest('table');
  const dir = th.getAttribute('aria-sort') === 'ascending' ? 'descending' : 'ascending';
  for (const h of table.tHead.rows[0].cells) h.removeAttribute('aria-sort');
  th.setAttribute('aria-sort', dir);
  sortState[table.id] = { index: th.cellIndex, dir };
  const n = orderRows(table, th.cellIndex, th.dataset.type, dir);
  $('#sortStatus').textContent = `เรียงตาม ${button.textContent.trim()} ${dir === 'ascending' ? 'น้อยไปมาก' : 'มากไปน้อย'} ${n} แถว`;
}
// คืนลำดับที่ผู้ใช้เลือกไว้หลังวาดตารางใหม่ (ข้อมูลมาเรียงตามค่าใช้จ่ายจาก server อยู่แล้ว)
function restoreSorts(root) {
  for (const table of root.querySelectorAll('table[id]')) {
    const s = sortState[table.id];
    if (s && table.tHead.rows[0].cells[s.index]) orderRows(table, s.index, table.tHead.rows[0].cells[s.index].dataset.type, s.dir);
  }
}
document.addEventListener('command', e => { if (e.command === '--sort') sortBy(e.source); }, true); // command ไม่ bubble → ฟังแบบ capture
if (!('commandForElement' in HTMLButtonElement.prototype)) {
  for (const id of ['#dataBody', '#proposalBody']) $(id).addEventListener('click', e => { const b = e.target.closest('button[command="--sort"]'); if (b) sortBy(b); });
}

// ---------- แท็บตาราง (แคมเปญ / กลุ่ม / คีย์เวิร์ด / คำค้น) ----------
function tabs(views) {
  if (!views.some(v => v.id === dataView)) dataView = views[0].id;
  const list = views.map(v => `<button type="button" role="tab" id="vt-${v.id}" data-view="${v.id}" aria-selected="${v.id === dataView}" tabindex="${v.id === dataView ? 0 : -1}">${esc(v.label)}<span class="count">${fmt(v.count)}</span></button>`).join('');
  const panels = views.map(v => `<div role="tabpanel" id="vp-${v.id}" aria-labelledby="vt-${v.id}"${v.id === dataView ? '' : ' hidden="until-found"'}><div class="tab-body">${v.note ? `<p class="small muted tab-note">${v.note}</p>` : ''}${v.html}</div></div>`).join('');
  return `<section class="panel tabbed" aria-label="ตารางข้อมูล"><div class="tablist" role="tablist" aria-label="ตารางข้อมูล">${list}</div>${panels}</section>`;
}
function selectView(id, focus) {
  const root = $('#dataBody');
  dataView = id;
  for (const t of root.querySelectorAll('[role="tab"]')) { const on = t.dataset.view === id; t.setAttribute('aria-selected', on); t.tabIndex = on ? 0 : -1; if (on && focus) t.focus(); if (on) t.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
  for (const p of root.querySelectorAll('[role="tabpanel"]')) { if (p.id === 'vp-' + id) p.removeAttribute('hidden'); else p.hidden = 'until-found'; }
}
$('#dataBody').addEventListener('click', e => { const t = e.target.closest('[role="tab"][data-view]'); if (t) selectView(t.dataset.view); });
$('#dataBody').addEventListener('keydown', e => {
  const t = e.target.closest('[role="tab"][data-view]');
  if (!t) return;
  const all = [...t.parentElement.querySelectorAll('[role="tab"]')], i = all.indexOf(t);
  const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: all.length - 1 }[e.key];
  if (next === undefined) return;
  e.preventDefault();
  selectView(all[(next + all.length) % all.length].dataset.view, true); // selection follows focus
});
// find-in-page เจอคำในแท็บที่ซ่อน → เปิดแท็บนั้น
$('#dataBody').addEventListener('beforematch', e => { const p = e.target.closest('[role="tabpanel"]'); if (p) selectView(p.id.slice(3)); }, true);
const rowsOr = (rows, render, emptyText) => rows.length ? render() : `<div class="empty small">${emptyText}</div>`;

// ---------- polling ----------
let lastPoll = 0, polling = false, pollAgain = false, chatWaitUntil = 0;
// หลังส่งข้อความในแชท ถามทุก 2 วิ จนบอทตอบ (ไม่เกิน 30 วิ) · หน้าแชทปกติ 5 วิ · หน้าอื่น 10 วิ
const pollMs = () => tab !== 'chat' ? 10000 : Date.now() < chatWaitUntil ? 2000 : 5000;
async function refresh() {
  if (polling) { pollAgain = true; return; }
  polling = true; lastPoll = Date.now();
  try {
    S = await api('/ui/state');
    renderConn();
    renderActive();
    const sig = JSON.stringify([S.counts, S.ingest_runs[0]?.id]);
    if (tab === 'data' && sig !== lastDataSig) loadData();
  } catch (e) { $('#conn').innerHTML = `<b><span class="dot off"></span> mock ไม่ตอบ</b><span class="detail">${esc(e.message)}</span>`; lastPoll = Date.now() + 20000; }
  finally { polling = false; if (pollAgain) { pollAgain = false; refresh(); } }
}
// poll เฉพาะตอนเปิดหน้าอยู่ (ความถี่ดู pollMs) · server ตอบ 304 ถ้าไม่มีอะไรเปลี่ยน · วาดใหม่เฉพาะส่วนที่ข้อมูลเปลี่ยน
setInterval(() => { if (!document.hidden && Date.now() - lastPoll >= pollMs() - 500) refresh(); }, 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
const fromHash = () => { const [h, arg] = location.hash.slice(1).split('/'); if (h && (h !== tab || (arg && arg !== propId)) && document.getElementById('tab-' + h)) go(h, arg && decodeURIComponent(arg)); };
window.addEventListener('hashchange', fromHash);
refresh().then(fromHash);

function renderConn() {
  const c = S.connection;
  $('#conn').innerHTML = `<b><span class="dot ${c.online ? 'on' : 'off'}"></span>n8n ${c.online ? 'ออนไลน์' : 'ออฟไลน์'}</b><span class="detail">เรียกล่าสุด ${esc(ago(c.last_seen))}</span><span class="detail">heartbeat ${esc(ago(c.last_heartbeat))}</span>`;
  $('#pendingBadge').hidden = !S.pending; $('#pendingBadge').textContent = S.pending;
}
// วาดใหม่เฉพาะเมื่อข้อมูลของหน้านั้นเปลี่ยน (ไม่งั้นการ์ดกระพริบ/เลื่อนหลุดทุกรอบ poll)
const drawn = {};
function changed(view, data) { const k = JSON.stringify(data); if (drawn[view] === k) return false; drawn[view] = k; return true; }
function renderActive(force) {
  if (!S) return;
  if (force) for (const k in drawn) delete drawn[k];
  if (tab === 'overview') renderOverview();
  if (tab === 'proposals' && changed('proposals', [S.proposals, S.group, propFilter])) renderProposals();
  if (tab === 'proposal') { const p = S.proposals.find(x => x.id === propId); const sig = JSON.stringify(p || null); if (sig !== lastPropSig) loadProposal(sig); }
  if (S.messages.at(-1)?.from === 'bot') chatWaitUntil = 0;
  if (tab === 'chat' && changed('chat', [S.messages, S.typing, S.group])) renderChat();
  if (tab === 'summaries' && changed('summaries', S.summaries)) renderSummaries();
  if (tab === 'log' && logView === 'wh') renderLog();
}

// ---------- overview ----------
// ---------- กล่องตัวเลขเวลาชี้กราฟ (เมาส์ / แตะ / ปุ่มลูกศรซ้ายขวา · Esc ปิด) ----------
// points = [{ t: หัวข้อ (วันที่), r: [[ชื่อ, ค่า, class?], ...] }] · x0/step = ตำแหน่งแท่งแรกและความกว้างต่อแท่ง (สัดส่วนของความกว้างกราฟ)
function hoverWrap(svg, points, x0, step, label, extra = '') {
  return `<div class="hover-chart" tabindex="0" aria-label="${esc(label)} · ชี้ที่กราฟหรือกดลูกศรซ้ายขวาเพื่อดูตัวเลขแต่ละวัน" data-x0="${x0}" data-step="${step}" data-points="${esc(JSON.stringify(points))}">${svg}${extra}<div class="hc-line" hidden></div><div class="hc-tip" role="status" aria-live="polite" hidden></div></div>`;
}
function hcShow(box, i) {
  const pts = box._pts || (box._pts = JSON.parse(box.dataset.points || '[]'));
  if (!pts.length) return;
  i = Math.max(0, Math.min(pts.length - 1, i)); box._i = i;
  const p = pts[i], x0 = Number(box.dataset.x0), st = Number(box.dataset.step), frac = x0 + st * i;
  const line = box.querySelector('.hc-line'), tip = box.querySelector('.hc-tip');
  line.style.insetInlineStart = (frac * 100) + '%'; line.style.inlineSize = (st * 100) + '%'; line.hidden = false;
  tip.innerHTML = `<p class="hc-t">${esc(p.t)}</p>` + p.r.map(([k, v, c]) => `<p class="hc-r ${c || ''}"><span>${esc(k)}</span><b>${esc(v)}</b></p>`).join('');
  tip.hidden = false;
  const w = box.clientWidth, tw = tip.offsetWidth, px = (frac + st / 2) * w;
  tip.style.insetInlineStart = (px + 14 + tw > w ? Math.max(0, px - 14 - tw) : px + 14) + 'px';
}
function hcHide(box) { for (const el of box.querySelectorAll('.hc-line, .hc-tip')) el.hidden = true; }
document.addEventListener('pointermove', e => {
  const box = e.target.closest?.('.hover-chart'); if (!box) return;
  const r = box.getBoundingClientRect();
  hcShow(box, Math.floor(((e.clientX - r.left) / r.width - Number(box.dataset.x0)) / Number(box.dataset.step)));
});
document.addEventListener('pointerout', e => { const box = e.target.closest?.('.hover-chart'); if (box && !box.contains(e.relatedTarget) && document.activeElement !== box) hcHide(box); });
document.addEventListener('focusin', e => { const box = e.target.closest?.('.hover-chart'); if (box === e.target) { const n = JSON.parse(box.dataset.points || '[]').length; hcShow(box, box._i ?? n - 1); } });
document.addEventListener('focusout', e => { if (e.target.classList?.contains('hover-chart')) hcHide(e.target); });
document.addEventListener('keydown', e => {
  const box = e.target.closest?.('.hover-chart'); if (box !== e.target) return;
  const n = (box._pts || JSON.parse(box.dataset.points || '[]')).length, i = box._i ?? n - 1;
  const to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: n - 1 }[e.key];
  if (to !== undefined) { e.preventDefault(); hcShow(box, to); } else if (e.key === 'Escape') hcHide(box);
});

// ---------- แนวโน้ม: ค่าใช้จ่าย / conversion / ต้นทุนต่อ conversion (แท่ง = รายวัน · เส้น = ค่าเฉลี่ย 7 วัน) ----------
const addDaysC = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
const pctChg = (a, b) => b ? (a - b) / b * 100 : null;
function fillDays(daily, from, to) {
  const m = new Map((daily || []).map(d => [d.date, d])), out = [];
  for (let d = from; d <= to; d = addDaysC(d, 1)) out.push(m.get(d) || { date: d, cost: 0, conversions: 0, clicks: 0, impressions: 0, missing: true });
  return out;
}
const sumK = (arr, k) => arr.reduce((a, d) => a + (Number(d[k]) || 0), 0);
// ค่าของช่วง: เงิน/conversion = ผลรวม · CPA = เงินรวม ÷ conversion รวม (ไม่ใช่เฉลี่ยของ CPA รายวัน)
const TREND = {
  cost: { label: 'ค่าใช้จ่าย', unit: baht, of: a => sumK(a, 'cost'), day: d => d.cost, inv: null, word: ['ใช้เงินมากขึ้น', 'ใช้เงินน้อยลง'] },
  conversions: { label: 'Conversions', unit: v => fmt(v, 1) + ' ครั้ง', of: a => sumK(a, 'conversions'), day: d => d.conversions, inv: false, word: ['conversion เพิ่มขึ้น', 'conversion ลดลง'] },
  impressions: { label: 'การแสดงผล (Impressions)', unit: v => fmt(v) + ' ครั้ง', of: a => sumK(a, 'impressions'), day: d => d.impressions, inv: false, word: ['โฆษณาแสดงมากขึ้น', 'โฆษณาแสดงน้อยลง'] },
  cpa: { label: 'ต้นทุนต่อ Conversion (CPA)', unit: baht, of: a => { const c = sumK(a, 'conversions'); return c ? sumK(a, 'cost') / c : null; }, day: d => d.conversions ? d.cost / d.conversions : null, inv: true, word: ['ต้นทุนต่อ conversion แพงขึ้น', 'ต้นทุนต่อ conversion ถูกลง'] }
};
// สรุปทิศทาง: 7 วันล่าสุด เทียบ 7 วันก่อนหน้า
function trendOf(days, key) {
  const T = TREND[key], last = days.slice(-7), prev = days.slice(-14, -7);
  const now = T.of(last), before = prev.length ? T.of(prev) : null, change = now !== null && before !== null ? pctChg(now, before) : null;
  const good = change === null || T.inv === null ? null : (T.inv ? change < 0 : change > 0);
  const flat = change !== null && Math.abs(change) < 3;
  const text = change === null ? 'ข้อมูลยังไม่พอเทียบ' : flat ? 'แทบไม่เปลี่ยน' : `${T.word[change > 0 ? 0 : 1]} ${fmt(Math.abs(change), 1)}%`;
  return { now, before, change, good: flat ? null : good, text };
}
// วันท้ายช่วงที่ยังไม่มีข้อมูล (เช่น เมื่อวานที่ยังไม่ได้ sync) ไม่นับ ไม่งั้นช่วงล่าสุดจะดูเหมือนยอดตก
const trimTail = days => { let n = days.length; while (n > 0 && days[n - 1].missing) n--; return days.slice(0, n); };
// ช่วงที่เลือกได้ = ช่วงสำเร็จรูปของ Google Ads (LAST_7_DAYS / LAST_14_DAYS / LAST_30_DAYS) + ไตรมาส 90 วัน · เทียบกับช่วงก่อนหน้าที่ยาวเท่ากัน
const TREND_PERIODS = [[7, '7 วัน'], [14, '14 วัน'], [30, '30 วัน (เดือน)'], [90, '90 วัน (ไตรมาส)']];
let trendN = Number(localStorage.getItem('trendN')) || 30;
const trendBoxes = {};
// ค่าที่เลือกแสดงในกราฟรวม (เริ่มต้น: เงินเทียบงบ + CPA)
// เส้นในกราฟรวม · สีผูกกับค่า (ไม่เปลี่ยนตามลำดับ) · เริ่มต้น: งบ + CPA
const TREND_KEYS = [['budget', 'งบต่อวันที่ตั้งไว้'], ['cost', 'ค่าใช้จ่ายจริง'], ['cpa', 'ต้นทุนต่อ Conversion (CPA)'], ['conversions', 'Conversions'], ['impressions', 'Impressions (การแสดงผล)']];
const LINE = {
  budget: { unit: baht, of: w => { const b = w.filter(d => d.daily_budget); return b.length ? sumK(b, 'daily_budget') / b.length : null; } },
  cost: { unit: baht, of: w => sumK(w, 'cost') / w.length },
  cpa: { unit: baht, of: w => { const c = sumK(w, 'conversions'); return c ? sumK(w, 'cost') / c : null; } },
  conversions: { unit: v => fmt(v, 1) + ' ครั้ง', of: w => sumK(w, 'conversions') / w.length },
  impressions: { unit: v => fmt(v) + ' ครั้ง', of: w => sumK(w, 'impressions') / w.length }
};
let trendShow = (localStorage.getItem('trendLines') || 'budget,cpa').split(',').filter(k => TREND_KEYS.some(t => t[0] === k));
if (!trendShow.length) trendShow = ['budget', 'cpa'];
document.addEventListener('click', e => {
  const b = e.target.closest('.trend-show button'); if (!b) return;
  const k = b.dataset.k, box = b.closest('.trend-panel').id;
  if (trendShow.includes(k) && trendShow.length === 1) return; // ต้องเหลืออย่างน้อย 1 กราฟ
  trendShow = trendShow.includes(k) ? trendShow.filter(x => x !== k) : TREND_KEYS.map(t => t[0]).filter(x => x === k || trendShow.includes(x));
  localStorage.setItem('trendLines', trendShow.join(','));
  loadTrend(box).then(() => document.querySelector(`#${box} .trend-show button[data-k="${k}"]`)?.focus());
});
// กล่องแนวโน้ม: วางที่ไหนก็ได้ (หน้าภาพรวม / หน้าข้อมูล) แล้วโหลดเอง · opts = { goal, campaign_id, ad_group_id, title }
function trendBox(id, opts) {
  trendBoxes[id] = opts;
  queueMicrotask(() => loadTrend(id));
  return `<section class="panel" id="${id}" aria-busy="true"><h2>${opts.title || ic('chart-line') + ' แนวโน้ม'}</h2><p class="muted">กำลังโหลด…</p></section>`;
}
async function loadTrend(id) {
  const el = document.getElementById(id), o = trendBoxes[id];
  if (!el || !o) return;
  const n = trendN, to = S?.compare?.date || addDaysC(new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10), -1);
  const from = addDaysC(to, -(2 * n - 1) - 6); // +6 วันไว้คิดเส้นค่าเฉลี่ย 7 วันของวันแรก
  const qs = (o.campaign_id ? `&campaign_id=${encodeURIComponent(o.campaign_id)}` : '') + (o.ad_group_id ? `&ad_group_id=${encodeURIComponent(o.ad_group_id)}` : '');
  try {
    const r = await api(`/ui/daily?from=${from}&to=${to}${qs}`);
    if (trendN !== n) return; // เปลี่ยนช่วงระหว่างโหลด
    el.outerHTML = trendHtml(id, o, n, trimTail(fillDays(r.daily, from, to)), r.first);
  } catch (e) { el.innerHTML = `<h2>${o.title || ic('chart-line') + ' แนวโน้ม'}</h2>` + empty('โหลดกราฟไม่ได้: ' + esc(e.message)); }
}
document.addEventListener('click', e => {
  const b = e.target.closest('.trend-seg button'); if (!b) return;
  trendN = Number(b.dataset.n); localStorage.setItem('trendN', String(trendN));
  for (const id of Object.keys(trendBoxes)) if (document.getElementById(id)) loadTrend(id);
});
// รวมเป็นสัปดาห์ (ช่วง 90 วัน) นับถอยจากวันล่าสุด ให้สัปดาห์สุดท้ายครบ 7 วันเสมอ
function bucketize(days, size) {
  const out = [];
  for (let end = days.length; end > 0; end -= size) {
    const part = days.slice(Math.max(0, end - size), end);
    out.unshift({ date: part[0].date, end: part.at(-1).date, cost: sumK(part, 'cost'), conversions: sumK(part, 'conversions'), clicks: sumK(part, 'clicks'), impressions: sumK(part, 'impressions'), daily_budget: sumK(part, 'daily_budget'), missing: part.every(d => d.missing), days: part.filter(d => !d.missing).length });
  }
  return out;
}
function trendHtml(id, o, n, all, firstDate) {
  const goal = Number(o.goal) || 0;
  const seg = `<div class="seg trend-seg" role="group" aria-label="ช่วงแนวโน้ม">${TREND_PERIODS.map(([d, l]) => `<button type="button" data-n="${d}" aria-pressed="${d === n}">${esc(l)}</button>`).join('')}</div>`;
  const head = `<h2>${o.title || ic('chart-line') + ' แนวโน้ม'}</h2>${seg}`;
  if (all.length < n) return `<section class="panel trend-panel" id="${id}">${head}<p class="muted">ข้อมูลยังไม่ถึง ${n} วัน</p></section>`;
  const cur = all.slice(-n), prev = all.slice(-2 * n, -n);
  const prevHave = prev.filter(d => !d.missing).length, prevOk = prev.length === n && prevHave >= n * 0.8;
  const weekly = n >= 90, size = weekly ? 7 : 1;
  const ctx = { n, cur, prev, prevOk, weekly, size, all, goal };
  const chips = `<div class="seg trend-show" role="group" aria-label="เลือกเส้นที่จะแสดง">${TREND_KEYS.map(([k, l]) => `<button type="button" data-k="${k}" aria-pressed="${trendShow.includes(k)}"><i class="sw s-${k}" aria-hidden="true"></i>${esc(l)}</button>`).join('')}</div>`;
  const range = `${thRange(cur[0].date, cur.at(-1).date)} เทียบ ${prev.length ? thRange(prev[0].date, prev.at(-1).date) : '-'}`;
  const note = prevOk ? '' : `<p class="note warn">ช่วงก่อนหน้ามีข้อมูล ${prevHave} จาก ${n} วัน${firstDate ? ` (ข้อมูลเริ่ม ${esc(thDate(firstDate))})` : ''} จึงยังเทียบไม่ได้ · ${2 * n <= 180 ? 'import W1 รุ่นใหม่ (ดึงยอดแคมเปญย้อนหลัง 180 วัน) แล้วกด Manual Run (Sync) อีกครั้งจะเทียบได้' : 'รอข้อมูลเพิ่ม'}</p>`;
  return `<section class="panel trend-panel" id="${id}">${head}
    <p class="small muted">${esc(range)} · ${weekly ? 'แท่งละ 1 สัปดาห์' : 'แท่งละ 1 วัน'}</p>${note}
    ${o.cards ? `<div class="trend-grid">${['cost', 'conversions', 'cpa', 'impressions'].map(k => trendCard2(k, ctx)).join('')}</div>` : `${verdictLine(ctx)}
    ${chips}
    ${comboChart(ctx)}`}
    <p class="small muted foot">${o.cards ? `แท่งจาง = ช่วงก่อนหน้า · แท่งเข้ม = ช่วงล่าสุด · เส้น = ${weekly ? 'ยอดรายสัปดาห์' : 'ค่าเฉลี่ย 7 วัน'}${goal ? ` · เส้นประ = CPA เป้าหมาย ${baht(goal)}` : ''} · ` : ''}<b>Conversion</b> = ครั้งที่คนทำสิ่งที่ตั้งเป็นเป้าหมายใน Google Ads หลังเห็นโฆษณา เช่น โทร ทักแชท หรือกรอกฟอร์ม (นับเป็นครั้ง ไม่ใช่จำนวนคน)${o.cards ? '' : ` · อ่านกราฟ: ทุกเส้นเทียบกับค่าเฉลี่ยของตัวเองในช่วงก่อนหน้า (เส้น 100) · เส้นขึ้น = มากกว่าเดิม · เส้นประตั้ง = จุดเริ่มช่วงล่าสุด · ${weekly ? 'จุดละ 1 สัปดาห์' : 'แต่ละจุด = ค่าเฉลี่ย 7 วันย้อนหลัง'} · ตัวอย่าง: เส้นงบขึ้นแล้วเส้น conversion ขึ้นตาม = เพิ่มงบแล้วได้ conversion เพิ่ม · เส้น CPA ลง = ต้นทุนต่อ conversion ถูกลง${o.ad_group_id ? ' · งบตั้งที่ระดับแคมเปญ จึงไม่แสดงเส้นงบของกลุ่มโฆษณา' : ' · เส้นงบ = งบ/วันที่ตั้งไว้ (งบย้อนหลังก่อนเริ่มเก็บประวัติเป็นค่างบปัจจุบัน เพราะ Google ส่งมาแค่ค่าล่าสุด)'}`}</p>
  </section>`;
}
function trendChange(key, c) {
  const T = TREND[key], now = T.of(c.cur), before = c.prevOk ? T.of(c.prev) : null;
  const change = now !== null && before !== null ? pctChg(now, before) : null;
  const flat = change !== null && Math.abs(change) < 3;
  const good = change === null || flat || T.inv === null ? null : (T.inv ? change < 0 : change > 0);
  const text = change === null ? 'ยังเทียบไม่ได้' : flat ? 'แทบไม่เปลี่ยน' : `${T.word[change > 0 ? 0 : 1]} ${fmt(Math.abs(change), 1)}%`;
  return { now, before, change, text, tone: good === null ? 'flat' : good ? 'up' : 'down', arrow: change === null ? '' : change > 0 ? '▲' : change < 0 ? '▼' : '•' };
}
// ประโยคสรุป: ใช้เงินเปลี่ยนไปแบบนี้ แล้ว conversion / CPA ตามไปไหม
function verdictLine(c) {
  const s = trendChange('cost', c), v = trendChange('conversions', c), a = trendChange('cpa', c);
  if (s.change === null || v.change === null) return '';
  if (v.now < 10 || v.before < 10) return '<p class="trend-verdict"><b>' + dot('none') + ' Conversions น้อยกว่า 10 ครั้งในช่วงใดช่วงหนึ่ง ยังสรุปไม่ได้</b></p>';
  const up = s.change >= 5, down = s.change <= -5;
  const head = up ? (v.change >= s.change - 3 ? dot('good') + ' ใช้เงินเพิ่ม และ conversion เพิ่มตาม' : v.change > 3 ? dot('warn') + ' ใช้เงินเพิ่ม conversion เพิ่มแต่ไม่ทันเงิน' : dot('bad') + ' ใช้เงินเพิ่ม แต่ conversion ไม่เพิ่ม')
    : down ? (v.change >= s.change + 3 ? dot('good') + ' ใช้เงินน้อยลง conversion ลดน้อยกว่า (คุ้มขึ้น)' : dot('bad') + ' ใช้เงินน้อยลง และ conversion ลดมากกว่าเงินที่ลด')
    : (v.change > 3 ? dot('good') + ' ใช้เงินเท่าเดิม แต่ได้ conversion เพิ่ม' : v.change < -3 ? dot('bad') + ' ใช้เงินเท่าเดิม แต่ conversion ลดลง' : dot('warn') + ' เงินและ conversion แทบไม่เปลี่ยน');
  const budget = a => a.filter(d => !d.missing && d.daily_budget).map(d => d.daily_budget);
  const nb = budget(c.cur), pb = budget(c.prev), avg = x => x.reduce((n, y) => n + y, 0) / x.length;
  const bt = !nb.length || !pb.length ? '' : Math.abs(pctChg(avg(nb), avg(pb))) < 1 ? ` · งบ/วันไม่เปลี่ยน (${baht(avg(nb))})` : ` · งบ/วัน ${baht(avg(pb))} → ${baht(avg(nb))}`;
  return `<p class="trend-verdict"><b>${head}</b><br><span class="small">เงิน ${s.arrow}${fmt(Math.abs(s.change), 1)}% · conversion ${v.arrow}${fmt(Math.abs(v.change), 1)}%${a.change === null ? '' : ` · CPA ${a.arrow}${fmt(Math.abs(a.change), 1)}%`}${bt}</span><br><span class="small muted">Conversions ของวันล่าสุดอาจเพิ่มอีก เพราะบางคนติดต่อหลังคลิกโฆษณาไปหลายวัน</span></p>`;
}
function trendCard2(key, c) {
  const T = TREND[key], d = trendChange(key, c);
  const goalNote = key === 'cpa' && c.goal && d.now !== null ? ` · ${d.now <= c.goal ? '✅ ถึงเป้า' : 'ยังสูงกว่าเป้า'} ${baht(c.goal)}` : '';
  return `<section class="trend-card" aria-label="แนวโน้ม${esc(T.label)}">
    <header><h3>${esc(T.label)}</h3><span class="trend-word ${d.tone}">${d.arrow} ${esc(d.text)}</span></header>
    <p class="trend-num"><b>${d.now === null ? '-' : T.unit(d.now)}</b> <span class="muted small">${c.n} วันล่าสุด · ก่อนหน้า ${d.before === null ? '-' : T.unit(d.before)}${goalNote}</span></p>
    ${trendSvg(key, c)}
  </section>`;
}
// กราฟแท่งทีละค่า (การ์ดในหน้าข้อมูล): แท่ง = รายวัน/รายสัปดาห์ · เส้น = ค่าเฉลี่ย 7 วัน · เส้นประ = เป้า CPA
function trendSvg(key, c) {
  const T = TREND[key], W = 600, H = 160, L = 4, R = 4, Tp = 8, B = 20;
  const shown = [...c.prev, ...c.cur], prevLen = c.prev.length;
  const bars = c.weekly ? [...bucketize(c.prev, 7).map(b => ({ ...b, isPrev: true })), ...bucketize(c.cur, 7)] : shown.map((d, i) => ({ ...d, isPrev: i < prevLen }));
  const val = b => b.missing ? null : T.day(b);
  const off = c.all.length - shown.length;
  const line = c.weekly ? bars.map(val) : shown.map((_, i) => { const j = off + i, w = c.all.slice(Math.max(0, j - 6), j + 1).filter(d => !d.missing); return j >= 6 && w.length >= 5 ? T.of(w) / (key === 'cpa' ? 1 : w.length) : null; });
  const vals = bars.map(val).filter(v => v !== null), lv = line.filter(v => v !== null);
  const goal = key === 'cpa' ? c.goal : 0;
  const ref = Math.max(0, ...lv, goal || 0);
  const max = key === 'cpa' && ref ? ref * 1.8 : Math.max(1, ...vals, ...lv) * 1.08;
  const nb = bars.length, bw = (W - L - R) / nb;
  const y = v => H - B - (Math.min(v, max) / max) * (H - B - Tp), x = i => L + i * bw + bw / 2;
  const tip = b => c.weekly ? thRange(b.date, b.end) : thDate(b.date) + ' ' + b.date.slice(0, 4);
  const rects = bars.map((b, i) => { const v = val(b); return v === null ? '' : `<rect class="tr-bar${b.isPrev ? ' prev' : ''}" x="${L + i * bw + bw * 0.16}" y="${y(v)}" width="${bw * 0.68}" height="${H - B - y(v)}" rx="1.5"/>`; }).join('');
  const pts = line.map((v, i) => v === null ? null : `${x(i)},${y(v)}`).filter(Boolean).join(' ');
  const splitAt = c.weekly ? bars.filter(b => b.isPrev).length : prevLen;
  const divider = splitAt ? `<line class="tr-split" x1="${L + splitAt * bw}" x2="${L + splitAt * bw}" y1="${Tp}" y2="${H - B}"/>` : '';
  const goalLine = goal ? `<line class="tr-goal" x1="${L}" x2="${W - R}" y1="${y(goal)}" y2="${y(goal)}"/>` : '';
  const labs = [[0, bars[0]], [splitAt, bars[splitAt]], [nb - 1, bars[nb - 1]]].filter(([, b]) => b).map(([i, b], k) => `<text class="axis" x="${k === 0 ? L : k === 2 ? W - R : L + i * bw}" y="${H - 5}" text-anchor="${k === 0 ? 'start' : k === 2 ? 'end' : 'middle'}">${esc(thDate(c.weekly && k === 2 ? b.end : b.date))}</text>`).join('');
  const points = bars.map((b, i) => {
    const v = val(b), rows = [[T.label, v === null ? 'ไม่มีข้อมูล' : T.unit(v)]];
    if (line[i] !== null && line[i] !== undefined) rows.push([c.weekly ? 'ยอดสัปดาห์' : 'เฉลี่ย 7 วัน', T.unit(line[i]), 'muted']);
    if (key === 'cpa' && !b.missing) rows.push(['ค่าใช้จ่าย · Conversions', `${baht(b.cost)} · ${fmt(b.conversions, 1)} ครั้ง`, 'muted']);
    if (goal) rows.push(['เป้าหมาย', baht(goal), 'muted']);
    return { t: tip(b) + (b.isPrev ? ' · ช่วงก่อนหน้า' : ''), r: rows };
  });
  return hoverWrap(`<svg class="chart tr-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${divider}${goalLine}${rects}<polyline class="tr-avg" points="${pts}"/>${labs}</svg>`, points, L / W, bw / W, `${T.label} ${c.n} วันล่าสุดเทียบช่วงก่อนหน้า`);
}
const SHORT = { budget: 'งบ/วัน', cost: 'ค่าใช้จ่าย', cpa: 'CPA', conversions: 'Conversions', impressions: 'Impressions' };
function comboChart(c) {
  const W = 1000, H = 260, Tp = 10, B = 22;
  const shown = [...c.prev, ...c.cur], off = c.all.length - shown.length;
  // จุดบนกราฟ: รายวัน = ค่าเฉลี่ย 7 วันย้อนหลัง (ลดความแกว่ง) · 90 วัน = รายสัปดาห์
  const slots = c.weekly
    ? [...bucketize(c.prev, 7).map(b => ({ ...b, isPrev: true })), ...bucketize(c.cur, 7)].map(b => ({ b, w: shown.filter(d => d.date >= b.date && d.date <= b.end && !d.missing) }))
    : shown.map((d, i) => { const j = off + i, w = c.all.slice(Math.max(0, j - 6), j + 1).filter(x => !x.missing); return { b: { ...d, isPrev: i < c.prev.length }, w: j >= 6 && w.length >= 5 ? w : [] }; });
  const base0 = c.prevOk ? c.prev.filter(d => !d.missing) : shown.filter(d => !d.missing).slice(0, 7);
  const lines = trendShow.map(k => {
    const base = LINE[k].of(base0), raw = slots.map(s => s.w.length ? LINE[k].of(s.w) : null);
    return { k, base, raw, idx: raw.map(v => v === null || !base ? null : v / base * 100) };
  });
  const all = lines.flatMap(l => l.idx).filter(v => v !== null);
  let lo = Math.min(100, ...all), hi = Math.max(100, ...all);
  const pad = Math.max(5, (hi - lo) * 0.12); lo = Math.max(0, lo - pad); hi += pad;
  const step = [5, 10, 20, 25, 50, 100].find(s => (hi - lo) / s <= 6) || 200;
  const n = slots.length, bw = W / n, x = i => (i + 0.5) * bw, y = v => Tp + (hi - v) / (hi - lo) * (H - Tp - B), pct = v => (y(v) / H * 100).toFixed(2) + '%';
  const ticks = []; for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) ticks.push(t);
  const grid = ticks.map(t => `<line class="${t === 100 ? 'ln-base' : 'grid-line'}" x1="0" x2="${W}" y1="${y(t)}" y2="${y(t)}"/>`).join('');
  const ylabs = ticks.map(t => `<span class="ln-y${t === 100 ? ' base' : ''}" style="top:${pct(t)}">${t === 100 ? '100 = ค่าเฉลี่ยช่วงก่อนหน้า' : (t > 100 ? '+' : '') + (t - 100) + '%'}</span>`).join('');
  const splitAt = slots.filter(s => s.b.isPrev).length;
  const divider = splitAt && splitAt < n ? `<line class="tr-split" x1="${splitAt * bw}" x2="${splitAt * bw}" y1="${Tp}" y2="${H - B}"/>` : '';
  const path = l => l.idx.map((v, i) => v === null ? '' : `${i && l.idx[i - 1] !== null ? 'L' : 'M'}${x(i)} ${y(v)}`).join('');
  const paths = lines.map(l => `<path class="ln s-${l.k}" d="${path(l)}"/>`).join('');
  const dateOf = s => c.weekly ? thRange(s.b.date, s.b.end) : thDate(s.b.date);
  const xl = [0, splitAt, n - 1].filter((v, i, a) => v < n && a.indexOf(v) === i).map(i => `<span class="ln-x" style="left:${(x(i) / W * 100).toFixed(2)}%">${esc(c.weekly && i === n - 1 ? thDate(slots[i].b.end) : thDate(slots[i].b.date))}</span>`).join('');
  // ป้ายท้ายเส้น (ชื่อ + เปลี่ยนไปกี่ %) · ดันไม่ให้ทับกัน
  const ends = lines.map(l => { const i = l.idx.findLastIndex(v => v !== null); return { l, v: i < 0 ? null : l.idx[i] }; }).filter(e => e.v !== null).map(e => ({ ...e, top: y(e.v) / H * 100 })).sort((a, b) => a.top - b.top);
  for (let i = 1; i < ends.length; i++) ends[i].top = Math.max(ends[i].top, ends[i - 1].top + 9);
  const label = k => TREND_KEYS.find(t => t[0] === k)[1];
  const endLabs = ends.map(e => `<span class="ln-end" style="top:${e.top.toFixed(2)}%"><i class="sw s-${e.l.k}"></i>${esc(SHORT[e.l.k])} <b>${e.v >= 100 ? '+' : ''}${fmt(e.v - 100, 0)}%</b></span>`).join('');
  const points = slots.map((s, i) => ({ t: dateOf(s) + (s.b.isPrev ? ' · ช่วงก่อนหน้า' : ''), r: lines.map(l => [label(l.k) + (c.weekly ? '' : ' (เฉลี่ย 7 วัน)'), l.raw[i] === null ? 'ไม่มีข้อมูล' : `${LINE[l.k].unit(l.raw[i])} · ${l.idx[i] >= 100 ? '+' : ''}${fmt(l.idx[i] - 100, 0)}%`]) }));
  const svg = `<svg class="chart ln-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${grid}${divider}${paths}</svg>${ylabs}${xl}`;
  const table = `<details class="ln-table"><summary class="small muted">ดูเป็นตาราง</summary><div class="table-wrap"><table><thead><tr><th>${c.weekly ? 'สัปดาห์' : 'วัน'}</th>${lines.map(l => `<th>${esc(label(l.k))}</th>`).join('')}</tr></thead><tbody>${slots.map((s, i) => `<tr><td>${esc(dateOf(s))}</td>${lines.map(l => `<td>${l.raw[i] === null ? '-' : LINE[l.k].unit(l.raw[i])}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>`;
  return `<div class="ln-wrap">${hoverWrap(svg, points, 0, 1 / n, `กราฟรวม ${lines.map(l => label(l.k)).join(' / ')} เทียบค่าเฉลี่ยช่วงก่อนหน้า`)}<div class="ln-ends" aria-hidden="true">${endLabs}</div></div>${table}`;
}

// ---------- ภาพรวม: ดูหน้าเดียวรู้เรื่อง ----------
const timeLeft = iso => { const s = (Date.parse(iso) - Date.now()) / 1000; return s <= 0 ? 'หมดแล้ว' : s < 3600 ? Math.round(s / 60) + ' นาที' : Math.round(s / 3600) + ' ชม.'; };
let ovSig = '', ovData = null, ovBusy = false;
async function renderOverview() {
  if (!S || ovBusy) return;
  const to = S.compare?.date || S.ingest_runs.find(r => r.status === 'success')?.to;
  const dataSig = JSON.stringify([to, S.ingest_runs[0]?.id, S.counts]);
  if (to && dataSig !== ovData?.sig) {
    ovBusy = true;
    try {
      const from = addDaysC(to, -29);
      const [rep, cmp] = await Promise.all([api(`/ui/report?platform=google&from=${from}&to=${to}&compare=previous`), api('/ui/compare?platform=google&window=7')]);
      ovData = { sig: dataSig, rep, cmp, from, to };
    } catch (e) { $('#overviewBody').innerHTML = empty('โหลดภาพรวมไม่ได้: ' + esc(e.message)); return; } finally { ovBusy = false; }
  }
  const sig = JSON.stringify([ovData?.sig, S.proposals.map(p => [p.id, p.status]), S.summaries[0]?.id, S.connection.online, S.group.members.length, S.settings.goal]);
  if (sig === ovSig && $('#overviewBody').childElementCount) return;
  ovSig = sig;
  $('#overviewBody').innerHTML = overviewHtml(ovData);
  restoreSorts($('#overviewBody'));
}
function overviewHtml(o) {
  const c = S.connection, run = S.ingest_runs[0], goal = Number(S.settings?.goal?.target_cpa) || 0;
  const status = `<p class="ov-status">
    <span><span class="dot ${c.online ? 'on' : 'off'}"></span> n8n ${c.online ? 'ออนไลน์' : 'ออฟไลน์'}</span>
    <span>ดึงข้อมูลล่าสุด ${run ? esc(ago(run.received_at)) + ' ' + pill(run.status) : 'ยังไม่เคย'}</span>
    ${S.accounts[0] ? `<span>บัญชี ${esc(S.accounts[0].name || '')}</span>` : ''}
    ${S.proposals.some(x => x.simulated) ? '<span>🧪 การ์ดล่าสุดเป็นโหมดจำลอง: กดอนุมัติแล้วยังไม่แก้ Google จริง</span>' : ''}</p>`;
  if (!o) return status + empty('ยังไม่มีข้อมูลโฆษณา<br>กด <b>Manual Run (Sync)</b> ใน n8n เพื่อดึงข้อมูลครั้งแรก');
  const r = o.rep, days = trimTail(fillDays(r.daily, o.from, o.to));
  const last = days.slice(-7), prev = days.slice(-14, -7);
  const v = { cost: TREND.cost.of(last), conv: TREND.conversions.of(last), cpa: TREND.cpa.of(last), clicks: sumK(last, 'clicks'), impr: sumK(last, 'impressions') };
  const p = { cost: TREND.cost.of(prev), conv: TREND.conversions.of(prev), cpa: TREND.cpa.of(prev), clicks: sumK(prev, 'clicks'), impr: sumK(prev, 'impressions') };
  const ctr = (cl, im) => im ? cl / im : null, cvr = (cv, cl) => cl ? cv / cl : null;
  const cpaTone = v.cpa === null ? null : !goal ? null : v.cpa <= goal ? 'good' : v.cpa <= goal * (Number(S.settings.kpi?.cpa_warn_ratio) || 1.3) ? 'warn' : 'bad';
  const tc = trendOf(days, 'cost'), tv = trendOf(days, 'conversions'), ta = trendOf(days, 'cpa');

  // 1) สรุปเป็นประโยค
  const verdictTone = ta.good === false || tv.good === false ? 'warn' : ta.good || tv.good ? 'good' : 'none';
  const headline = `<section class="panel story t-${verdictTone}">
    <p class="eyebrow">สรุป 7 วันล่าสุด (${esc(thRange(last[0].date, last.at(-1).date))}) เทียบ 7 วันก่อนหน้า</p>
    <h2>${tv.good === true && ta.good !== false ? dot('good') + ' ได้ conversion มากขึ้น ต้นทุนไม่แพงขึ้น' : ta.good === false && tv.good !== true ? dot('bad') + ' ต้นทุนต่อ conversion แพงขึ้น' : tv.good === false ? dot('warn') + ' conversion ลดลง' : ta.good === true ? dot('good') + ' ต้นทุนต่อ conversion ถูกลง' : dot('none') + ' ทรงตัว'}</h2>
    <p>ใช้เงิน <b>${baht(v.cost)}</b> (${esc(tc.text)}) ได้ conversion <b>${fmt(v.conv, 1)} ครั้ง</b> (${esc(tv.text)}) ตกครั้งละ <b>${baht(v.cpa)}</b> (${esc(ta.text)})${goal ? ` · เป้าหมาย ${baht(goal)} ${cpaTone === 'good' ? '✅ ถึงเป้าแล้ว' : `ยังขาดอีก ${baht(v.cpa - goal)} ต่อราย`}` : ''}</p>
  </section>`;

  // 2) ตัวเลขหลัก 7 วัน
  const k = (label, val, now, before, inv, extra = '') => kpi(label, val, `${chg(pctChg(now, before), inv)} <span class="muted">vs 7 วันก่อน</span>${extra}`);
  const cards = `<div class="grid ov-kpis">
    ${k('ค่าใช้จ่าย 7 วัน', baht(v.cost), v.cost, p.cost, null)}
    ${k('Conversions 7 วัน', fmt(v.conv, 1), v.conv, p.conv, false)}
    ${k('ต้นทุนต่อ Conversion (CPA)', baht(v.cpa), v.cpa, p.cpa, true, goal ? ` ${toneBox(cpaTone)} เป้า ${baht(goal)}` : '')}
    ${k('คลิก 7 วัน', fmt(v.clicks), v.clicks, p.clicks, false)}
    ${k('คนเห็นแล้วกด (CTR)', pct(ctr(v.clicks, v.impr)), ctr(v.clicks, v.impr), ctr(p.clicks, p.impr), false)}
    ${k('คลิกแล้วเกิด conversion', pct(cvr(v.conv, v.clicks)), cvr(v.conv, v.clicks), cvr(p.conv, p.clicks), false)}
  </div>`;

  // 3) เรื่องที่ต้องดู
  const alerts = [...(o.cmp.alerts || []).map(a => ({ level: a.level, message: a.message, from: 'วันล่าสุดเทียบเฉลี่ย 7 วัน' })),
    ...(r.rule_findings || []).map(f => ({ level: f.level === 'opportunity' ? 'warn' : f.level, message: f.message, from: '30 วัน' }))]
    .sort((a, b) => (a.level === 'bad' ? 0 : 1) - (b.level === 'bad' ? 0 : 1)).slice(0, 8);
  const alertHtml = alerts.length ? `<ul class="ov-list">${alerts.map(a => `<li>${toneBox(a.level === 'bad' ? 'bad' : 'warn')} ${esc(a.message)} <span class="muted small">· ${esc(a.from)}</span></li>`).join('')}</ul>` : '<p class="muted">✅ ไม่มีเรื่องผิดปกติ</p>';

  // 4) คำขอรออนุมัติ
  const pend = S.proposals.filter(x => x.status === 'pending').sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const pendHtml = pend.length ? `<ul class="ov-list">${pend.slice(0, 6).map(x => { const a = actionOf(x); return `<li><a href="#proposal/${encodeURIComponent(x.id)}"><span class="act act-${a.tone}">${a.icon} ${esc(a.verb)}</span> ${esc(a.target)}</a> <span class="muted small">· ${esc(x.campaign_name || '')} · คะแนน ${esc(x.score ?? '-')} · เหลือ ${esc(timeLeft(x.expires_at))}</span></li>`; }).join('')}</ul>${pend.length > 6 ? `<p class="small muted">และอีก ${pend.length - 6} ใบ</p>` : ''}<p class="small foot"><a href="#proposals">ดูคำขอทั้งหมด →</a></p>` : '<p class="muted">ไม่มีคำขอรออนุมัติ</p>';
  const memberWarn = S.group.members.length ? '' : '<div class="note warn">ยังไม่มีสมาชิกกลุ่ม Ads Agent จึงยังกดอนุมัติไม่ได้ (เพิ่มที่หน้าตั้งค่า)</div>';

  // 5) แคมเปญ 30 วัน
  const camps = (r.campaigns || []).filter(x => x.cost > 0);
  const campTbl = camps.length ? dataTable('t-ov-camps', 'แคมเปญ 30 วัน', [{ t: 'แคมเปญ' }, { t: 'งบ/วัน', type: 'number' }, { t: 'ค่าใช้จ่าย', type: 'number', sorted: 'descending' }, { t: 'conversion', type: 'number' }, { t: 'CPA', type: 'number' }, { t: 'เทียบเป้า', type: 'number' }, { t: 'ขึ้นจริง', type: 'number' }, { t: 'ไม่ขึ้นเพราะงบ', type: 'number' }, { t: 'ไม่ขึ้นเพราะอันดับ', type: 'number' }],
    camps.map(x => [C(esc(x.name) + primaryBadge(x.primary_status), x.name), C(baht(x.daily_budget), x.daily_budget), C(baht(x.cost), x.cost), C(fmt(x.conversions, 1), x.conversions), C(baht(x.cpa), x.cpa),
      C(goal ? toneBox(x.cpa === null ? 'bad' : x.cpa <= goal ? 'good' : x.cpa <= goal * 1.3 ? 'warn' : 'bad') : '-', x.cpa ?? 1e9), C(pct(x.search_impr_share, 1), x.search_impr_share), C(pct(x.search_budget_lost_is, 1), x.search_budget_lost_is), C(pct(x.search_rank_lost_is, 1), x.search_rank_lost_is)]))
    + '<p class="small muted foot">ขึ้นจริง = โฆษณาได้แสดงกี่ % ของครั้งที่มีสิทธิ์ · ไม่ขึ้นเพราะงบ สูง + CPA ดี = เพิ่มงบแล้วน่าจะได้ conversion เพิ่ม</p>' : '<p class="muted">ไม่มีแคมเปญที่ใช้เงินในช่วงนี้</p>';

  // 6) คำค้นดี / เปลืองเงิน
  const good = (r.search_terms || []).filter(t => t.conversions >= 2 && t.cpa !== null).sort((a, b) => a.cpa - b.cpa).slice(0, 6);
  const goodHtml = good.length ? `<ul class="ov-list">${good.map(t => `<li>${dot('good')} <b>${esc(t.search_term)}</b> <span class="muted small">· conversion ${fmt(t.conversions, 1)} ครั้ง · ตกครั้งละ ${baht(t.cpa)} · ${esc(t.ad_group_name || '')}</span></li>`).join('')}</ul>` : '<p class="muted">ยังไม่มีคำค้นที่ได้ conversion ≥ 2 ครั้ง</p>';
  const waste = [...(r.keywords || []).filter(x => !(x.conversions > 0) && x.cost > 0).map(x => ({ name: x.text, what: 'คีย์เวิร์ด', cost: x.cost, clicks: x.clicks })),
    ...(r.wasted_search_terms || []).map(x => ({ name: x.search_term, what: 'คำค้น', cost: x.cost, clicks: x.clicks }))].sort((a, b) => b.cost - a.cost).slice(0, 6);
  const wasteHtml = waste.length ? `<ul class="ov-list">${waste.map(x => `<li>${dot('bad')} <b>${esc(x.name)}</b> <span class="muted small">· ${esc(x.what)} · ใช้ ${baht(x.cost)} · คลิก ${fmt(x.clicks)} · ยังไม่ได้ conversion</span></li>`).join('')}</ul>` : '<p class="muted">✅ ไม่มีคำที่ใช้เงินแต่ไม่ได้ conversion</p>';

  // 7) สรุปจาก AI ล่าสุด
  const sum = S.summaries[0];
  const aiHtml = sum ? `<p class="small muted">${esc(when(sum.created_at))} · ช่วง ${esc(sum.period_from || '-')} ถึง ${esc(sum.period_to || '-')}</p><div class="ov-ai">${esc(sum.body || '')}</div><p class="small foot"><a href="#summaries">ดูบทสรุปทั้งหมด →</a></p>` : '<p class="muted">ยังไม่มี (AI ทำงานทุกวันจันทร์ 08:00 หรือกด Manual Run (AI))</p>';

  // 8) สถานะระบบ (ย่อไว้)
  const hb = c.heartbeat_body ? Object.entries(c.heartbeat_body).map(([kk, vv]) => `<code>${esc(kk)}=${esc(typeof vv === 'object' ? JSON.stringify(vv) : vv)}</code>`).join(' ') : '';
  const sys = `<details class="panel"><summary>⚙️ สถานะระบบ (สำหรับคนดูแล)</summary>
    <p class="small">ฐานข้อมูล <code>${esc(S.config.db_file)}</code> · n8n เรียกล่าสุด ${esc(ago(c.last_seen))} · heartbeat ${c.last_heartbeat ? esc(when(c.last_heartbeat)) + ' ' + hb : 'ยังไม่เคย'}</p>
    ${S.accounts.length ? table('บัญชีโฆษณา', ['ชื่อ', 'สกุลเงิน', 'time zone'], S.accounts.map(a => [esc(a.name), esc(a.currency_code), esc(a.time_zone)])) : ''}
    ${S.ingest_runs.length ? table('รอบดึงข้อมูล', ['เวลา', 'ช่วง', 'สถานะ', { t: 'แถว', n: 1 }, { t: 'ใช้เวลา', n: 1 }, 'error'], S.ingest_runs.slice(0, 8).map(x => [esc(when(x.received_at)), `${esc(x.from || '-')} → ${esc(x.to || '-')}`, pill(x.status), fmt(x.rows_upserted), x.duration_ms != null ? fmt(x.duration_ms / 1000, 1) + ' วิ' : '-', esc(x.error || '')])) : ''}
  </details>`;

  return `${status}${memberWarn}
    ${headline}
    ${cards}
    ${trendBox('trend-ov', { goal, title: ic('chart-line') + ' แนวโน้ม' })}
    <div class="ov-two">${panel(`${ic('triangle-exclamation')} เรื่องที่ต้องดู <span class="count">${fmt(alerts.length)}</span>`, alertHtml)}${panel(`${ic('hourglass-half')} รออนุมัติ <span class="count">${fmt(pend.length)}</span>`, pendHtml)}</div>
    ${panel(ic('layer-group') + ' แคมเปญ 30 วัน', campTbl)}
    <div class="ov-two">${panel(ic('circle-check') + ' คำค้นที่ได้ conversion ถูกที่สุด', goodHtml)}${panel(ic('circle-exclamation') + ' ใช้เงินแต่ยังไม่ได้ conversion (30 วัน)', wasteHtml)}</div>
    ${panel(ic('robot') + ' สรุปจาก AI ล่าสุด', aiHtml)}
    ${sys}`;
}

// ---------- data ----------
function period() {
  const y = new Date(Date.now() + 7 * 3600e3 - 864e5).toISOString().slice(0, 10);
  return { from: new Date(Date.parse(y) - (days - 1) * 864e5).toISOString().slice(0, 10), to: y };
}
async function loadData() {
  if (!S) return;
  lastDataSig = JSON.stringify([S.counts, S.ingest_runs[0]?.id]);
  const { from, to } = period();
  $('#periodLabel').textContent = `${from} ถึง ${to} · นับถึงเมื่อวาน (เวลาไทย) · เทียบกับ ${days} วันก่อนหน้า`;
  $('#dataBody').setAttribute('aria-busy', 'true');
  try {
    const want = platform + filterQs();
    const r = platform === 'google' ? await api(`/ui/report?from=${from}&to=${to}${filterQs()}`) : (await api(`/ui/social?from=${from}&to=${to}${filterQs()}`))[platform];
    if (want !== platform + filterQs()) return; // ตัวกรองเปลี่ยนระหว่างรอ: รอบใหม่จะวาดเอง
    syncFilters(r);
    if (platform === 'google') renderGoogle(r); else renderSocial(r);
    restoreSorts($('#dataBody'));
  } catch (e) { $('#dataBody').innerHTML = empty('โหลดไม่ได้: ' + esc(e.message)); }
  finally { $('#dataBody').removeAttribute('aria-busy'); }
}
const thDate = d => new Date(d + 'T00:00:00Z').toLocaleDateString('th-TH', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const thRange = (a, b) => a === b ? thDate(a) : `${thDate(a)} – ${thDate(b)}`;
// วันที่ไม่มีข้อมูลในช่วงที่เลือก รวมเป็นช่วงต่อเนื่อง [{from,to,start,len}] (start = ลำดับวันในช่วง)
function missingRuns(c, from0) {
  const from = from0 || period().from, have = new Set(c?.dates || []), runs = [];
  for (let i = 0; i < (c?.days || 0); i++) {
    const d = new Date(Date.parse(from) + i * 864e5).toISOString().slice(0, 10);
    if (have.has(d)) continue;
    const last = runs.at(-1);
    if (last && last.start + last.len === i) { last.len++; last.to = d; } else runs.push({ from: d, to: d, start: i, len: 1 });
  }
  return runs;
}
const coverageText = c => c && c.days_with_data && c.days_with_data < c.days ? `มีข้อมูล ${fmt(c.days_with_data)} จาก ${fmt(c.days)} วัน` : '';
function delta(v, inverse) {
  if (v === null || v === undefined) return '<span class="muted">ไม่มีข้อมูลช่วงก่อน</span>';
  const good = inverse ? v < 0 : v > 0;
  return `<span class="delta ${v === 0 || inverse === null ? 'flat' : good ? 'up' : 'down'}">${v > 0 ? '▲' : v < 0 ? '▼' : '•'} ${fmt(Math.abs(v), 1)}%</span> <span class="muted">vs ช่วงก่อน</span>`;
}
const kpis = list => `<div class="kpis">${list.join('')}</div>`;
const LEVEL_TH = { bad: 'แย่', warn: 'เฝ้าดู', opportunity: 'โอกาส' };
function findingsList(r) {
  const f = r.rule_findings;
  const target = r.goal.target_cpa ? baht(r.goal.target_cpa) : null;
  const item = x => `<li class="finding ${esc(x.level)}"><span class="lv">${esc(LEVEL_TH[x.level] || x.level)}</span><span>${esc(x.message)}</span></li>`;
  const body = !f.length ? '<p class="muted">ไม่พบอะไรผิดปกติในขอบเขตนี้</p>'
    : `<ul class="findings">${f.slice(0, 5).map(item).join('')}</ul>${f.length > 5 ? `<details class="more"><summary>ดูอีก ${f.length - 5} รายการ</summary><ul class="findings">${f.slice(5).map(item).join('')}</ul></details>` : ''}`;
  return panel(`สิ่งที่ Rule Engine เจอ <span class="count">${fmt(f.length)}</span>`, body + `<p class="small muted foot">เป้า CPA: ${target || 'ยังไม่ตั้ง (หน้าตั้งค่า → goal.target_cpa)'}</p>`);
}
function renderGoogle(r) {
  const t = r.totals, c = t.change_pct || {};
  if (!r.options.campaigns.length) { $('#dataBody').innerHTML = empty(`ยังไม่มีข้อมูลแคมเปญใน ${days} วันนี้<br>ลองเลือก 30 หรือ 90 วัน หรือรอ workflow n8n ส่ง <code>/ingest/campaigns</code>`); return; }
  const none = 'ไม่มีรายการที่ตรงกับตัวกรอง';
  const hasTarget = !!r.goal.target_cpa;
  const cpaCols = hasTarget ? [{ t: 'เทียบเป้า CPA' }] : [];
  const cpaCell = x => hasTarget ? [C(pill(x.cpa_status), { good: 1, warn: 2, bad: 3, none: 4 }[x.cpa_status] ?? 4)] : [];
  const m = (v, d = 0) => C(fmt(v, d), v), money = v => C(baht(v), v), per = (v, d = 2) => C(pct(v, d), v);
  const rc = r.row_counts;
  const views = [
    { id: 'campaigns', label: 'แคมเปญ', count: r.campaigns.length, html: rowsOr(r.campaigns, () => dataTable('t-campaigns', 'แคมเปญ', [{ t: 'แคมเปญ' }, { t: 'สถานะ' }, { t: 'งบ/วัน', type: 'number' }, { t: 'ค่าใช้จ่าย', type: 'number', sorted: 'descending' }, { t: 'Impr.', type: 'number' }, { t: 'คลิก', type: 'number' }, { t: 'CTR', type: 'number' }, { t: 'CPC', type: 'number' }, { t: 'Conv.', type: 'number' }, { t: 'CPA', type: 'number' }, { t: 'ส่วนแบ่งการแสดงผล', type: 'number' }, { t: 'เสียเพราะงบ', type: 'number' }, { t: 'เสียเพราะอันดับ', type: 'number' }, { t: 'ขึ้นด้านบน', type: 'number' }, { t: 'ขึ้นบนสุด', type: 'number' }, ...cpaCols],
      r.campaigns.map(x => [C(pick('campaign_id', x.campaign_id, x.name) + sub([x.campaign_id, x.channel_type, BIDDING_TH[x.bidding_strategy_type] || x.bidding_strategy_type].filter(Boolean).join(' · ')), x.name), C(state(x.status) + primaryBadge(x.primary_status), x.status), money(x.daily_budget), money(x.cost), m(x.impressions), m(x.clicks), per(x.ctr), money(x.cpc), m(x.conversions, 3), money(x.cpa), per(x.search_impr_share, 1), per(x.search_budget_lost_is, 1), per(x.search_rank_lost_is, 1), per(x.top_impr_pct, 1), per(x.abs_top_impr_pct, 1), ...cpaCell(x)])), none), note: 'ส่วนแบ่งการแสดงผล = ขึ้นจริงกี่ % จากครั้งที่มีสิทธิ์ขึ้น · เสียเพราะงบ/อันดับ = ส่วนที่ไม่ได้ขึ้นเพราะงบรายวันหมด หรือคะแนน/ราคาประมูลสู้ไม่ได้ · ขึ้นด้านบน/บนสุด = อยู่เหนือผลค้นหาปกติ / อันดับ 1' },
    { id: 'ad_groups', label: 'กลุ่มโฆษณา', count: r.ad_groups.length, html: r.options.ad_groups.length ? rowsOr(r.ad_groups, () => dataTable('t-adgroups', 'กลุ่มโฆษณา', [{ t: 'กลุ่มโฆษณา' }, { t: 'แคมเปญ' }, { t: 'สถานะ' }, { t: 'ค่าใช้จ่าย', type: 'number', sorted: 'descending' }, { t: 'Impr.', type: 'number' }, { t: 'คลิก', type: 'number' }, { t: 'CTR', type: 'number' }, { t: 'CPC', type: 'number' }, { t: 'Conv.', type: 'number' }, { t: 'Conv. rate', type: 'number' }, { t: 'CPA', type: 'number' }, { t: 'ขึ้นด้านบน', type: 'number' }, { t: 'ขึ้นบนสุด', type: 'number' }, ...cpaCols],
      r.ad_groups.map(x => [C(pick('ad_group_id', x.ad_group_id, x.name) + sub(x.ad_group_id), x.name), C(pick('campaign_id', x.campaign_id, x.campaign_name || x.campaign_id), x.campaign_name), C(state(x.status), x.status), money(x.cost), m(x.impressions), m(x.clicks), per(x.ctr), money(x.cpc), m(x.conversions, 3), per(x.cvr), money(x.cpa), per(x.top_impr_pct, 1), per(x.abs_top_impr_pct, 1), ...cpaCell(x)])), none) : empty('ยังไม่มี <code>/ingest/ad-groups</code>') },
    { id: 'keywords', label: 'คีย์เวิร์ด', count: rc.keywords[0], note: rc.keywords[0] > 200 ? `แสดง 200 คำแรกที่ใช้เงินมากที่สุด จาก ${fmt(rc.keywords[0])} คำ · กรองหรือค้นหาเพื่อดูคำอื่น` : '', html: rc.keywords[1] || Object.keys(filt).length ? rowsOr(r.keywords, () => dataTable('t-keywords', 'คีย์เวิร์ด', [{ t: 'คีย์เวิร์ด' }, { t: 'Match' }, { t: 'สถานะ' }, { t: 'กลุ่ม' }, { t: 'ค่าใช้จ่าย', type: 'number', sorted: 'descending' }, { t: 'Impr.', type: 'number' }, { t: 'คลิก', type: 'number' }, { t: 'CTR', type: 'number' }, { t: 'CPC', type: 'number' }, { t: 'Conv.', type: 'number' }, { t: 'Conv. rate', type: 'number' }, { t: 'CPA', type: 'number' }, ...cpaCols],
      r.keywords.map(x => [C(esc(x.text) + sub(x.criterion_id), x.text), C(esc(x.match_type || ''), x.match_type), C(state(x.status), x.status), C(pick('ad_group_id', x.ad_group_id, x.ad_group_name || x.ad_group_id), x.ad_group_name), money(x.cost), m(x.impressions), m(x.clicks), per(x.ctr), money(x.cpc), m(x.conversions, 3), per(x.cvr), money(x.cpa), ...cpaCell(x)])), none) : empty('ยังไม่มี <code>/ingest/keywords</code>') },
    { id: 'ads', label: 'โฆษณา', count: (rc.ads || [0])[0], html: (rc.ads || [0, 0])[1] || Object.keys(filt).length ? rowsOr(r.ads || [], () => dataTable('t-ads', 'โฆษณา', [{ t: 'โฆษณา' }, { t: 'ชนิด' }, { t: 'สถานะ' }, { t: 'กลุ่ม' }, { t: 'หน้าปลายทาง' }, { t: 'ค่าใช้จ่าย', type: 'number', sorted: 'descending' }, { t: 'Impr.', type: 'number' }, { t: 'คลิก', type: 'number' }, { t: 'CTR', type: 'number' }, { t: 'Conv.', type: 'number' }, { t: 'Conv. rate', type: 'number' }, { t: 'CPA', type: 'number' }, ...cpaCols],
      r.ads.map(x => [C(adCopy(x), x.name), C(esc(AD_TYPE_TH[x.ad_type] || x.ad_type || '-'), x.ad_type), C(state(x.status), x.status), C(pick('ad_group_id', x.ad_group_id, x.ad_group_name || x.ad_group_id), x.ad_group_name), C(urlLink(x.final_url), x.final_url), money(x.cost), m(x.impressions), m(x.clicks), per(x.ctr), m(x.conversions, 3), per(x.cvr), money(x.cpa), ...cpaCell(x)])), none) : empty('ยังไม่มีข้อมูลโฆษณา: import W1 รุ่นใหม่ (มี Fetch Ad Daily) แล้วรัน Sync อีกครั้ง') },
    { id: 'terms', label: 'คำค้นหา', count: (rc.search_terms || [0])[0], note: `คำที่คนพิมพ์ค้นจริงใน Google ก่อนโฆษณาขึ้น (ไม่ใช่คีย์เวิร์ดที่เราตั้ง) · เรียงตามค่าใช้จ่าย${(rc.search_terms || [0])[0] > 200 ? ` · แสดง 200 คำแรกจาก ${fmt(rc.search_terms[0])} คำ กรองหรือค้นหาเพื่อดูคำอื่น` : ''}`, html: rowsOr(r.search_terms || [], () => dataTable('t-terms', 'คำค้นหา', [{ t: 'คำค้นหา' }, { t: 'กลุ่ม' }, { t: 'แคมเปญ' }, { t: 'ค่าใช้จ่าย', type: 'number', sorted: 'descending' }, { t: 'คลิก', type: 'number' }, { t: 'Impr.', type: 'number' }, { t: 'Conv.', type: 'number' }, { t: 'CPA', type: 'number' }],
      r.search_terms.map(x => [C(esc(x.search_term), x.search_term), C(x.ad_group_id ? pick('ad_group_id', x.ad_group_id, x.ad_group_name || x.ad_group_id) : '-', x.ad_group_name), C(x.campaign_id ? pick('campaign_id', x.campaign_id, x.campaign_name || x.campaign_id) : '-', x.campaign_name), money(x.cost), m(x.clicks), m(x.impressions), m(x.conversions, 3), money(x.cpa)])), (r.row_counts?.search_terms || [0, 0])[1] ? 'ไม่มีคำค้นที่ตรงกับตัวกรอง' : 'ยังไม่มีข้อมูลคำค้น (รัน Sync ก่อน)') },
    { id: 'wasted', label: 'คำค้นไม่มี conversion', count: r.wasted_search_terms.length, note: `คลิก ≥ ${esc(r.benchmarks.wasted_min_clicks)} แต่ไม่มี conversion · 50 คำแรกตามค่าใช้จ่าย`, html: rowsOr(r.wasted_search_terms, () => dataTable('t-wasted', 'คำค้นหาที่ไม่มี conversion', [{ t: 'คำค้นหา' }, { t: 'กลุ่ม' }, { t: 'ค่าใช้จ่าย', type: 'number', sorted: 'descending' }, { t: 'คลิก', type: 'number' }, { t: 'Impr.', type: 'number' }],
      r.wasted_search_terms.map(x => { const g = optName(r.options.ad_groups, x.ad_group_id); return [C(esc(x.search_term), x.search_term), C(x.ad_group_id ? pick('ad_group_id', x.ad_group_id, g) : '-', g), money(x.cost), m(x.clicks), m(x.impressions)]; })), 'ไม่มีคำค้นที่เข้าเกณฑ์') }
  ];
  $('#dataBody').innerHTML = `
    ${kpis([
      kpi('ค่าใช้จ่าย', baht(t.cost), delta(c.cost, true)), kpi('Conversions', fmt(t.conversions, 3), delta(c.conversions)),
      kpi('CPA', baht(t.cpa), delta(c.cpa, true)), kpi('คลิก', fmt(t.clicks), delta(c.clicks)),
      kpi('Impressions', fmt(t.impressions), delta(c.impressions)), kpi('CTR', pct(t.ctr), delta(c.ctr)),
      kpi('มูลค่า conversion', baht(t.conversions_value), delta(c.conversions_value)), kpi('ROAS', t.roas ?? '-', delta(c.roas))])}
    ${trendBox('trend-data', { cards: true, goal: r.goal.target_cpa, campaign_id: filt.campaign_id, ad_group_id: filt.ad_group_id, title: ic('chart-line') + ' แนวโน้ม' + (filt.ad_group_id ? ' · กลุ่มที่เลือก' : filt.campaign_id ? ' · แคมเปญที่เลือก' : ' · ทั้งบัญชี') })}
    <div class="split">${panel('ค่าใช้จ่ายและ conversion รายวัน', chart(r.daily, r.coverage))}${findingsList(r)}</div>
    ${tabs(views)}`;
}
// กราฟรายวัน: ค่าใช้จ่าย กับ conversion แยกสองแถวบนแกนวันเดียวกัน (ไม่ซ้อนสองสเกลในกราฟเดียว)
// ทำด้วย HTML/CSS: ตัวหนังสือคมทุกขนาดจอ · ช่วงสั้นมีตัวเลขบนแท่ง · เส้นประ = ค่าเฉลี่ยต่อวัน
const WEEKDAY_TH = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];
function chart(daily, cov, from0) {
  if (!daily.length) return '<div class="muted">-</div>';
  const from = from0 || period().from, n = cov?.days || daily.length;
  const dateAt = i => new Date(Date.parse(from) + i * 864e5).toISOString().slice(0, 10);
  const byDate = new Map(daily.map(d => [d.date, d]));
  const days = Array.from({ length: n }, (_, i) => ({ date: dateAt(i), d: byDate.get(dateAt(i)) || null }));
  const have = days.filter(x => x.d), showVal = n <= 14, step = n <= 14 ? 1 : n <= 31 ? 3 : 7;
  const row = (key, title, unit, short) => {
    const max = Math.max(...have.map(x => x.d[key]), 0) || 1, avg = have.length ? sumK(have.map(x => x.d), key) / have.length : 0;
    const best = have.length > 2 ? have.reduce((a, b) => (b.d[key] > a.d[key] ? b : a)).date : null;
    const cols = days.map(x => x.d
      ? `<div class="dc-col${x.date === best ? ' top' : ''}">${showVal ? `<span class="dc-val">${short(x.d[key])}</span>` : ''}<i style="block-size:${(x.d[key] / max * 100).toFixed(1)}%"></i></div>`
      : '<div class="dc-col none" title="ไม่มีข้อมูล"></div>').join('');
    return `<div class="dc-row dc-${key}"><p class="dc-head"><b>${title}</b> <span class="muted small">เฉลี่ย ${unit(avg)}/วัน · สูงสุด ${unit(max)}</span></p>
      <div class="dc-plot">${cols}<span class="dc-avg" style="inset-block-end:${(avg / max * 100).toFixed(1)}%"><em>เฉลี่ย</em></span></div></div>`;
  };
  const dates = days.map((x, i) => `<span>${i % step === 0 || i === n - 1 ? `${esc(thDate(x.date))}${n <= 14 ? `<small>${WEEKDAY_TH[new Date(x.date + 'T00:00:00Z').getUTCDay()]}</small>` : ''}` : ''}</span>`).join('');
  const points = days.map(x => ({ t: `${WEEKDAY_TH[new Date(x.date + 'T00:00:00Z').getUTCDay()]}. ${thDate(x.date)} ${x.date.slice(0, 4)}`, r: x.d
    ? [['ค่าใช้จ่าย', baht(x.d.cost)], ['Conversions', fmt(x.d.conversions, 2) + ' ครั้ง'], ['ต้นทุนต่อ Conversion', x.d.conversions ? baht(x.d.cost / x.d.conversions) : '-'], ['คลิก', fmt(x.d.clicks), 'muted'], ['Impressions', fmt(x.d.impressions), 'muted']]
    : [['ไม่มีข้อมูล', '-', 'muted']] }));
  const k = v => v >= 1000 ? '฿' + fmt(v / 1000, 1) + 'k' : '฿' + fmt(v, 0);
  const body = `<div class="dc" style="--n:${n}">${row('cost', 'ค่าใช้จ่าย', baht, k)}${row('conversions', 'Conversions', v => fmt(v, 1) + ' ครั้ง', v => fmt(v, 1))}<div class="dc-dates">${dates}</div></div>`;
  const runs = cov ? missingRuns(cov, from) : [];
  const summary = runs.length ? `มีข้อมูล ${fmt(cov.days_with_data)} จาก ${fmt(n)} วัน (${thRange(cov.first, cov.last)}) · ช่องลายทแยง = วันที่ยังไม่ได้ดึงข้อมูล` : `มีข้อมูลครบทั้ง ${fmt(n)} วัน`;
  return `<figure class="chart-fig">${hoverWrap(body, points, 0, 1 / n, `ค่าใช้จ่ายและ conversion รายวัน ${n} วัน`)}
    <figcaption class="small muted">${summary} · แท่งเข้ม = วันที่สูงสุด · ชี้ที่แท่งหรือกดลูกศรเพื่อดูตัวเลขของวันนั้น</figcaption></figure>`;
}
// ไม่มีแถวในช่วงนี้: บอกตามรอบ sync ล่าสุดจริง (ยังไม่เคย sync / sync ล้มเหลว / sync สำเร็จแต่แพลตฟอร์มไม่มียอด)
function socialEmpty(r) {
  const name = r.platform === 'meta' ? 'Meta' : 'TikTok', s = r.last_sync, path = r.platform === 'meta' ? 'meta/adsets' : 'tiktok/adgroups';
  const range = s?.date_from && s?.date_to ? ` ช่วง ${thRange(s.date_from, s.date_to)}` : '';
  if (!s) return empty(`ยังไม่เคย sync ข้อมูล ${name}<br>รอ workflow n8n ส่ง <code>/ingest/${path}</code>`);
  if (s.status !== 'success') return empty(`sync ${name} ล่าสุดล้มเหลว (${esc(ago(s.received_at))})<br><span class="small">${esc(String(s.error || 'ไม่มีรายละเอียด').slice(0, 240))}</span>`);
  if (!s.rows_upserted) return empty(`sync ${name} สำเร็จ ${esc(ago(s.received_at))}${range} แต่ ${name} ไม่มียอดโฆษณาเลย (0 แถว)<br><span class="small">เกิดได้เมื่อโฆษณายังไม่ได้แสดง เช่น บัญชี sandbox ที่ไม่ได้ปล่อยโฆษณาจริง</span>`);
  return empty(`ไม่มียอด ${name} ใน ${days} วันนี้<br><span class="small">sync ล่าสุด ${esc(ago(s.received_at))}${range} ได้ ${fmt(s.rows_upserted)} แถว ลองเลือกช่วงวันอื่น</span>`);
}
function renderSocial(r) {
  if (!r.row_counts.items[1] && !r.filters.campaign_id) { $('#dataBody').innerHTML = socialEmpty(r); return; }
  const t = r.totals, unit = r.platform === 'meta' ? 'Ad sets' : 'Ad groups';
  const m = (v, d = 0) => C(fmt(v, d), v), money = v => C(baht(v), v);
  $('#dataBody').innerHTML = `${kpis([kpi('Spend', baht(t.cost)), kpi('Results', fmt(t.conversions, 3)), kpi('Cost / result', baht(t.cpa)), kpi('ROAS', t.roas ?? '-'), kpi('คลิก', fmt(t.clicks)), kpi('Impressions', fmt(t.impressions))])}
    ${panel(`${unit} <span class="count">${fmt(r.items.length)}</span>`, rowsOr(r.items, () => dataTable('t-social', unit, [{ t: 'ชื่อ' }, { t: 'แคมเปญ' }, { t: 'สถานะ' }, { t: 'งบ/วัน', type: 'number' }, { t: 'Spend', type: 'number', sorted: 'descending' }, { t: 'คลิก', type: 'number' }, { t: 'Results', type: 'number' }, { t: 'Cost/result', type: 'number' }],
      r.items.map(x => [C(esc(x.name) + sub(x.id), x.name), C(x.campaign_id ? pick('campaign_id', x.campaign_id, x.campaign_name || x.campaign_id) : '-', x.campaign_name), C(state(x.status), x.status), money(x.daily_budget), money(x.cost), m(x.clicks), m(x.conversions, 3), money(x.cpa)])), 'ไม่มีรายการที่ตรงกับตัวกรอง'))}`;
}
// ลูกศร % เปลี่ยน (สีตามดี/แย่ · null = สีกลาง)
function chg(v, inverse) {
  if (v === null || v === undefined) return '<span class="muted">-</span>';
  const good = inverse ? v < 0 : v > 0;
  return `<span class="delta ${v === 0 || inverse === null ? 'flat' : good ? 'up' : 'down'}">${v > 0 ? '▲' : v < 0 ? '▼' : '•'} ${fmt(Math.abs(v), 1)}%</span>`;
}

// ---------- proposals ----------
const TYPE_TH = { add_keywords: 'เพิ่มคีย์เวิร์ด', add_negative_keywords: 'เพิ่ม negative keyword', pause_keyword: 'หยุดคีย์เวิร์ด', enable_keyword: 'เปิดคีย์เวิร์ด', pause_ad_group: 'หยุดกลุ่มโฆษณา', enable_ad_group: 'เปิดกลุ่มโฆษณา', set_campaign_budget: 'ปรับงบแคมเปญ', set_keyword_bid: 'ปรับ bid คีย์เวิร์ด', pause_campaign: 'หยุดแคมเปญ', pause_ad: 'หยุดโฆษณา' };
function what(p) {
  const v = p.approved || p.proposed || {};
  switch (p.type) {
    case 'set_campaign_budget': return `${p.campaign_name || p.campaign_id}: ${baht(p.before?.amount)} → ${baht(v.amount)} /วัน`;
    case 'set_keyword_bid': return `"${p.target_name || p.target_id}": ${baht(p.before?.cpc_bid)} → ${baht(v.cpc_bid)}`;
    case 'add_negative_keywords': return `${(v.keywords || []).length} คำ ระดับ ${v.level || (p.ad_group_id ? 'ad_group' : 'campaign')} · ${p.campaign_name || p.ad_group_name || p.campaign_id || p.ad_group_id}`;
    case 'pause_keyword': case 'enable_keyword': return `"${p.target_name || p.target_id}" · ${p.ad_group_name || p.ad_group_id}`;
    case 'pause_ad_group': case 'enable_ad_group': return `${p.ad_group_name || p.ad_group_id}`;
    default: return `${p.campaign_name || p.adset_name || p.adgroup_name || ''} ${p.before ? JSON.stringify(p.before) + ' → ' : ''}${JSON.stringify(v)}`;
  }
}
// หัวข้อการ์ด = "ทำอะไร กับอะไร" ให้เห็นชัดที่สุด (เช่น ⏸ หยุดคีย์เวิร์ด “พูลวิลล่าแนะนำ”)
const ACTION = {
  pause_keyword: ['⏸', 'หยุดคีย์เวิร์ด', 'bad'], enable_keyword: ['▶', 'เปิดคีย์เวิร์ด', 'good'],
  pause_ad_group: ['⏸', 'หยุดกลุ่มโฆษณา', 'bad'], enable_ad_group: ['▶', 'เปิดกลุ่มโฆษณา', 'good'],
  pause_campaign: ['⏸', 'หยุดแคมเปญ', 'bad'], pause_ad: ['⏸', 'หยุดโฆษณา', 'bad'],
  set_campaign_budget: ['💰', 'ปรับงบรายวัน', 'brand'], set_keyword_bid: ['🎯', 'ปรับราคาประมูลคีย์เวิร์ด', 'brand'],
  add_negative_keywords: ['🚫', 'เพิ่มคำเชิงลบ', 'warn'], add_keywords: ['➕', 'เพิ่มคีย์เวิร์ด', 'good']
};
const PLATFORM_TH = { google: 'Google Ads', meta: 'Meta', tiktok: 'TikTok' };
// ระดับที่คำขอแตะ (ป้ายบนการ์ด)
const SCOPE_TH = { campaign: 'ระดับแคมเปญ', ad_group: 'ระดับกลุ่มโฆษณา', keyword: 'ระดับคีย์เวิร์ด', ad: 'ระดับโฆษณา' };
const SCOPE_IC = { campaign: 'bullhorn', ad_group: 'folder', keyword: 'key', ad: 'rectangle-ad' };
const levelOf = p => p.level || ({ set_campaign_budget: 'campaign', pause_campaign: 'campaign', pause_ad_group: 'ad_group', enable_ad_group: 'ad_group', pause_ad: 'ad' }[p.type] || (/keyword/.test(p.type) ? 'keyword' : 'campaign'));
function actionOf(p) {
  const [icon, verb, tone] = ACTION[p.type] || ['🔧', TYPE_TH[p.type] || p.type, 'brand'];
  const v = p.approved || p.proposed || {};
  let target = '', change = '';
  if (p.type === 'set_campaign_budget') { target = p.campaign_name || p.campaign_id; change = `${baht(p.before?.amount)} → ${baht(v.amount)} ต่อวัน`; }
  else if (p.type === 'set_keyword_bid') { target = `“${p.target_name || p.target_id}”`; change = `${baht(p.before?.cpc_bid)} → ${baht(v.cpc_bid)}`; }
  else if (p.type === 'add_negative_keywords') { target = `${fmt((v.keywords || []).length)} คำ`; }
  else if (p.type === 'add_keywords') { target = `${fmt((v.keywords || []).length)} คำ`; change = `แบบ ${(v.keywords || [])[0]?.match_type || 'PHRASE'}`; }
  else if (/keyword/.test(p.type) || p.type === 'pause_ad') target = `“${p.target_name || p.target_id}”`;
  else if (/ad_group/.test(p.type)) target = p.ad_group_name || p.ad_group_id;
  else target = p.campaign_name || '';
  const where = [p.campaign_name && p.type !== 'set_campaign_budget' ? 'แคมเปญ ' + p.campaign_name : '', p.ad_group_name ? 'กลุ่ม ' + p.ad_group_name : ''].filter(Boolean).join(' · ');
  return { icon, verb, tone, target, change, where };
}
const actionHeading = (p, link) => { const a = actionOf(p); const t = `<span class="act act-${a.tone}">${a.icon} ${esc(a.verb)}</span> <span class="tgt">${esc(a.target)}</span>`; return link ? `<a class="card-link" href="#proposal/${encodeURIComponent(p.id)}">${t}</a>` : t; };
const HIDE_EV = new Set(['คะแนน', 'Reviewer', 'ช่วงข้อมูล', '🧪 จำลอง']);
// อ้างอิงอ่านเป็นประโยค: "ค่าใช้จ่ายคีย์เวิร์ด **338.91 บาท** ใน 30 วัน" (คำขอรุ่นก่อนเก็บ label แบบ "... 28 วัน" แยกช่วงออกมาให้)
function refParts(r) {
  const money = t => String(t ?? '').replace(/^(-?[\d,]+(?:\.\d+)?) บาท$/, '฿$1');
  if (r.period_th !== undefined) return { label: r.label, text: money(r.text), period: r.period_th };
  const m = String(r.label).match(/^(.*) (\d+) วัน$/);
  return m ? { label: m[1], text: money(r.text), period: `ใน ${m[2]} วัน` } : { label: r.label, text: money(r.text), period: '' };
}
const refHtml = r => { const x = refParts(r); return `${esc(x.label)} <b>${esc(x.text)}</b>${x.period ? ' ' + esc(x.period) : ''}`; };
function cardHtml(p, compact) {
  const a = actionOf(p);
  const refs = (p.references || []).length ? p.references : (p.evidence || []).filter(e => !HIDE_EV.has(e.label)).map(e => ({ label: e.label, text: e.value, period_th: '' }));
  const ev = refs.slice(0, 4).map(r => `<li>${refHtml(r)}</li>`).join('');
  const kws = p.type === 'add_negative_keywords' || p.type === 'add_keywords' ? `<ul class="kw${p.type === 'add_keywords' ? ' add' : ''}">${((p.approved || p.proposed)?.keywords || []).map(k => `<li>${esc(typeof k === 'string' ? k : k.text)}</li>`).join('')}</ul>` : '';
  const done = [
    p.decided_by_name ? `ตัดสินโดย ${esc(p.decided_by_name)} · ${esc(when(p.decided_at))}${p.edited_by_approver ? ' (แก้ค่า)' : ''}${p.decision_note ? ' · ' + esc(p.decision_note) : ''}` : '',
    p.error ? `<span class="down">⚠️ ${esc(p.error)}</span>` : '',
    p.status === 'applied' ? `<span class="up">✅ ยิงสำเร็จ ${esc(when(p.executed_at))}</span>` : '',
    p.status === 'simulated' ? `🧪 จำลองสำเร็จ ${esc(when(p.executed_at))} · ไม่ได้แก้ Google Ads จริง` : '',
    ...(p.measurement || []).map(m => `📏 ${esc(m.days)} วัน: ${esc(m.summary)}`),
    p.status === 'pending' ? `หมดอายุ ${esc(when(p.expires_at))}${p.simulated ? ' · 🧪 ยังไม่ได้ให้ Google ตรวจคำสั่ง' : ''}` : ''
  ].filter(Boolean).map(x => `<li>${x}</li>`).join('');
  const reason = String(p.reason || '').replace(/^⭐ แนะนำ · /, '').replace(/ \(คะแนน \d+\)$/, '');
  const acts = p.status === 'pending' ? `<button type="button" class="btn ok" data-act="approve" data-id="${esc(p.id)}">✅ อนุมัติ</button><button type="button" class="btn" data-act="edit" data-id="${esc(p.id)}">✏️ แก้ไข</button><button type="button" class="btn no" data-act="reject" data-id="${esc(p.id)}">❌ ปฏิเสธ</button>` : '';
  return `<article class="card prop-card" data-status="${esc(p.status)}">
    <header>
      <span class="plat">${esc(PLATFORM_TH[p.platform] || p.platform)}</span><span class="lvl">${SCOPE_IC[levelOf(p)] ? ic(SCOPE_IC[levelOf(p)]) + ' ' : ''}${esc(SCOPE_TH[levelOf(p)] || '')}</span>${p.tier === 'star' ? '<span class="star">⭐ แนะนำ</span>' : ''}${pill(p.status)}
      <span class="code">${esc(p.code)}</span>
    </header>
    <h3>${actionHeading(p, true)}</h3>
    <div class="body">
      ${a.change || a.where ? `<p class="where">${esc([a.change, a.where].filter(Boolean).join(' · '))}</p>` : ''}
      ${kws}
      ${p.plan ? `<p class="plan">${esc(p.plan)}</p>` : ''}
      ${!compact && reason ? `<p class="why"><span class="lbl">ทำไม</span> ${esc(reason)}</p>` : ''}
      ${ev ? `<ul class="ev">${ev}</ul>` : ''}
      <p class="meta">ความมั่นใจ ${esc(p.score ?? '-')}/100 · ความเสี่ยง ${esc({ low: 'ต่ำ', medium: 'กลาง', high: 'สูง' }[p.risk] || p.risk || '-')} · ${p.source === 'command' ? '💬 คนสั่ง' : '🤖 AI เสนอ'}</p>
      ${done ? `<ul class="done">${done}</ul>` : ''}
    </div>
    <footer>${acts}<a class="more" href="#proposal/${encodeURIComponent(p.id)}">ดูรายละเอียด<span class="sr"> ${esc(a.verb)} ${esc(a.target)}</span> →</a></footer>
  </article>`;
}

// ---------- proposal detail (#proposal/<id>) ----------
let lastPropSig = '';
async function loadProposal(sig) {
  lastPropSig = sig;
  const body = $('#proposalBody');
  body.setAttribute('aria-busy', 'true');
  try {
    const x = await api('/ui/proposals/' + encodeURIComponent(propId) + '/context');
    if (tab === 'proposal' && x.proposal.id === propId) renderProposalDetail(x);
  } catch (e) { body.innerHTML = empty('โหลดไม่ได้: ' + esc(e.message) + '<br><a href="#proposals">กลับไปหน้าคำขอปรับ</a>'); $('#h-proposal').textContent = 'ไม่พบคำขอ'; }
  finally { body.removeAttribute('aria-busy'); }
}
const TIER_TH = { star: '⭐ แนะนำ', normal: 'การ์ดปกติ', discard: 'ไม่ส่ง' };
const HIST_TH = { created: 'สร้างคำขอ', approved: 'อนุมัติ', rejected: 'ปฏิเสธ', claimed: 'n8n จองไปยิง', applied: 'ยิงสำเร็จ', simulated: 'จำลองสำเร็จ', failed: 'ล้มเหลว', stale: 'ค่าเปลี่ยนไปแล้ว ไม่ยิง', expired: 'หมดอายุ', measured: 'วัดผล' };
function changeKpi(p) {
  const v = p.approved || p.proposed || {};
  if (p.type === 'set_campaign_budget') {
    const b = Number(p.before?.amount), a = Number(v.amount), d = b ? (a - b) / b * 100 : null;
    return kpi('การเปลี่ยนแปลง', `${baht(b)} → ${baht(a)}`, `งบรายวัน · ${d === null ? '' : (d > 0 ? '+' : '') + fmt(d, 1) + '%'}${p.edited_by_approver ? ' · ผู้อนุมัติแก้ค่า' : ''}`);
  }
  if (p.type === 'add_negative_keywords') return kpi('การเปลี่ยนแปลง', `+${fmt((v.keywords || []).length)} คำเชิงลบ`, `ระดับ ${esc(v.level || 'campaign')} · match EXACT`);
  if (p.before?.status || v.status) return kpi('การเปลี่ยนแปลง', `${state(p.before?.status)} → ${state(v.status)}`, esc(TYPE_TH[p.type] || p.type));
  return kpi('การเปลี่ยนแปลง', esc(TYPE_TH[p.type] || p.type), '');
}
// แบบรายงาน (เหมือนไฟล์ ad-performance xlsx): สรุปภาษาคน → ตัวชี้วัดแบบมีสี → แผนปฏิบัติ → แนวโน้ม → ส่วนตรวจสอบความถูกต้อง → คำอธิบายตัวชี้วัด
// ทุกประโยคในส่วนสรุปสร้างด้วยโค้ดจากตัวเลขจริง (ไม่ใช่ AI) · ส่วนที่ AI เขียนติดป้ายว่า "AI เสนอ"
const TONE_TH = { good: dot('good') + ' ดี', warn: dot('warn') + ' ปกติ', bad: dot('bad') + ' ต้องแก้' };
// เทียบกับค่าฐาน (แคมเปญ หรือ ทั้งบัญชี): ดีกว่าฐาน = ดี · แย่กว่าไม่เกิน cpa_warn_ratio (1.3 เท่า) = ปกติ · แย่กว่านั้น = ต้องแก้
function toneOf(v, base, higherBetter) {
  if (v === null || v === undefined || base === null || base === undefined || !isFinite(v) || !isFinite(base) || base === 0) return null;
  const lim = Number(S?.settings?.kpi?.cpa_warn_ratio) || 1.3, r = v / base;
  if (higherBetter ? r >= 1 : r <= 1) return 'good';
  return (higherBetter ? r >= 1 / lim : r <= lim) ? 'warn' : 'bad';
}
const toneBox = t => t ? `<span class="tone t-${t}">${TONE_TH[t]}</span>` : '';
const times = (a, b) => a && b ? fmt(a / b, 1) : '-';
const cvr = m => m && m.clicks ? m.conversions / m.clicks : null;
// ตัวชี้วัดหลัก 5 ตัว: [key, ชื่อภาษาคน, ย่อ, รูปแบบ, ยิ่งมากยิ่งดี]
const KPI_DEF = [
  ['cpa', 'ต้นทุนต่อลูกค้า 1 ราย', 'CPA', baht, false],
  ['conversions', 'ลูกค้าที่ติดต่อเข้ามา', 'Conversions', v => fmt(v, 3), true],
  ['cvr', 'คลิกแล้วกลายเป็นลูกค้า', 'Conv. rate', v => pct(v), true],
  ['ctr', 'คนเห็นโฆษณาแล้วกด', 'CTR', v => pct(v), true],
  ['cpc', 'ค่าคลิกเฉลี่ย', 'CPC', baht, false]
];
const KPI_HELP = [
  ['CPA', 'Cost per Acquisition · ต้นทุนต่อลูกค้า 1 ราย', 'ค่าใช้จ่าย ÷ Conversions', 'แพง = ได้ลูกค้าแต่จ่ายมาก → ดูคีย์เวิร์ด/คำค้นที่ไม่ตรงกลุ่ม หรือหน้า Landing Page'],
  ['Conversions', 'จำนวนลูกค้าที่ทำสิ่งที่ต้องการ (โทร/ทักแชท/กรอกฟอร์ม)', 'นับจาก Google Ads', 'น้อยลง = ได้ลูกค้าน้อยลง แม้จะใช้เงินเท่าเดิม'],
  ['Conv. rate', 'Conversion Rate · คลิกแล้วกลายเป็นลูกค้ากี่ %', 'Conversions ÷ คลิก × 100', 'ต่ำ = คนกดเข้ามาแต่ไม่ติดต่อ → ดูหน้า Landing Page หรือคำค้นที่ไม่ตรง'],
  ['CTR', 'Click-Through Rate · เห็นโฆษณาแล้วกดกี่ %', 'คลิก ÷ การแสดงผล × 100', 'ต่ำ = โฆษณาไม่ดึงดูด → ปรับข้อความโฆษณา'],
  ['CPC', 'Cost per Click · จ่ายต่อ 1 คลิก', 'ค่าใช้จ่าย ÷ คลิก', 'แพง = แข่งกันสูง หรือคุณภาพโฆษณาต่ำ'],
  ['เสียส่วนแบ่งเพราะงบ', 'Search Lost IS (budget) · โฆษณาไม่ได้แสดงเพราะงบรายวันหมด', 'จาก Google Ads', 'สูง + ต้นทุนต่อลูกค้าดี = เพิ่มงบแล้วน่าจะได้ลูกค้าเพิ่ม']
];
function metricsOf(m) { return m ? { ...m, cvr: cvr(m) } : null; }
// พาดหัว + เล่าเรื่องจากตัวเลขจริง
function storyOf(p, x) {
  const c = metricsOf(x.campaign), A = metricsOf(x.account_totals), k = metricsOf(x.keyword), d = `${daysIn(x.period)} วัน (${thRange(x.period.from, x.period.to)})`;
  if (k && (p.type === 'pause_keyword' || p.type === 'enable_keyword')) {
    const t = k.conversions ? toneOf(k.cpa, c?.cpa, false) : 'bad';
    const head = k.conversions ? (t === 'bad' ? 'ได้ลูกค้าแต่แพงเกินไป' : t === 'warn' ? 'ต้นทุนต่อลูกค้าสูงกว่าแคมเปญเล็กน้อย' : 'ต้นทุนต่อลูกค้ายังดีกว่าแคมเปญ') : 'ใช้เงินแต่ยังไม่ได้ลูกค้า';
    const body = k.conversions
      ? `ช่วง ${d} คีย์เวิร์ดนี้ใช้เงิน <b>${baht(k.cost)}</b> ได้ลูกค้า <b>${fmt(k.conversions, 3)} ราย</b> ตกรายละ <b>${baht(k.cpa)}</b> ขณะที่ทั้งแคมเปญ ${esc(c?.name || '')} ตกรายละ ${baht(c?.cpa)}${c?.cpa ? ` คำนี้จึง${k.cpa > c.cpa ? 'แพงกว่า' : 'ถูกกว่า'}ประมาณ <b>${times(Math.max(k.cpa, c.cpa), Math.min(k.cpa, c.cpa))} เท่า</b>` : ''}`
      : `ช่วง ${d} คีย์เวิร์ดนี้ใช้เงิน <b>${baht(k.cost)}</b> มีคนกด ${fmt(k.clicks)} ครั้ง แต่ยังไม่มีใครติดต่อเข้ามาเลย`;
    const effect = p.type === 'pause_keyword' ? 'ถ้าหยุดคำนี้ งบของแคมเปญจะไปถูกใช้กับคีย์เวิร์ดอื่นที่ได้ลูกค้าถูกกว่าแทน แต่ลูกค้าที่เคยมาจากคำนี้อาจหายไปด้วย จึงต้องดูผลหลังหยุด' : '';
    return { tone: t, head, body, effect };
  }
  const g = metricsOf(x.ad_group), a = metricsOf(x.ad);
  const cpaLine = (who, m, baseWho, base) => m.conversions
    ? `${who}ใช้เงิน <b>${baht(m.cost)}</b> ได้ลูกค้า <b>${fmt(m.conversions, 3)} ราย</b> ตกรายละ <b>${baht(m.cpa)}</b> ขณะที่${baseWho}ตกรายละ ${baht(base?.cpa)}`
    : `${who}ใช้เงิน <b>${baht(m.cost)}</b> มีคนกด ${fmt(m.clicks)} ครั้ง แต่ยังไม่มีใครติดต่อเข้ามาเลย`;
  const headOf = (m, base) => { const t = m.conversions ? toneOf(m.cpa, base?.cpa, false) : 'bad'; return [t, m.conversions ? (t === 'bad' ? 'ได้ลูกค้าแต่แพงเกินไป' : t === 'warn' ? 'ต้นทุนต่อลูกค้าสูงกว่าเล็กน้อย' : 'ต้นทุนต่อลูกค้ายังดีอยู่') : 'ใช้เงินแต่ยังไม่ได้ลูกค้า']; };
  if (p.type === 'pause_ad' && a) {
    const [t, head] = headOf(a, g);
    return { tone: t, head, body: `ช่วง ${d} ${cpaLine('โฆษณาชิ้นนี้', a, `ทั้งกลุ่ม ${esc(g?.name || '')} `, g)}`,
      effect: `ถ้าหยุดชิ้นนี้ Google จะเอาโฆษณาชิ้นอื่นในกลุ่มเดียวกันขึ้นแสดงแทน (กลุ่มนี้มีโฆษณาที่มีข้อมูล ${fmt((x.ad_group_ads || []).length)} ชิ้น)` };
  }
  if (p.type === 'pause_ad_group' && g) {
    const [t, head] = headOf(g, c);
    return { tone: t, head, body: `ช่วง ${d} ${cpaLine('กลุ่มโฆษณานี้', g, `ทั้งแคมเปญ ${esc(c?.name || '')} `, c)}`,
      effect: 'ถ้าหยุดกลุ่มนี้ คีย์เวิร์ดและโฆษณาทั้งหมดในกลุ่มจะหยุดแสดง งบของแคมเปญจะไปถูกใช้กับกลุ่มอื่นแทน' };
  }
  if (p.type === 'pause_campaign' && c) {
    const [t, head] = headOf(c, A);
    return { tone: t === 'good' ? 'warn' : t, head, body: `ช่วง ${d} ${cpaLine('แคมเปญนี้', c, 'ทั้งบัญชี', A)}`,
      effect: 'ถ้าหยุดแคมเปญ โฆษณาทั้งแคมเปญจะไม่แสดงเลย และงบรายวันของแคมเปญนี้จะไม่ถูกใช้ (ไม่ได้ย้ายไปแคมเปญอื่นเอง) · ผลกระทบใหญ่ ควรดูข้อมูลให้แน่ใจก่อนอนุมัติ' };
  }
  if (p.type === 'set_campaign_budget' && c) {
    const t = toneOf(c.cpa, A?.cpa, false), lost = c.search_budget_lost_is;
    const v = p.approved || p.proposed || {}, up = Number(v.amount) > Number(p.before?.amount);
    const head = up ? (t === 'good' ? 'ได้ลูกค้าถูก แต่โฆษณาแสดงไม่เต็มเพราะงบหมด' : 'ขอเพิ่มงบ') : 'ขอลดงบ';
    const body = `ช่วง ${d} แคมเปญนี้ใช้เงิน <b>${baht(c.cost)}</b> ได้ลูกค้า <b>${fmt(c.conversions, 3)} ราย</b> ตกรายละ <b>${baht(c.cpa)}</b> ทั้งบัญชีตกรายละ ${baht(A?.cpa)}` +
      (lost ? ` และมีช่วงที่โฆษณา<b>ไม่ได้แสดงเพราะงบรายวันหมด ${pct(lost, 1)}</b>` : '');
    const effect = `เปลี่ยนงบรายวันจาก <b>${baht(p.before?.amount)}</b> เป็น <b>${baht(v.amount)}</b> ${up ? 'คาดว่าโฆษณาจะแสดงได้นานขึ้นในแต่ละวัน แต่ต้นทุนต่อลูกค้าอาจขยับขึ้น ต้องดูผล 7 วันหลังปรับ' : 'ใช้เงินน้อยลง ลูกค้าจากแคมเปญนี้อาจลดลงตาม'}`;
    return { tone: up ? (t || 'warn') : 'warn', head, body, effect };
  }
  if (p.type === 'add_keywords') {
    const T = x.search_terms, cost = T.reduce((s, t) => s + t.cost, 0), conv = T.reduce((s, t) => s + t.conversions, 0), cpa = conv ? cost / conv : null;
    const t = cpa === null ? null : toneOf(cpa, c?.cpa, false);
    return { tone: 'good', head: 'คำค้นที่ได้ลูกค้าดี แต่ยังไม่มีคีย์เวิร์ดของตัวเอง',
      body: `ช่วง ${d} คนค้นคำเหล่านี้แล้วโฆษณาขึ้นผ่านคีย์เวิร์ดอื่น ใช้เงินรวม <b>${baht(cost)}</b> ได้ลูกค้า <b>${fmt(conv, 2)} ราย</b> ตกรายละ <b>${baht(cpa)}</b>${c?.cpa ? ` ขณะที่ทั้งแคมเปญตกรายละ ${baht(c.cpa)} ${toneBox(t)}` : ''}`,
      effect: 'เพิ่มเป็นคีย์เวิร์ดแบบ PHRASE ในกลุ่มเดิม จะคุมได้ว่าโฆษณาขึ้นกับคำนี้แน่นอน และดูผลแยกเป็นรายคำได้ ไม่ต้องพึ่งคีย์เวิร์ด BROAD ที่จับมาได้บ้างไม่ได้บ้าง' };
  }
  if (p.type === 'add_negative_keywords') {
    const T = x.search_terms, cost = T.reduce((s, t) => s + t.cost, 0), conv = T.reduce((s, t) => s + t.conversions, 0);
    return { tone: conv ? 'warn' : 'bad', head: conv ? 'ได้ลูกค้าน้อยเทียบกับเงินที่ใช้' : 'ใช้เงินแต่ไม่ได้ลูกค้า',
      body: `ช่วง ${d} คำค้นเหล่านี้ทำให้โฆษณาแสดงและถูกกด ใช้เงินรวม <b>${baht(cost)}</b> ได้ลูกค้า <b>${fmt(conv, 3)} ราย</b>`,
      effect: 'เพิ่มเป็นคำเชิงลบ (ตรงตัว) แล้วโฆษณาจะไม่ขึ้นเมื่อมีคนค้นคำเหล่านี้ เงินส่วนนี้จะไปใช้กับคำค้นอื่นแทน' };
  }
  return { tone: null, head: esc(what(p)), body: esc(p.reason || ''), effect: '' };
}
const daysIn = per => Math.round((Date.parse(per.to) - Date.parse(per.from)) / 864e5) + 1;
// ค่าปัจจุบันของแต่ละแหล่งอ้างอิง (คิดใหม่จากข้อมูล ณ ตอนเปิดหน้า) + สูตร
function refNow(src, x) {
  const c = x.campaign, A = x.account_totals, k = x.keyword, T = x.search_terms;
  const sum = f => T.reduce((s, t) => s + (t[f] || 0), 0);
  const div = (a, b) => b ? Math.round(a / b * 100) / 100 : null;
  const l7 = (() => { // ค่าเฉลี่ยต่อวัน 7 วันก่อนวันสุดท้ายของช่วง (แบบหน้าเปรียบเทียบ)
    const end = x.period.to, from = new Date(Date.parse(end) - 7 * 864e5).toISOString().slice(0, 10);
    const rows = x.campaign_daily.filter(r => r.date >= from && r.date < end);
    if (!rows.length) return null;
    const cost = rows.reduce((s, r) => s + r.cost, 0), conv = rows.reduce((s, r) => s + r.conversions, 0);
    return { cost: cost / rows.length, conversions: conv / rows.length, cpa: conv ? cost / conv : null, f: `${thRange(from, rows.at(-1).date)} · ${rows.length} วัน` };
  })();
  const g = metricsOf(x.ad_group), a = x.ad;
  const M = {
    'ad_group.cost': [g?.cost, 'รวมรายวันของกลุ่มโฆษณา'], 'ad_group.clicks': [g?.clicks, 'รวมรายวันของกลุ่มโฆษณา'], 'ad_group.conversions': [g?.conversions, 'รวมรายวันของกลุ่มโฆษณา'],
    'ad_group.cpa': [g?.cpa, g ? `${baht(g.cost)} ÷ ${fmt(g.conversions, 3)}` : ''], 'ad_group.ctr_pct': [g?.ctr != null ? g.ctr * 100 : null, g ? `${fmt(g.clicks)} ÷ ${fmt(g.impressions)} × 100` : ''],
    'ad.cost': [a?.cost, 'รวมรายวันของโฆษณาชิ้นนี้'], 'ad.clicks': [a?.clicks, 'รวมรายวันของโฆษณาชิ้นนี้'], 'ad.conversions': [a?.conversions, 'รวมรายวันของโฆษณาชิ้นนี้'],
    'ad.cpa': [a?.cpa, a ? `${baht(a.cost)} ÷ ${fmt(a.conversions, 3)}` : ''], 'ad.ctr_pct': [a?.ctr != null ? a.ctr * 100 : null, a ? `${fmt(a.clicks)} ÷ ${fmt(a.impressions)} × 100` : ''],
    'campaign.cost': [c?.cost, 'รวมค่าใช้จ่ายรายวันของแคมเปญ'], 'campaign.clicks': [c?.clicks, 'รวมคลิกรายวัน'], 'campaign.conversions': [c?.conversions, 'รวม conversion รายวัน'],
    'campaign.cpa': [c?.cpa, c ? `${baht(c.cost)} ÷ ${fmt(c.conversions, 3)}` : ''], 'campaign.ctr_pct': [c?.ctr != null ? c.ctr * 100 : null, c ? `${fmt(c.clicks)} ÷ ${fmt(c.impressions)} × 100` : ''],
    'campaign.daily_budget': [c?.daily_budget, 'งบรายวันล่าสุดจาก Google'], 'campaign.budget_lost_is_pct': [c?.search_budget_lost_is != null ? c.search_budget_lost_is * 100 : null, 'ค่าจาก Google (ถ่วงตามการแสดงผล)'],
    'campaign.last_7d.cost': [l7?.cost, l7 ? 'ค่าใช้จ่ายรวม ÷ วัน · ' + l7.f : ''], 'campaign.last_7d.conversions': [l7?.conversions, l7 ? 'conversion รวม ÷ วัน · ' + l7.f : ''], 'campaign.last_7d.cpa': [l7?.cpa, l7 ? 'ค่าใช้จ่ายรวม ÷ conversion รวม · ' + l7.f : ''],
    'account.cost': [A?.cost, 'รวมทุกแคมเปญ'], 'account.conversions': [A?.conversions, 'รวมทุกแคมเปญ'], 'account.cpa': [A?.cpa, A ? `${baht(A.cost)} ÷ ${fmt(A.conversions, 3)}` : ''],
    'keyword.cost': [k?.cost, 'รวมรายวันของคีย์เวิร์ด'], 'keyword.clicks': [k?.clicks, 'รวมรายวันของคีย์เวิร์ด'], 'keyword.conversions': [k?.conversions, 'รวมรายวันของคีย์เวิร์ด'],
    'keyword.cpa': [k?.cpa, k ? `${baht(k.cost)} ÷ ${fmt(k.conversions, 3)}` : ''],
    'new_keywords.cost': [T.length ? sum('cost') : null, `รวม ${T.length} คำค้น`], 'new_keywords.clicks': [T.length ? sum('clicks') : null, `รวม ${T.length} คำค้น`], 'new_keywords.conversions': [T.length ? sum('conversions') : null, `รวม ${T.length} คำค้น`],
    'new_keywords.cpa': [T.length && sum('conversions') ? sum('cost') / sum('conversions') : null, T.length ? `${baht(sum('cost'))} ÷ ${fmt(sum('conversions'), 2)}` : ''],
    'keyword.cpc': [k?.cpc, k ? `${baht(k.cost)} ÷ ${fmt(k.clicks)}` : ''], 'keyword.cpc_bid': [k?.cpc_bid ?? null, 'ค่าที่ Google ส่งมา'],
    'search_terms.cost': [T.length ? sum('cost') : null, `รวม ${T.length} คำค้น`], 'search_terms.clicks': [T.length ? sum('clicks') : null, `รวม ${T.length} คำค้น`], 'search_terms.conversions': [T.length ? sum('conversions') : null, `รวม ${T.length} คำค้น`]
  };
  void div;
  return M[src] || [null, 'คิดซ้ำในหน้านี้ไม่ได้ (ค่าเทียบช่วงก่อนหน้า)'];
}
// หน่วยของค่าที่คิดใหม่ (ให้ตรงกับค่าในคำขอ) และที่มาเป็นภาษาคน
function refNowText(src, v) {
  if (v === null || v === undefined) return '-';
  if (/\.(cost|cpa|daily_budget)$/.test(src)) return baht(v);
  if (/_pct$/.test(src)) return fmt(v, 2) + '%';
  if (/^account\.change\./.test(src)) return (v > 0 ? '+' : '') + fmt(v, 2) + '%';
  if (/\.clicks$/.test(src)) return fmt(v) + ' ครั้ง';
  return fmt(v, 3);
}
function refOrigin(src) {
  const [scope] = src.split('.');
  if (/last_7d/.test(src)) return 'รายงานแคมเปญรายวันจาก Google Ads · เฉพาะ 7 วันล่าสุด';
  return ({ campaign: 'รายงานแคมเปญรายวันจาก Google Ads', account: 'รวมทุกแคมเปญในบัญชี (Google Ads)', ad_group: 'รายงานกลุ่มโฆษณารายวันจาก Google Ads', keyword: 'รายงานคีย์เวิร์ดรายวันจาก Google Ads', ad: 'รายงานโฆษณารายวันจาก Google Ads', search_terms: 'รายงานคำค้นหาที่คนพิมพ์ (Search terms) จาก Google Ads', new_keywords: 'รายงานคำค้นหาที่คนพิมพ์ (Search terms) จาก Google Ads' }[scope] || 'Google Ads') + (/daily_budget|budget_lost/.test(src) ? ' (ค่าที่ Google ส่งมา)' : '');
}
function renderProposalDetail(x) {
  if (x.ad_group && !x.proposal.ad_group_name) x.proposal.ad_group_name = x.ad_group.name;
  const p = x.proposal, c = metricsOf(x.campaign), A = metricsOf(x.account_totals), k = metricsOf(x.keyword);
  const story = storyOf(p, x), per = thRange(x.period.from, x.period.to);
  const act = actionOf(p);
  $('#h-proposal').innerHTML = actionHeading(p, false);
  $('#proposalEyebrow').innerHTML = `<span class="plat">${esc(PLATFORM_TH[p.platform] || p.platform)}</span><span class="lvl">${SCOPE_IC[levelOf(p)] ? ic(SCOPE_IC[levelOf(p)]) + ' ' : ''}${esc(SCOPE_TH[levelOf(p)] || '')}</span>${p.tier === 'star' ? '<span class="star">⭐ แนะนำ</span>' : ''}${pill(p.status)}<span class="code">${esc(p.code)}</span>`;
  $('#proposalLine').textContent = [act.change, act.where, (p.source === 'command' ? '💬 คนสั่งผ่านแชท' : '🤖 AI เสนอ') + ' · สร้าง ' + when(p.created_at), 'ข้อมูลช่วง ' + per + ' (' + daysIn(x.period) + ' วัน · ไม่นับวันนี้)'].filter(Boolean).join(' · ');

  // 1) สรุปภาษาคน
  const summary = `<section class="panel story t-${story.tone || 'none'}">
    <p class="eyebrow">สรุปให้เข้าใจง่าย</p><h2>${story.tone ? dot(story.tone) + ' ' : ''}${story.head}</h2>
    <p>${story.body}</p>
    ${story.effect ? `<p>${story.effect}</p>` : ''}
    <p class="small muted">สรุปนี้ระบบเขียนจากตัวเลขจริง ไม่ใช่ AI · ตัวเลขทุกตัวตรวจได้ที่ส่วน "ตรวจสอบความถูกต้องของข้อมูล" ด้านล่าง</p>
  </section>`;

  // 2) ตัวชี้วัดแบบมีสี (เทียบฐาน: คีย์เวิร์ด → แคมเปญ · แคมเปญ → ทั้งบัญชี)
  const g = metricsOf(x.ad_group), a = metricsOf(x.ad);
  const lv = levelOf(p);
  const [subj, base, baseName] = lv === 'ad' && a ? [a, g, 'ทั้งกลุ่มโฆษณา'] : lv === 'ad_group' && g ? [g, c, 'ทั้งแคมเปญ'] : k ? [k, c, 'ทั้งแคมเปญ'] : [c, A, 'ทั้งบัญชี'];
  const tiles = subj ? `<div class="grid">${KPI_DEF.map(([key, label, abbr, f, hi]) => {
    // จำนวน (conversions) เทียบกับยอดรวมไม่ได้ → บอกเป็นสัดส่วนแทน ไม่ให้สี
    if (key === 'conversions') return kpi(`${label} (${abbr})`, f(subj[key]), base?.[key] ? `คิดเป็น ${pct(subj[key] / base[key], 1)} ของ${baseName} (${f(base[key])})` : '');
    const t = toneOf(subj[key], base?.[key], hi);
    return kpi(`${label} (${abbr})`, f(subj[key]), `${toneBox(t)} ${baseName} ${f(base?.[key])}`);
  }).join('')}</div><p class="small muted foot">สีเทียบกับ${baseName}: ดีกว่า = ${dot('good')} ดี · แย่กว่าไม่เกิน ${fmt(Number(S?.settings?.kpi?.cpa_warn_ratio) || 1.3, 1)} เท่า = ${dot('warn')} ปกติ · แย่กว่านั้น = ${dot('bad')} ต้องแก้ · ความหมายของแต่ละตัวอยู่ท้ายหน้า</p>` : '';

  // 3) แผนปฏิบัติ (แบบแถวในแผ่น "คำแนะนำ")
  const v = p.approved || p.proposed || {};
  const change = p.type === 'set_campaign_budget' ? `${baht(p.before?.amount)} → ${baht(v.amount)} ต่อวัน` : (p.type === 'add_negative_keywords' || p.type === 'add_keywords') ? (v.keywords || []).map(w => esc(typeof w === 'string' ? w : w.text)).join(', ') : `${state(p.before?.status)} → ${state(v.status)}`;
  const reviewer = (p.evidence || []).find(e => e.label === 'Reviewer')?.value;
  const support = (p.references || []).map(refHtml).join('<br>') || '-';
  const plan = table('แผนปฏิบัติ', ['หัวข้อ', 'รายละเอียด'], [
    ['สิ่งที่จะทำ', `${esc(p.plan || what(p))}<div class="small muted">${change}</div>`],
    ['ทำไม (AI เสนอ)', esc(String(p.reason || '').replace(/^⭐ แนะนำ · /, '').replace(/ \(คะแนน \d+\)$/, ''))],
    ['ข้อมูลสนับสนุน', support],
    ['ความมั่นใจ', `${esc(p.score ?? '-')} / 100 · ${esc(TIER_TH[p.tier] || '-')}${(p.score_penalties || []).length ? ' · หักคะแนน: ' + esc(p.score_penalties.join(', ')) : ''}`],
    ['ความเสี่ยง', esc({ low: 'ต่ำ', medium: 'กลาง', high: 'สูง' }[p.risk] || p.risk || '-')],
    ['เป้าหมาย / ติดตามผล', esc(p.follow_up || 'ดูต้นทุนต่อลูกค้าและจำนวนลูกค้า 7 วันหลังทำ')],
    ['ผู้ตรวจ (AI Reviewer)', esc(reviewer || '-')],
    ['สถานะ', `${pill(p.status)} ${p.status === 'pending' ? 'หมดอายุ ' + esc(when(p.expires_at)) : ''}${p.simulated ? ' · 🧪 โหมดจำลอง: ยังไม่ได้ให้ Google ตรวจคำสั่ง' : p.validated_by_google ? ' · Google ตรวจคำสั่งผ่านแล้ว' : ''}`]
  ]);
  const acts = p.status === 'pending' ? `<div class="toolbar"><button type="button" class="btn ok" data-act="approve" data-id="${esc(p.id)}">✅ อนุมัติ</button><button type="button" class="btn" data-act="edit" data-id="${esc(p.id)}">✏️ แก้ไขแล้วอนุมัติ</button><button type="button" class="btn no" data-act="reject" data-id="${esc(p.id)}">❌ ปฏิเสธ</button></div>` : '';

  // 4) แนวโน้ม
  const trend = (c ? `<h3 class="sub-h">แคมเปญ ${esc(c.name)}</h3>${chart(x.campaign_daily, x.coverage, x.period.from)}` : '') +
    (k && x.keyword_daily.length ? `<h3 class="sub-h">คีย์เวิร์ด “${esc(k.text || '')}”</h3>${chart(x.keyword_daily, null, x.keyword_daily[0].date)}` : '') +
    ((x.ad_group_daily || []).length ? `<h3 class="sub-h">กลุ่มโฆษณา ${esc(g?.name || '')}</h3>${chart(x.ad_group_daily, null, x.ad_group_daily[0].date)}` : '') +
    ((x.ad_daily || []).length ? `<h3 class="sub-h">โฆษณา “${esc(a?.name || p.target_name || '')}”</h3>${chart(x.ad_daily, null, x.ad_daily[0].date)}` : '');
  // ตารางโฆษณา: ในกลุ่มนี้ (คำขอระดับกลุ่ม/โฆษณา) หรือที่ใช้เงินสูงสุดในแคมเปญ
  const adList = (x.ad_group_ads || []).length ? x.ad_group_ads : (x.campaign_ads || []), adBase = (x.ad_group_ads || []).length ? g : c;
  // ตารางในหน้ารายละเอียด: กดหัวคอลัมน์เรียงได้เหมือนหน้าข้อมูล (dataTable) · แถวของคำขอนี้ไฮไลต์ไว้
  const TONE_RANK = { good: 1, warn: 2, bad: 3 };
  const toneCell = (m, base) => { if (!m.cost) return C('<span class="muted">ไม่มีค่าใช้จ่าย</span>', ''); const t = m.conversions ? toneOf(m.cpa, base?.cpa, false) : 'bad'; return C(toneBox(t), TONE_RANK[t] ?? ''); };
  const hl = (cells, on) => on ? Object.assign(cells, { cls: 'hl' }) : cells;
  const num = { type: 'number' };
  const adsTbl = adList.length ? dataTable('t-prop-ads', 'โฆษณา', [{ t: 'โฆษณา' }, { t: 'กลุ่มโฆษณา' }, { t: 'ค่าใช้จ่าย', ...num, sorted: 'descending' }, { t: 'คลิก', ...num }, { t: 'ลูกค้า', ...num }, { t: 'ต้นทุน/ลูกค้า', ...num }, { t: `เทียบ${(x.ad_group_ads || []).length ? 'กลุ่ม' : 'แคมเปญ'}`, ...num }],
    adList.map(r => { const me = p.type === 'pause_ad' && String(r.ad_id) === String(p.target_id) && (!p.ad_group_id || String(r.ad_group_id) === String(p.ad_group_id)); return hl([C(adCopy(r) + (r.status && r.status !== 'ENABLED' ? ' ' + state(r.status) : '') + (me ? ' ' + pill('pending', 'คำขอนี้') : ''), r.name), C(esc(r.ad_group_name || '-'), r.ad_group_name), C(baht(r.cost), r.cost), C(fmt(r.clicks), r.clicks), C(fmt(r.conversions, 3), r.conversions), C(baht(r.cpa), r.cpa), toneCell(metricsOf(r), adBase)], me); })) : '';
  const kws = x.campaign_keywords.length ? dataTable('t-prop-kws', 'คีย์เวิร์ดในแคมเปญ', [{ t: 'คีย์เวิร์ด' }, { t: 'Match' }, { t: 'กลุ่ม' }, { t: 'ค่าใช้จ่าย', ...num, sorted: 'descending' }, { t: 'คลิก', ...num }, { t: 'ลูกค้า', ...num }, { t: 'ต้นทุน/ลูกค้า', ...num }, { t: 'เทียบแคมเปญ', ...num }],
    x.campaign_keywords.map(r => { const me = String(r.criterion_id) === String(p.target_id) && (!p.ad_group_id || String(r.ad_group_id) === String(p.ad_group_id)); return hl([C(esc(r.text) + (me ? ' ' + pill('pending', 'คำขอนี้') : ''), r.text), C(esc(r.match_type || ''), r.match_type), C(esc(r.ad_group_name || '-'), r.ad_group_name), C(baht(r.cost), r.cost), C(fmt(r.clicks), r.clicks), C(fmt(r.conversions, 3), r.conversions), C(baht(r.cpa), r.cpa), toneCell(metricsOf(r), c)], me); })) : '';
  const G = (x.campaign_ad_groups || []).map(metricsOf);
  const agTbl = G.length ? dataTable('t-prop-ags', 'กลุ่มโฆษณาในแคมเปญ', [{ t: 'กลุ่มโฆษณา' }, { t: 'ค่าใช้จ่าย', ...num, sorted: 'descending' }, { t: 'คลิก', ...num }, { t: 'CTR', ...num }, { t: 'ลูกค้า', ...num }, { t: 'Conv. rate', ...num }, { t: 'ต้นทุน/ลูกค้า', ...num }, { t: 'เทียบแคมเปญ', ...num }],
    G.map(g => { const me = String(g.ad_group_id) === String(p.ad_group_id); return hl([C(esc(g.name) + (g.status && g.status !== 'ENABLED' ? ' ' + state(g.status) : '') + (me ? ' ' + pill('pending', 'คำขอนี้') : ''), g.name), C(baht(g.cost), g.cost), C(fmt(g.clicks), g.clicks), C(pct(g.ctr), g.ctr), C(fmt(g.conversions, 3), g.conversions), C(pct(g.cvr), g.cvr), C(baht(g.cpa), g.cpa), toneCell(g, c)], me); }),
    `<tr><th scope="row">รวมแคมเปญ</th><td class="n">${baht(c?.cost)}</td><td class="n">${fmt(c?.clicks)}</td><td class="n">${pct(c?.ctr)}</td><td class="n">${fmt(c?.conversions, 3)}</td><td class="n">${pct(c?.cvr)}</td><td class="n">${baht(c?.cpa)}</td><td></td></tr>`) : '';
  const st = x.search_terms.length ? dataTable('t-prop-terms', 'คำค้นที่จะกัน', [{ t: 'คำค้น' }, { t: 'ค่าใช้จ่าย', ...num, sorted: 'descending' }, { t: 'คลิก', ...num }, { t: 'ลูกค้า', ...num }],
    x.search_terms.map(t => [C(esc(t.search_term), t.search_term), C(baht(t.cost), t.cost), C(fmt(t.clicks), t.clicks), C(fmt(t.conversions, 3), t.conversions)])) : '';

  // 5) ตรวจสอบความถูกต้อง
  const checks = (p.references || []).map(r => {
    const [now, how] = refNow(r.source, x);
    const same = now === null || now === undefined ? null : Math.abs(Number(now) - Number(r.value)) < 0.011;
    const rp = refParts(r);
    return [esc(rp.label) + (rp.period ? sub(rp.period) : ''), esc(rp.text), refNowText(r.source, now), same === null ? '<span class="muted">ไม่ได้ตรวจ</span>' : same ? '<span class="up">✅ ตรง</span>' : '<span class="down">⚠️ ต่าง (ข้อมูลอัปเดตหลังสร้างคำขอ)</span>', esc(how), `${esc(refOrigin(r.source))}<span class="sub" title="ชื่อข้อมูลในระบบ">${esc(r.source)}</span>`];
  });
  const raw = [['การแสดงผล', 'impressions', v => fmt(v)], ['คลิก', 'clicks', v => fmt(v)], ['ค่าใช้จ่าย', 'cost', baht], ['Conversions', 'conversions', v => fmt(v, 3)], ['CPA', 'cpa', baht], ['CTR', 'ctr', v => pct(v)], ['CPC', 'cpc', baht], ['Conv. rate', 'cvr', v => pct(v)]];
  const ag = metricsOf(x.ad_group);
  const cols = [a && ['โฆษณานี้', a], k && ['คีย์เวิร์ดนี้', k], ag && ['กลุ่มโฆษณา', ag], c && ['แคมเปญ', c], A && ['ทั้งบัญชี', A]].filter(Boolean);
  const rawTbl = table('ตัวเลขดิบ', ['ตัวชี้วัด', ...cols.map(([n]) => ({ t: n, n: 1 }))], raw.map(([l, key, f]) => [esc(l), ...cols.map(([, m]) => f(m[key]))]))
    + (c ? '<h4 class="sub-h2">ข้อมูลแคมเปญจาก Google</h4>' + table('ข้อมูลแคมเปญจาก Google', ['รายการ', { t: 'ค่า', n: 1 }], [['รหัสแคมเปญ', esc(c.campaign_id)], ['สถานะ', state(c.status) + primaryBadge(c.primary_status)], ['ชนิดแคมเปญ', esc(c.channel_type || '-')], ['วิธีประมูล', esc(BIDDING_TH[c.bidding_strategy_type] || c.bidding_strategy_type || '-')], ['งบรายวันล่าสุด', baht(c.daily_budget)], ['ส่วนแบ่งการแสดงผล (ขึ้นจริงจากที่มีสิทธิ์)', pct(c.search_impr_share)], ['เสียส่วนแบ่งเพราะงบ', pct(c.search_budget_lost_is)], ['เสียส่วนแบ่งเพราะอันดับ', pct(c.search_rank_lost_is)], ['ขึ้นด้านบนเหนือผลค้นหา', pct(c.top_impr_pct)], ['ขึ้นบนสุด (อันดับ 1)', pct(c.abs_top_impr_pct)]]) : '');
  const run = S?.ingest_runs?.[0];
  const src = `<ul class="small plain">
    <li>ช่วงข้อมูลที่ AI ใช้: ${esc(per)} · มีข้อมูล ${fmt(x.coverage?.days_with_data ?? '-')} จาก ${fmt(x.coverage?.days ?? daysIn(x.period))} วัน${x.period.latest > x.period.to ? ` · กราฟต่อถึง ${esc(thDate(x.period.latest))}` : ''}</li>
    <li>ดึงข้อมูลจาก Google ล่าสุด: ${run ? `${esc(when(run.received_at))} (${esc(run.from)} ถึง ${esc(run.to)} · ${fmt(run.rows_upserted)} แถว · ${esc(STATUS_TH[run.status] || run.status)})` : '-'}</li>
    <li>บัญชี ${esc(p.customer_id || '-')} · รหัสคำขอ <code>${esc(p.id)}</code>${p.target_id ? ` · เป้าหมาย <code>${esc(p.ad_group_id || '')}~${esc(p.target_id)}</code>` : ''}</li>
  </ul>`;
  const req = p.result?.request;
  const reqHtml = req ? `<pre>${esc(JSON.stringify(req, null, 2))}</pre>${p.result?.dry_run ? '<p class="small muted foot">dry run: ไม่ได้แก้ Google Ads จริง</p>' : ''}` : '<div class="muted small">ยังไม่มี: W4 สร้างคำสั่งหลังกดอนุมัติ (อ่านค่าจริงจาก Google ก่อน ถ้าค่าเปลี่ยนไปแล้วจะไม่ยิง)</div>';
  const hist = (p.history || []).length ? `<ol class="timeline">${p.history.map(h => `<li><span class="muted">${esc(when(h.at))}</span><span><b>${esc(HIST_TH[h.action] || h.action)}</b> · ${esc(h.by || '')}${h.note ? ' · ' + esc(h.note) : ''}</span></li>`).join('')}</ol>` : '<div class="muted">-</div>';
  const verify = `<section class="panel verify"><h2>${ic('magnifying-glass')} ตรวจสอบความถูกต้องของข้อมูล <span class="small muted">สำหรับคนดูแลระบบ / ผู้ตรวจ</span></h2>
    ${src}
    <h3 class="sub-h">1. ตัวเลขที่อ้างอิงในคำขอ เทียบกับข้อมูลตอนนี้</h3>
    ${checks.length ? table('ตรวจตัวเลขอ้างอิง', ['ข้อมูล', { t: 'ค่าในคำขอ', n: 1 }, { t: 'คำนวณใหม่ตอนนี้', n: 1 }, 'ผล', 'วิธีคิด', 'มาจาก'], checks) : '<div class="muted small">คำขอนี้ไม่มีรายการอ้างอิง</div>'}
    <h3 class="sub-h">2. ตัวเลขดิบช่วงเดียวกัน</h3>${rawTbl}
    <h3 class="sub-h">3. คำสั่งที่ส่ง Google Ads</h3>${reqHtml}
    <h3 class="sub-h">4. ประวัติ</h3>${hist}
    <details><summary>ข้อมูลเต็มของคำขอ (JSON)</summary><pre>${esc(JSON.stringify(p, null, 2))}</pre></details>
  </section>`;

  const glossary = `<details class="panel"><summary>📖 คำอธิบายตัวชี้วัด — ความหมาย + สูตร + ถ้าผิดปกติแปลว่าอะไร</summary>${table('คำอธิบายตัวชี้วัด', ['ตัวย่อ', 'ชื่อเต็ม / ความหมาย', 'สูตร', 'ถ้าผิดปกติ'], KPI_HELP.map(r => r.map(esc)))}</details>`;

  $('#proposalBody').innerHTML = `
    ${summary}
    ${tiles}
    ${acts}
    ${panel(ic('clipboard-list') + ' แผนปฏิบัติ', plan)}
    ${trend ? panel(ic('chart-line') + ' แนวโน้มรายวัน', trend, ` <span class="small muted">แท่ง = ค่าใช้จ่าย · เส้น = ลูกค้า</span>`) : ''}
    ${st ? panel(p.type === 'add_keywords' ? 'คำค้นที่จะเพิ่มเป็นคีย์เวิร์ด' : 'คำค้นที่จะกันไม่ให้โฆษณาขึ้น', st) : ''}
    ${agTbl ? panel(`กลุ่มโฆษณาในแคมเปญ ${esc(c?.name || '')}`, agTbl, ` <span class="small muted">${esc(per)} · ${fmt(G.length)} กลุ่ม · สีเทียบต้นทุนต่อลูกค้ากับทั้งแคมเปญ</span>`) : ''}
    ${adsTbl ? panel((x.ad_group_ads || []).length ? `โฆษณาในกลุ่ม ${esc(g?.name || '')}` : 'โฆษณาที่ใช้เงินสูงสุดในแคมเปญนี้', adsTbl, ` <span class="small muted">${esc(per)}</span>`) : ''}
    ${kws ? panel('คีย์เวิร์ดที่ใช้เงินสูงสุดในแคมเปญนี้', kws, ` <span class="small muted">${esc(per)} · ${fmt(x.campaign_keywords.length)} คำ</span>`) : ''}
    ${verify}
    ${glossary}`;
  restoreSorts($('#proposalBody'));
}

const RISK_RANK = { high: 3, medium: 2, low: 1 };
function renderProposals() {
  const fs = propFilter ? propFilter.split(',') : null;
  // ตัวเลือกแคมเปญมาจากคำขอที่มีอยู่ (คงค่าที่เลือกไว้)
  const camps = [...new Map(S.proposals.filter(p => p.campaign_id).map(p => [String(p.campaign_id), p.campaign_name || p.campaign_id])).entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1]), 'th'));
  const sel = $('#propCampaign');
  const opts = '<option value="">ทุกแคมเปญ</option>' + camps.map(([id, n]) => `<option value="${esc(id)}">${esc(n)}</option>`).join('');
  if (sel.dataset.opts !== opts) { sel.innerHTML = opts; sel.dataset.opts = opts; sel.value = propCamp; if (sel.value !== propCamp) propCamp = ''; }
  const hay = p => [p.code, p.campaign_name, p.ad_group_name, p.target_name, p.plan, p.reason, TYPE_TH[p.type], ...(((p.approved || p.proposed)?.keywords) || []).map(k => typeof k === 'string' ? k : k.text)].join(' ').toLowerCase();
  const list = S.proposals.filter(p => (!fs || fs.includes(p.status)) && (!propLevel || levelOf(p) === propLevel) && (!propCamp || String(p.campaign_id) === propCamp) && (!propQ || hay(p).includes(propQ)));
  const by = { new: (a, b) => String(b.created_at).localeCompare(String(a.created_at)), score: (a, b) => (b.score ?? -1) - (a.score ?? -1), risk: (a, b) => (RISK_RANK[b.risk] || 0) - (RISK_RANK[a.risk] || 0) || (b.score ?? -1) - (a.score ?? -1), expiry: (a, b) => String(a.expires_at).localeCompare(String(b.expires_at)) };
  list.sort(by[propSort] || by.new);
  const active = !!(fs || propLevel || propCamp || propQ);
  $('#propCount').textContent = active ? `แสดง ${fmt(list.length)} จาก ${fmt(S.proposals.length)} คำขอ` : `${fmt(S.proposals.length)} คำขอ`;
  $('#propReset').hidden = !active;
  sel.closest('.field').classList.toggle('active', !!propCamp);
  $('#propSearch').closest('.field').classList.toggle('active', !!propQ);
  const open = new Set([...document.querySelectorAll('#propList details[open]')].map(d => d.closest('.card')?.querySelector('.code')?.textContent));
  $('#propList').innerHTML = list.length ? list.map(p => cardHtml(p)).join('') : empty(S.proposals.length ? 'ไม่มีคำขอที่ตรงกับตัวกรอง' : 'ยังไม่มีคำขอปรับ<br>รอ n8n เรียก <code>POST /proposals</code>');
  document.querySelectorAll('#propList .card').forEach(c => { if (open.has(c.querySelector('.code')?.textContent)) c.querySelector('details').open = true; });
}
document.addEventListener('click', async e => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const p = S.proposals.find(x => x.id === b.dataset.id);
  if (!p) return;
  const act = b.dataset.act;
  try {
    if (act === 'approve') return await decide(p, 'approve', {});
    if (act === 'reject') return dialog(`ปฏิเสธ ${p.code}`, `${memberSelect()}<label>เหตุผล (ให้ AI เรียนรู้)<textarea name="reason" rows="3"></textarea></label>`, f => decide(p, 'reject', { reason: f.reason.value, user_id: f.user.value }));
    if (act === 'edit') {
      let fields = '';
      const v = p.proposed || {};
      if (p.type === 'add_negative_keywords' || p.type === 'add_keywords') fields = `<div class="muted">ติ๊กออกคำที่ไม่ต้องการ</div>` + (v.keywords || []).map((k, i) => `<label class="check"><input type="checkbox" name="kw" value="${i}" checked> ${esc(typeof k === 'string' ? k : k.text)}</label>`).join('');
      else if ('amount' in v) fields = `<label>งบใหม่ (บาท/วัน) · เดิม ${baht(p.before?.amount)}<input name="num" type="number" step="0.01" value="${esc(v.amount)}"></label>`;
      else if ('cpc_bid' in v) fields = `<label>bid ใหม่ (บาท) · เดิม ${baht(p.before?.cpc_bid)}<input name="num" type="number" step="0.01" value="${esc(v.cpc_bid)}"></label>`;
      else fields = `<label>proposed (JSON)<textarea name="json" rows="6" class="mono">${esc(JSON.stringify(v, null, 2))}</textarea></label>`;
      dialog(`แก้ไขแล้วอนุมัติ ${p.code}`, memberSelect() + fields, f => {
        let approved = JSON.parse(JSON.stringify(v));
        if (p.type === 'add_negative_keywords' || p.type === 'add_keywords') { const keep = [...f.querySelectorAll('input[name=kw]:checked')].map(x => Number(x.value)); approved.keywords = (v.keywords || []).filter((_, i) => keep.includes(i)); if (!approved.keywords.length) throw new Error('ต้องเหลืออย่างน้อย 1 คำ'); }
        else if (f.num) approved['amount' in v ? 'amount' : 'cpc_bid'] = Number(f.num.value);
        else approved = JSON.parse(f.json.value);
        return decide(p, 'approve', { approved, user_id: f.user.value });
      });
    }
  } catch (err) { toast(err.message); }
});
function memberSelect() {
  if (!S.group.members.length) throw new Error('ยังไม่มีสมาชิกกลุ่ม เพิ่มที่หน้าตั้งค่าก่อน');
  return `<label>กดในนามสมาชิกกลุ่ม<select name="user">${S.group.members.map(m => `<option value="${esc(m.user_id)}">${esc(m.name)}</option>`).join('')}</select></label>`;
}
async function decide(p, action, extra) {
  try {
    const user = extra.user_id || $('#chatUser').value || S.group.members[0]?.user_id;
    if (!user) throw new Error('ยังไม่มีสมาชิกกลุ่ม เพิ่มที่หน้าตั้งค่าก่อน');
    const r = await api(`/ui/proposals/${encodeURIComponent(p.id)}/${action}`, { ...extra, user_id: user });
    toast(`${action === 'approve' ? 'อนุมัติ' : 'ปฏิเสธ'} ${p.code} แล้ว · ${whText(r.webhook)}`, 6000);
  } catch (e) { toast('ทำไม่ได้: ' + e.message, 6000); }
  refresh();
}
function dialog(title, inner, onOk) {
  const d = $('#dlg'), f = $('#dlgForm');
  f.innerHTML = `<h1 id="dlgTitle">${esc(title)}</h1>${inner}<div class="row"><button class="btn" value="cancel">ยกเลิก</button><button class="btn primary" value="ok">ยืนยัน</button></div>`;
  (f.querySelector('textarea, input[type=number]') || f.querySelector('button[value=ok]')).autofocus = true;
  f.onsubmit = async ev => {
    if (ev.submitter?.value !== 'ok') return;
    ev.preventDefault();
    try { await onOk(f); d.close(); } catch (e) { toast(e.message); }
  };
  d.showModal();
}

// ---------- chat ----------
function renderChat() {
  const sel = $('#chatUser'), cur = sel.value;
  sel.innerHTML = S.group.members.map(m => `<option value="${esc(m.user_id)}">${esc(m.name)}</option>`).join('');
  if (cur) sel.value = cur;
  const noMember = !S.group.members.length;
  $('#chatText').disabled = noMember; $('#chatForm button').disabled = noMember;
  $('#chatText').placeholder = noMember ? 'เพิ่มสมาชิกกลุ่มที่หน้าตั้งค่าก่อน' : 'พิมพ์สั่งบอท เช่น สรุปยอดเมื่อวาน';
  $('#memberLine').textContent = `สมาชิก ${S.group.members.length} คน (= คนที่อนุมัติได้) · พิมพ์แล้ว mock ส่ง webhook bot.message ไป n8n`;
  const sig = JSON.stringify([S.messages.at(-1)?.message_id, S.messages.length, S.proposals.map(p => p.status + p.updated_at).join()]);
  if (sig !== renderChat.sig) {
    renderChat.sig = sig;
    const byId = Object.fromEntries(S.messages.map(m => [m.message_id, m]));
    const props = Object.fromEntries(S.proposals.map(p => [p.id, p]));
    const body = $('#chatBody');
    const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
    body.innerHTML = S.messages.length ? S.messages.map(m => {
      const r = m.reply_to_message_id && byId[m.reply_to_message_id];
      const mention = (m.mention_user_ids || []).map(id => `<span class="mention">@${esc(S.group.members.find(x => x.user_id === id)?.name || id)}</span> `).join('');
      const content = m.kind === 'card' && props[m.proposal_id] ? cardHtml(props[m.proposal_id], true) : `<div>${mention}${esc(m.text)}</div>`;
      if (m.from === 'system') return `<div class="msg system">${esc(m.text)}</div>`;
      return `<div class="msg ${esc(m.from)}${['compare', 'alert'].includes(m.kind) ? ' ' + m.kind : ''}"><div class="who">${esc(m.user_name || m.from)} · ${esc(new Date(m.sent_at).toLocaleTimeString('th-TH'))}</div>${r ? `<div class="reply">↪ ${esc((r.user_name || '') + ': ' + r.text.slice(0, 60))}</div>` : ''}${content}<button type="button" class="rbtn" data-reply="${esc(m.message_id)}">ตอบกลับ</button></div>`;
    }).join('') : '<div class="muted" style="text-align:center;margin:auto">ยังไม่มีข้อความ</div>';
    if (atBottom || !renderChat.done) body.scrollTop = body.scrollHeight;
    renderChat.done = true;
  }
  $('#typing').hidden = !S.typing;
}
$('#chatBody').addEventListener('click', e => {
  const r = e.target.closest('[data-reply]');
  if (!r) return;
  replyTo = r.dataset.reply;
  $('#replyHint').innerHTML = `ตอบกลับ ${esc(replyTo)} · <button type="button" class="rbtn" id="cancelReply">ยกเลิก</button>`;
  $('#chatText').focus();
});
$('#replyHint').addEventListener('click', e => { if (e.target.id === 'cancelReply') { replyTo = null; $('#replyHint').textContent = ''; } });
$('#chatForm').onsubmit = async e => {
  e.preventDefault();
  const text = $('#chatText').value.trim();
  if (!text) return;
  $('#chatText').value = '';
  try {
    const r = await api('/ui/chat', { user_id: $('#chatUser').value, text, reply_to_message_id: replyTo });
    if (r.webhook.error || r.webhook.status >= 400) toast(whText(r.webhook), 6000);
  } catch (err) { toast(err.message); }
  replyTo = null; $('#replyHint').textContent = '';
  chatWaitUntil = Date.now() + 30000;
  refresh();
};

// ---------- summaries ----------
function renderSummaries() {
  $('#sumList').innerHTML = S.summaries.length ? S.summaries.map(s => `<article class="card">
    <header><h3>${esc(s.title || 'บทสรุป')}</h3><span class="meta">${esc(when(s.created_at))}</span></header>
    <div>
      <div class="meta">${esc(s.customer_id || '')} · ${esc(s.period_from || '?')} ถึง ${esc(s.period_to || '?')}${s.notify ? ' · ส่งเข้ากลุ่มแล้ว' : ''}</div>
      ${(s.highlights || []).length ? `<div class="ev" style="margin:8px 0">${s.highlights.map(h => pill(h.tone === 'good' ? 'good' : h.tone === 'bad' ? 'bad' : 'none', `${h.label}: ${h.value}`)).join('')}</div>` : ''}
      <p style="white-space:pre-wrap;margin:6px 0 0">${esc(s.body || '')}</p>
    </div></article>`).join('') : empty('ยังไม่มีบทสรุป<br>รอ n8n เรียก <code>POST /summaries</code>');
}

// ---------- log ----------
async function renderLog() {
  if (logView === 'wh') {
    $('#logBody').innerHTML = S.webhooks.length ? panel('Webhook ที่ส่งไป n8n', table('webhook log', ['เวลา', 'event', 'URL', 'ผล', { t: 'ms', n: 1 }, 'รายละเอียด'], S.webhooks.map(w => [esc(when(w.at)), `<code>${esc(w.event)}</code>`, `<span class="small">${esc(w.url)}</span>`, w.error ? pill('bad', w.error) : pill(w.status < 300 ? 'good' : 'bad', 'HTTP ' + w.status), fmt(w.ms), `<details><summary>ดู</summary><pre>${esc(JSON.stringify({ data: w.data, signed: w.signed, response: w.response }, null, 2))}</pre></details>`]))) : empty('ยังไม่ได้ส่ง webhook');
    return;
  }
  try {
    const { log, total } = await api('/ui/log');
    $('#logBody').innerHTML = log.length ? panel('API ที่ n8n เรียก', table('api log', ['เวลา', 'method', 'path', 'ผล', { t: 'ms', n: 1 }, 'request / response'], log.map(l => [esc(when(l.at)), esc(l.method), `<code>${esc(l.path)}</code>`, pill(l.status < 300 ? 'good' : l.status < 500 ? 'warn' : 'bad', l.status), fmt(l.ms), `<details><summary>ดู</summary><pre>${esc(pretty(l.request))}</pre><pre>${esc(pretty(l.response))}</pre></details>`])), ` <span class="small muted">แสดง 300 จาก ${fmt(total)} รายการในฐานข้อมูล (เก็บล่าสุด 5,000)</span> <button type="button" class="btn" id="reloadLog">โหลดใหม่</button>`) : empty('n8n ยังไม่ได้เรียก API ของ mock');
  } catch (e) { $('#logBody').innerHTML = empty(esc(e.message)); }
}
function pretty(s) { if (!s) return '(ไม่มี body)'; try { return JSON.stringify(JSON.parse(s), null, 2); } catch { return s; } }
$('#logBody').addEventListener('click', e => { if (e.target.id === 'reloadLog') renderLog(); });

// ---------- settings ----------
function renderSettings() {
  if (!S) return setTimeout(renderSettings, 300);
  const c = S.config;
  $('#settingsBody').innerHTML = `
    ${panel('การเชื่อมต่อ n8n', `<div class="kv">
      <div>Base URL (จาก container n8n)</div><div><code>http://smartboss-mock:8080</code> <span class="muted small">ใส่ใน smartboss_base_url</span></div>
      <div>Base URL (จากเครื่องนี้)</div><div><code>${esc(location.origin)}</code></div>
      <div>Token (Header Auth)</div><div class="row">Name <code>Authorization</code> Value <code>Bearer ${esc(c.api_token)}</code> <button type="button" class="btn" id="regen">ออก token ใหม่</button></div>
      <div><label for="whUrl">Webhook URL (ส่งไป n8n)</label></div><div class="row"><input id="whUrl" style="flex:1;min-width:240px" value="${esc(c.webhook_url)}"><button type="button" class="btn primary" id="saveWh">บันทึก</button><button type="button" class="btn" id="ping">ส่ง ping</button></div>
      <div>Webhook secret</div><div>${c.webhook_secret_set ? pill('good', 'ตั้งแล้ว') + ' <span class="muted small">อ่านจาก env SMARTBOSS_WEBHOOK_SECRET</span>' : pill('bad', 'ยังไม่ได้ตั้ง') + ' <span class="muted small">n8n จะตรวจลายเซ็นไม่ผ่าน</span>'}</div>
    </div>`)}
    ${panel('สมาชิกกลุ่ม ' + ic('robot') + ' Ads Agent', `<label class="sr" for="members">สมาชิก</label><textarea id="members" rows="5" class="mono">${esc(S.group.members.map(m => m.user_id + ', ' + m.name).join('\n'))}</textarea>
      <div class="row" style="margin-top:8px"><button type="button" class="btn primary" id="saveMembers">บันทึกสมาชิก</button><span class="muted small">บรรทัดละคน: user_id, ชื่อ · คนในกลุ่มคือคนที่กดอนุมัติได้</span></div>`)}
    ${panel('เกณฑ์ KPI · เป้าหมาย · นโยบายคำขอปรับ', `<label class="sr" for="settingsJson">settings JSON</label><textarea id="settingsJson" rows="22" class="mono">${esc(JSON.stringify(S.settings, null, 2))}</textarea>
      <div class="row" style="margin-top:8px"><button type="button" class="btn primary" id="saveSettings">บันทึก settings</button><span class="muted small">ค่าที่ GET /settings คืนให้ AI</span></div>`)}
    ${panel('ฐานข้อมูล', `<p class="muted small" style="margin:0 0 10px">PostgreSQL <code>${esc(c.db_file)}</code> ใน Docker volume <code>workflows-2-1_pgdata</code> · ลบแล้วกู้คืนไม่ได้</p>
      <div class="row">
      <button type="button" class="btn danger" data-clear="ads">ลบข้อมูลโฆษณา + บัญชี + รอบดึง</button>
      <button type="button" class="btn danger" data-clear="analyses">ลบผลวิเคราะห์</button>
      <button type="button" class="btn danger" data-clear="proposals">ลบคำขอปรับ</button>
      <button type="button" class="btn danger" data-clear="chat">ลบแชท</button>
      <button type="button" class="btn danger" data-clear="summaries">ลบบทสรุป</button>
      <button type="button" class="btn danger" data-clear="logs">ลบ log</button>
      <button type="button" class="btn danger" data-clear="all">ลบทั้งหมด</button></div>`)}`;
  const run = (id, fn) => $('#' + id).onclick = async () => { try { await fn(); refresh(); } catch (e) { toast(e.message, 6000); } };
  run('regen', async () => { if (!confirm('ออก token ใหม่? ต้องไปแก้ credential ใน n8n ด้วย')) return; await api('/ui/config', { regenerate_token: true }); await refresh(); renderSettings(); toast('ออก token ใหม่แล้ว'); });
  run('saveWh', async () => { await api('/ui/config', { webhook_url: $('#whUrl').value }); toast('บันทึก webhook URL แล้ว'); });
  run('ping', async () => { const r = await api('/ui/ping', {}); toast(whText(r.webhook), 6000); });
  run('saveMembers', async () => { const members = $('#members').value.split('\n').map(l => l.trim()).filter(Boolean).map(l => { const i = l.indexOf(','); if (i < 1) throw new Error('รูปแบบต้องเป็น user_id, ชื่อ: ' + l); return { user_id: l.slice(0, i).trim(), name: l.slice(i + 1).trim() }; }); await api('/ui/members', { members }); toast('บันทึกสมาชิกแล้ว'); });
  run('saveSettings', async () => { await api('/ui/settings', { settings: JSON.parse($('#settingsJson').value) }); toast('บันทึก settings แล้ว'); });
  document.querySelectorAll('[data-clear]').forEach(b => b.onclick = async () => {
    if (!confirm(b.textContent + '? ลบแล้วกู้คืนไม่ได้ (token, URL, สมาชิก และ settings ไม่ถูกลบ)')) return;
    try { await api('/ui/clear', { what: b.dataset.clear }); toast('ลบแล้ว'); refresh(); } catch (e) { toast(e.message, 6000); }
  });
}
