'use strict';
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (v, d = 0) => v === null || v === undefined || v === '' ? '-' : Number(v).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: 0 });
const baht = v => v === null || v === undefined ? '-' : '฿' + fmt(v, 2);
const pct = (v, d = 2) => v === null || v === undefined ? '-' : fmt(v * 100, d) + '%';
const when = iso => iso ? new Date(iso).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'medium' }) : '-';
const ago = iso => { if (!iso) return 'ไม่เคย'; const s = (Date.now() - Date.parse(iso)) / 1000; return s < 60 ? Math.max(0, Math.round(s)) + ' วินาทีที่แล้ว' : s < 3600 ? Math.round(s / 60) + ' นาทีที่แล้ว' : s < 86400 ? Math.round(s / 3600) + ' ชม.ที่แล้ว' : Math.round(s / 86400) + ' วันที่แล้ว'; };
const STATUS_TH = { pending: 'รออนุมัติ', approved: 'อนุมัติแล้ว รอ n8n', executing: 'กำลังยิง', applied: 'สำเร็จ', failed: 'ล้มเหลว', stale: 'stale', rejected: 'ปฏิเสธ', expired: 'หมดอายุ', success: 'สำเร็จ', retried: 'ลองซ้ำ', good: 'ดี', warn: 'เฝ้าดู', bad: 'แย่', none: '-', opportunity: 'โอกาส' };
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
function go(name) {
  tab = name;
  document.querySelectorAll('#nav button').forEach(b => { if (b.dataset.tab === name) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  document.querySelectorAll('.view').forEach(s => s.hidden = s.id !== 'tab-' + name);
  if (name === 'data') { lastDataSig = ''; loadData(); }
  if (name === 'settings') renderSettings();
  if (name === 'log') renderLog();
  if (name === 'compare') { loadCompare(); if (S) renderConn(); }
  renderActive(true);
  history.replaceState(null, '', '#' + name);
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
const STATUS_EN = { ENABLED: 'เปิด', PAUSED: 'หยุด', REMOVED: 'ลบแล้ว', ACTIVE: 'เปิด', ENABLE: 'เปิด', DISABLE: 'หยุด' };
const state = s => s ? `<span class="state s-${esc(String(s).toLowerCase())}">${esc(STATUS_EN[s] || s)}</span>` : '<span class="muted">-</span>';

// ---------- ตารางเรียงได้ (คลิกหัวคอลัมน์) ----------
// cols: { t, type: 'text' | 'number', sorted?: 'descending' } · rows: [[{ h: html, v: ค่าใช้เรียง }]] คอลัมน์แรกเป็น row header
const C = (h, v) => ({ h, v: v ?? '' });
function dataTable(id, caption, cols, rows) {
  const cap = `cap-${id}`;
  const saved = sortState[id];
  const th = cols.map((c, i) => {
    const sort = saved ? (saved.index === i ? saved.dir : null) : c.sorted;
    return `<th scope="col" data-type="${c.type || 'text'}"${c.type === 'number' ? ' class="n"' : ''}${sort ? ` aria-sort="${sort}"` : ''}><button type="button" commandfor="${id}" command="--sort" aria-description="เรียงลำดับได้">${esc(c.t)}<svg class="sort-ico" viewBox="0 0 10 14" aria-hidden="true"><path class="up" d="M5 1 9 6H1z"/><path class="down" d="M5 13 1 8h8z"/></svg></button></th>`;
  }).join('');
  const body = rows.map(r => `<tr>${r.map((c, i) => i === 0 ? `<th scope="row" data-value="${esc(c.v)}">${c.h}</th>` : `<td data-label="${esc(cols[i].t)}" data-value="${esc(c.v)}"${cols[i].type === 'number' ? ' class="n"' : ''}>${c.h}</td>`).join('')}</tr>`).join('');
  return `<div class="table-wrap" tabindex="0" role="region" aria-labelledby="${cap}"><table id="${id}"><caption id="${cap}" class="sr">${esc(caption)}</caption><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table></div>`;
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
  for (const id of ['#dataBody', '#compareBody']) $(id).addEventListener('click', e => { const b = e.target.closest('button[command="--sort"]'); if (b) sortBy(b); });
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
async function refresh() {
  try {
    S = await api('/ui/state');
    renderConn();
    renderActive();
    const sig = JSON.stringify([S.counts, S.ingest_runs[0]?.id]);
    if (tab === 'data' && sig !== lastDataSig) loadData();
    if (tab === 'compare' && sig !== lastCmpSig) loadCompare();
  } catch (e) { $('#conn').innerHTML = `<b><span class="dot off"></span> mock ไม่ตอบ</b><span class="detail">${esc(e.message)}</span>`; }
}
// poll ทุก 5 วิ เฉพาะตอนเปิดหน้าอยู่ · server ตอบ 304 ถ้าไม่มีอะไรเปลี่ยน · วาดใหม่เฉพาะส่วนที่ข้อมูลเปลี่ยน
setInterval(() => { if (!document.hidden) refresh(); }, 5000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
const fromHash = () => { const h = location.hash.slice(1); if (h && h !== tab && document.getElementById('tab-' + h)) go(h); };
window.addEventListener('hashchange', fromHash);
refresh().then(fromHash);

function renderConn() {
  const c = S.connection;
  $('#conn').innerHTML = `<b><span class="dot ${c.online ? 'on' : 'off'}"></span>n8n ${c.online ? 'ออนไลน์' : 'ออฟไลน์'}</b><span class="detail">เรียกล่าสุด ${esc(ago(c.last_seen))}</span><span class="detail">heartbeat ${esc(ago(c.last_heartbeat))}</span>`;
  $('#pendingBadge').hidden = !S.pending; $('#pendingBadge').textContent = S.pending;
  // ป้ายเปรียบเทียบ = เรื่องที่ควรดูของข้อมูลชุดล่าสุดที่ยังไม่ได้เปิดดู · เปิดหน้าเปรียบเทียบแล้วหาย จนมีข้อมูลวันใหม่
  const cmpKey = cmpSeenKey();
  if (tab === 'compare' && cmpKey) localStorage.setItem('cmpSeen', cmpKey);
  const unseen = !!S.compare?.alerts && localStorage.getItem('cmpSeen') !== cmpKey;
  $('#alertBadge').hidden = !unseen; $('#alertBadge').textContent = unseen ? S.compare.alerts : '';
}
const cmpSeenKey = () => S?.compare?.date ? `${S.compare.date}:${S.compare.alerts}:${S.ingest_runs[0]?.id || ''}` : '';
// วาดใหม่เฉพาะเมื่อข้อมูลของหน้านั้นเปลี่ยน (ไม่งั้นการ์ดกระพริบ/เลื่อนหลุดทุกรอบ poll)
const drawn = {};
function changed(view, data) { const k = JSON.stringify(data); if (drawn[view] === k) return false; drawn[view] = k; return true; }
function renderActive(force) {
  if (!S) return;
  if (force) for (const k in drawn) delete drawn[k];
  if (tab === 'overview') renderOverview();
  if (tab === 'proposals' && changed('proposals', [S.proposals, S.group, propFilter])) renderProposals();
  if (tab === 'chat' && changed('chat', [S.messages, S.typing, S.group])) renderChat();
  if (tab === 'summaries' && changed('summaries', S.summaries)) renderSummaries();
  if (tab === 'log' && logView === 'wh') renderLog();
}

// ---------- overview ----------
function renderOverview() {
  const c = S.connection, run = S.ingest_runs[0], C = S.counts;
  const by = s => s.reduce((n, k) => n + (S.by_status[k] || 0), 0);
  const hb = c.heartbeat_body ? Object.entries(c.heartbeat_body).map(([k, v]) => `<code>${esc(k)}=${esc(typeof v === 'object' ? JSON.stringify(v) : v)}</code>`).join(' ') : '';
  $('#overviewBody').innerHTML = `
    <div class="note">ทุกตัวเลขในหน้านี้มาจากสิ่งที่ workflow n8n ส่งเข้ามาจริง เก็บไว้ใน SQLite <code>${esc(S.config.db_file)}</code></div>
    ${S.group.members.length ? '' : '<div class="note warn">ยังไม่มีสมาชิกกลุ่ม 🤖 Ads Agent จึงยังกดอนุมัติ/ปฏิเสธหรือพิมพ์แชทไม่ได้ เพิ่มได้ที่หน้าตั้งค่า</div>'}
    <div class="grid">
      ${kpi('สถานะ n8n', `<span class="dot ${c.online ? 'on' : 'off'}"></span> ${c.online ? 'ออนไลน์' : 'ออฟไลน์'}`, 'เรียก API ล่าสุด ' + esc(ago(c.last_seen)))}
      ${kpi('ข้อมูลล่าสุดจาก n8n', run ? pill(run.status) : 'ยังไม่มี', run ? `${esc(run.platform)} · ${esc(run.from || '?')} ถึง ${esc(run.to || '?')} · ${esc(ago(run.received_at))}` : 'รอ /ingest/complete')}
      ${kpi('แถวข้อมูล Google', fmt(C.campaign_daily + C.ad_group_daily + C.keyword_daily + C.search_term_daily), `แคมเปญ ${fmt(C.campaign_daily)} · กลุ่ม ${fmt(C.ad_group_daily)} · คีย์เวิร์ด ${fmt(C.keyword_daily)} · คำค้น ${fmt(C.search_term_daily)}`)}
      ${kpi('แถวข้อมูล Meta / TikTok', fmt(C.social_daily), '/ingest/meta/adsets · /ingest/tiktok/adgroups')}
      ${kpi('คำขอรออนุมัติ', fmt(by(['pending'])), `กำลังยิง ${by(['approved', 'executing'])} · สำเร็จ ${by(['applied'])} · ล้มเหลว ${by(['failed', 'stale'])}`)}
      ${kpi('บทสรุปจาก AI', fmt(S.summary_count), S.summaries[0] ? 'ล่าสุด ' + esc(ago(S.summaries[0].created_at)) : 'ยังไม่มี')}
      ${kpi('เปรียบเทียบล่าสุด (Google)', S.compare?.date ? (S.compare.alerts ? pill(S.compare.bad ? 'bad' : 'warn', 'ควรดู ' + S.compare.alerts + ' เรื่อง') : pill('good', 'ปกติ')) : 'ยังไม่มี', S.compare?.date ? esc(S.compare.date) + ' เทียบเฉลี่ย 7/14/30 วัน' : 'รอข้อมูลจาก n8n')}
    </div>
    ${panel('Heartbeat ล่าสุด', c.last_heartbeat ? `<div class="row">${esc(when(c.last_heartbeat))} <span class="muted">จาก ${esc(c.ip || '-')}</span> ${hb}</div>` : '<div class="muted">ยังไม่เคยได้รับ (POST /heartbeat)</div>')}
    ${panel('บัญชีโฆษณา', S.accounts.length ? table('บัญชีโฆษณา', ['customer_id', 'ชื่อ', 'สกุลเงิน', 'time zone'], S.accounts.map(a => [esc(a.customer_id), esc(a.name), esc(a.currency_code), esc(a.time_zone)])) : '<div class="muted">ยังไม่มี n8n ส่งมา (POST /accounts)</div>')}
    ${panel('รอบดึงข้อมูล', S.ingest_runs.length ? table('รอบดึงข้อมูล', ['เวลา', 'แพลตฟอร์ม', 'บัญชี', 'ช่วง', 'สถานะ', { t: 'แถว', n: 1 }, { t: 'ใช้เวลา', n: 1 }, 'error'], S.ingest_runs.map(r => [esc(when(r.received_at)), esc(r.platform), esc(r.customer_id), `${esc(r.from || '-')} → ${esc(r.to || '-')}`, pill(r.status), fmt(r.rows_upserted), r.duration_ms != null ? fmt(r.duration_ms / 1000, 1) + ' วิ' : '-', esc(r.error || '')])) : '<div class="muted">ยังไม่มี (POST /ingest/complete)</div>')}`;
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
function missingRuns(c) {
  const { from } = period(), have = new Set(c?.dates || []), runs = [];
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
    { id: 'campaigns', label: 'แคมเปญ', count: r.campaigns.length, html: rowsOr(r.campaigns, () => dataTable('t-campaigns', 'แคมเปญ', [{ t: 'แคมเปญ' }, { t: 'สถานะ' }, { t: 'งบ/วัน', type: 'number' }, { t: 'ค่าใช้จ่าย', type: 'number', sorted: 'descending' }, { t: 'คลิก', type: 'number' }, { t: 'CTR', type: 'number' }, { t: 'Conv.', type: 'number' }, { t: 'CPA', type: 'number' }, { t: 'Budget lost IS', type: 'number' }, ...cpaCols],
      r.campaigns.map(x => [C(pick('campaign_id', x.campaign_id, x.name) + sub(`${x.campaign_id} · ${x.channel_type || ''}`), x.name), C(state(x.status), x.status), money(x.daily_budget), money(x.cost), m(x.clicks), per(x.ctr), m(x.conversions, 1), money(x.cpa), per(x.search_budget_lost_is, 1), ...cpaCell(x)])), none) },
    { id: 'ad_groups', label: 'กลุ่มโฆษณา', count: r.ad_groups.length, html: r.options.ad_groups.length ? rowsOr(r.ad_groups, () => dataTable('t-adgroups', 'กลุ่มโฆษณา', [{ t: 'กลุ่มโฆษณา' }, { t: 'แคมเปญ' }, { t: 'สถานะ' }, { t: 'ค่าใช้จ่าย', type: 'number', sorted: 'descending' }, { t: 'คลิก', type: 'number' }, { t: 'Conv.', type: 'number' }, { t: 'CPA', type: 'number' }, ...cpaCols],
      r.ad_groups.map(x => [C(pick('ad_group_id', x.ad_group_id, x.name) + sub(x.ad_group_id), x.name), C(pick('campaign_id', x.campaign_id, x.campaign_name || x.campaign_id), x.campaign_name), C(state(x.status), x.status), money(x.cost), m(x.clicks), m(x.conversions, 1), money(x.cpa), ...cpaCell(x)])), none) : empty('ยังไม่มี <code>/ingest/ad-groups</code>') },
    { id: 'keywords', label: 'คีย์เวิร์ด', count: rc.keywords[0], note: rc.keywords[0] > 200 ? `แสดง 200 คำแรกที่ใช้เงินมากที่สุด จาก ${fmt(rc.keywords[0])} คำ · กรองหรือค้นหาเพื่อดูคำอื่น` : '', html: rc.keywords[1] || Object.keys(filt).length ? rowsOr(r.keywords, () => dataTable('t-keywords', 'คีย์เวิร์ด', [{ t: 'คีย์เวิร์ด' }, { t: 'Match' }, { t: 'สถานะ' }, { t: 'กลุ่ม' }, { t: 'ค่าใช้จ่าย', type: 'number', sorted: 'descending' }, { t: 'คลิก', type: 'number' }, { t: 'Conv.', type: 'number' }, { t: 'CPA', type: 'number' }, ...cpaCols],
      r.keywords.map(x => [C(esc(x.text) + sub(x.criterion_id), x.text), C(esc(x.match_type || ''), x.match_type), C(state(x.status), x.status), C(pick('ad_group_id', x.ad_group_id, x.ad_group_name || x.ad_group_id), x.ad_group_name), money(x.cost), m(x.clicks), m(x.conversions, 1), money(x.cpa), ...cpaCell(x)])), none) : empty('ยังไม่มี <code>/ingest/keywords</code>') },
    { id: 'wasted', label: 'คำค้นไม่มี conversion', count: r.wasted_search_terms.length, note: `คลิก ≥ ${esc(r.benchmarks.wasted_min_clicks)} แต่ไม่มี conversion · 50 คำแรกตามค่าใช้จ่าย`, html: rowsOr(r.wasted_search_terms, () => dataTable('t-wasted', 'คำค้นหาที่ไม่มี conversion', [{ t: 'คำค้นหา' }, { t: 'กลุ่ม' }, { t: 'ค่าใช้จ่าย', type: 'number', sorted: 'descending' }, { t: 'คลิก', type: 'number' }, { t: 'Impr.', type: 'number' }],
      r.wasted_search_terms.map(x => { const g = optName(r.options.ad_groups, x.ad_group_id); return [C(esc(x.search_term), x.search_term), C(x.ad_group_id ? pick('ad_group_id', x.ad_group_id, g) : '-', g), money(x.cost), m(x.clicks), m(x.impressions)]; })), 'ไม่มีคำค้นที่เข้าเกณฑ์') }
  ];
  $('#dataBody').innerHTML = `
    ${kpis([
      kpi('ค่าใช้จ่าย', baht(t.cost), delta(c.cost, true)), kpi('Conversions', fmt(t.conversions, 1), delta(c.conversions)),
      kpi('CPA', baht(t.cpa), delta(c.cpa, true)), kpi('คลิก', fmt(t.clicks), delta(c.clicks)),
      kpi('Impressions', fmt(t.impressions), delta(c.impressions)), kpi('CTR', pct(t.ctr), delta(c.ctr)),
      kpi('มูลค่า conversion', baht(t.conversions_value), delta(c.conversions_value)), kpi('ROAS', t.roas ?? '-', delta(c.roas))])}
    <div class="split">${panel('ค่าใช้จ่ายและ conversion รายวัน', chart(r.daily, r.coverage))}${findingsList(r)}</div>
    ${tabs(views)}`;
}
function chart(daily, cov) {
  if (!daily.length) return '<div class="muted">-</div>';
  const { from } = period(), n = cov?.days || daily.length;
  const dateAt = i => new Date(Date.parse(from) + i * 864e5).toISOString().slice(0, 10);
  const byDate = new Map(daily.map(d => [d.date, d]));
  const W = 1000, H = 220, L = 8, B = 22, T = 8, bw = (W - L * 2) / n;
  const maxC = Math.max(...daily.map(d => d.cost), 1), maxV = Math.max(...daily.map(d => d.conversions), 1);
  const y = (v, max) => H - B - (v / max) * (H - B - T);
  const grid = [0.25, 0.5, 0.75, 1].map(f => `<line class="grid-line" x1="${L}" x2="${W - L}" y1="${y(f, 1)}" y2="${y(f, 1)}"/>`).join('');
  let bars = '', segs = [], seg = [];
  for (let i = 0; i < n; i++) {
    const d = byDate.get(dateAt(i)), x = L + i * bw;
    if (!d) { if (seg.length) segs.push(seg); seg = []; continue; } // เส้น conversion ขาดตรงวันที่ไม่มีข้อมูล ไม่ลากข้าม
    bars += `<rect class="bar" rx="2" x="${x + bw * 0.15}" y="${y(d.cost, maxC)}" width="${bw * 0.7}" height="${H - B - y(d.cost, maxC)}"><title>${d.date}\nค่าใช้จ่าย ${baht(d.cost)}\nconversion ${fmt(d.conversions, 1)}\nCPA ${baht(d.cpa)}</title></rect>`;
    seg.push(`${x + bw / 2},${y(d.conversions, maxV)}`);
  }
  if (seg.length) segs.push(seg);
  const lines = segs.map(p => p.length > 1 ? `<polyline class="line" points="${p.join(' ')}"/>` : `<circle class="dot" cx="${p[0].split(',')[0]}" cy="${p[0].split(',')[1]}" r="3"/>`).join('');
  const step = Math.ceil(n / 10);
  const labels = Array.from({ length: n }, (_, i) => i % step === 0 ? `<text class="axis" x="${L + i * bw + bw / 2}" y="${H - 6}" text-anchor="middle">${dateAt(i).slice(5)}</text>` : '').join('');
  // ช่วงที่ไม่มีข้อมูล: แถบลายทแยง (HTML ซ้อนบนกราฟ เพราะ SVG ยืดแบบ preserveAspectRatio=none ทำให้ตัวหนังสือเบี้ยว)
  const runs = cov ? missingRuns(cov) : [];
  const gaps = runs.map(g => `<div class="nodata" style="inset-inline-start:${(L + g.start * bw) / W * 100}%;inline-size:${g.len * bw / W * 100}%" title="${thRange(g.from, g.to)}: ไม่มีข้อมูล">${g.len * bw / W > 0.12 ? `<span>ไม่มีข้อมูล<br>${thRange(g.from, g.to)}</span>` : ''}</div>`).join('');
  const summary = runs.length ? `มีข้อมูล ${fmt(cov.days_with_data)} จาก ${fmt(n)} วัน (${thRange(cov.first, cov.last)}) · วันที่เป็นลายทแยงยังไม่ได้ดึงข้อมูลมา` : `มีข้อมูลครบทั้ง ${fmt(n)} วัน`;
  return `<figure class="chart-fig">
    <div class="legend"><span><i style="background:var(--chart-cost)"></i>ค่าใช้จ่าย (สูงสุด ${baht(maxC)})</span><span><i style="background:var(--chart-conv)"></i>Conversions (สูงสุด ${fmt(maxV, 1)})</span>${runs.length ? '<span><i class="nodata-swatch"></i>ไม่มีข้อมูล</span>' : ''}</div>
    <div class="chart-box"><svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="กราฟค่าใช้จ่ายและ conversion รายวัน ${n} วัน">${grid}${bars}${lines}${labels}</svg>${gaps}</div>
    <figcaption class="small muted">${summary}</figcaption></figure>`;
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
  $('#dataBody').innerHTML = `${kpis([kpi('Spend', baht(t.cost)), kpi('Results', fmt(t.conversions, 1)), kpi('Cost / result', baht(t.cpa)), kpi('ROAS', t.roas ?? '-'), kpi('คลิก', fmt(t.clicks)), kpi('Impressions', fmt(t.impressions))])}
    ${panel(`${unit} <span class="count">${fmt(r.items.length)}</span>`, rowsOr(r.items, () => dataTable('t-social', unit, [{ t: 'ชื่อ' }, { t: 'แคมเปญ' }, { t: 'สถานะ' }, { t: 'งบ/วัน', type: 'number' }, { t: 'Spend', type: 'number', sorted: 'descending' }, { t: 'คลิก', type: 'number' }, { t: 'Results', type: 'number' }, { t: 'Cost/result', type: 'number' }],
      r.items.map(x => [C(esc(x.name) + sub(x.id), x.name), C(x.campaign_id ? pick('campaign_id', x.campaign_id, x.campaign_name || x.campaign_id) : '-', x.campaign_name), C(state(x.status), x.status), money(x.daily_budget), money(x.cost), m(x.clicks), m(x.conversions, 1), money(x.cpa)])), 'ไม่มีรายการที่ตรงกับตัวกรอง'))}`;
}
// ---------- เปรียบเทียบ (วันที่เลือก vs ค่าเฉลี่ยต่อวัน 7 / 14 / 30 วันก่อนหน้า) ----------
let cmpPlatform = 'google', cmpWindow = 7, lastCmpSig = '';
// [key, label, รูปแบบ, ยิ่งน้อยยิ่งดี] · null = ไม่บอกดี/แย่ (ใช้เงินมาก/น้อยขึ้นกับเป้า) แสดงสีกลาง
const CMP_ROWS = [['cost', 'ค่าใช้จ่าย', 'baht', null], ['conversions', 'Conversions', 'n1'], ['cpa', 'CPA', 'baht', true], ['clicks', 'คลิก', 'n0'], ['impressions', 'Impressions', 'n0'], ['ctr', 'CTR', 'pct'], ['cpc', 'CPC', 'baht', true], ['conversions_value', 'มูลค่า conversion', 'baht'], ['roas', 'ROAS', 'n2']];
const cmpFmt = (f, v) => f === 'baht' ? baht(v) : f === 'pct' ? pct(v) : fmt(v, f === 'n1' ? 1 : f === 'n2' ? 2 : 0);
function chg(v, inverse) {
  if (v === null || v === undefined) return '<span class="muted">-</span>';
  const good = inverse ? v < 0 : v > 0;
  return `<span class="delta ${v === 0 || inverse === null ? 'flat' : good ? 'up' : 'down'}">${v > 0 ? '▲' : v < 0 ? '▼' : '•'} ${fmt(Math.abs(v), 1)}%</span>`;
}
const ALERT_TH = { bad: 'สำคัญ', warn: 'เฝ้าดู' };
async function loadCompare() {
  if (!S) return;
  lastCmpSig = JSON.stringify([S.counts, S.ingest_runs[0]?.id]);
  const body = $('#compareBody');
  body.setAttribute('aria-busy', 'true');
  try {
    const want = cmpPlatform + cmpWindow;
    const c = await api(`/ui/compare?platform=${cmpPlatform}&window=${cmpWindow}`);
    if (want !== cmpPlatform + cmpWindow) return;
    renderCompare(c);
    restoreSorts(body);
  } catch (e) { body.innerHTML = empty('โหลดไม่ได้: ' + esc(e.message)); }
  finally { body.removeAttribute('aria-busy'); }
}
$('#cmpPlatform').onchange = e => { cmpPlatform = e.target.value; loadCompare(); };
// วันล่าสุดเสมอ · เลือกแค่ช่วงที่ใช้เทียบ
segment('#cmpWindow', 'w', v => { cmpWindow = Number(v); loadCompare(); });

function renderCompare(c) {
  const body = $('#compareBody');
  if (!c.date) { body.innerHTML = empty(`ยังไม่มีข้อมูล ${esc(cmpPlatform === 'google' ? 'Google Ads' : cmpPlatform)}<br>รอ workflow n8n ส่ง <code>/ingest/*</code> แล้ว <code>/ingest/complete</code>`); return; }
  const t = c.totals, W = c.windows.filter(w => w.days === c.alert_window).slice(0, 1);
  const wLabel = w => `เฉลี่ย ${w.days} วัน`;
  const wNote = w => w.days_with_data < w.days ? `มีข้อมูล ${w.days_with_data} จาก ${w.days} วัน` : `${thRange(w.from, w.to)}`;
  $('#compareLine').textContent = `${thDate(c.date)} ${c.date.slice(0, 4)} (วันล่าสุด) เทียบกับค่าเฉลี่ยต่อวันของ ${W[0].days} วันก่อนหน้า`;

  const tile = ([k, label, f, inv]) => kpi(label, cmpFmt(f, t[k]), W.map(w => `<span class="cmp-chip">${chg(w.change_pct[k], inv)} เทียบเฉลี่ย ${w.days} วัน ${cmpFmt(f, w.avg[k])}</span>`).join(' '));
  const item = a => `<li class="finding ${esc(a.level)}"><span class="lv">${esc(ALERT_TH[a.level] || a.level)}</span><span>${esc(a.message)}</span></li>`;
  const alerts = c.alerts.length
    ? `<ul class="findings">${c.alerts.slice(0, 8).map(item).join('')}</ul>${c.alerts.length > 8 ? `<details class="more"><summary>ดูอีก ${c.alerts.length - 8} รายการ</summary><ul class="findings">${c.alerts.slice(8).map(item).join('')}</ul></details>` : ''}`
    : '<p class="muted">✅ ไม่มีอะไรผิดปกติเมื่อเทียบกับค่าเฉลี่ย</p>';
  const s = c.settings;
  const alertFoot = `<p class="small muted foot">ตัดสินจากค่าเฉลี่ย ${esc(c.alert_window)} วันที่เลือก · ยอดขั้นต่ำ ${baht(s.min_cost)} · ใช้เงินเพิ่ม ≥ ${s.cost_up_pct}% · conversion ลด ≥ ${s.conv_drop_pct}% · CPA เพิ่ม ≥ ${s.cpa_up_pct}% · CTR ลด ≥ ${s.ctr_down_pct}% · แจ้งเข้าแชท: ${s.notify === 'every' ? 'ทุกครั้งที่มีข้อมูลใหม่' : s.notify === 'important' ? 'เฉพาะเมื่อมีเรื่องสำคัญ' : 'ปิด'} · แชทใช้ค่าเฉลี่ย ${esc(s.alert_window)} วัน (แก้ได้ที่หน้าตั้งค่า → compare)</p>`;

  const head = ['ตัวชี้วัด', { t: thDate(c.date), n: 1 }, ...W.flatMap(w => [{ t: wLabel(w), n: 1 }, { t: 'เปลี่ยน', n: 1 }])];
  const metricTable = table('เทียบตัวชี้วัด', head, CMP_ROWS.map(([k, label, f, inv]) => [esc(label), cmpFmt(f, t[k]), ...W.flatMap(w => [cmpFmt(f, w.avg[k]), chg(w.change_pct[k], inv)])]))
    + `<p class="small muted foot">${W.map(w => `${wLabel(w)}: ${esc(wNote(w))}`).join(' · ')} · ค่าเฉลี่ย = ผลรวม ÷ วันที่มีข้อมูล · CTR / CPC / CPA / ROAS คิดจากผลรวมของช่วง</p>`;

  const money = v => C(baht(v), v), num = (v, d = 0) => C(fmt(v, d), v), dc = (v, inv) => C(chg(v, inv), v);
  const camps = c.campaigns;
  const N = W[0].days;
  const campTable = camps.length ? dataTable('t-cmp-camp', 'แคมเปญเทียบค่าเฉลี่ย', [{ t: 'แคมเปญ' }, { t: 'ค่าใช้จ่าย', type: 'number', sorted: 'descending' }, { t: `เฉลี่ย ${N}ว`, type: 'number' }, { t: 'เปลี่ยน', type: 'number' }, { t: 'Conv.', type: 'number' }, { t: `เฉลี่ย ${N}ว`, type: 'number' }, { t: 'เปลี่ยน', type: 'number' }, { t: 'CPA', type: 'number' }, { t: `เฉลี่ย ${N}ว`, type: 'number' }, { t: 'เปลี่ยน', type: 'number' }],
    camps.map(x => {
      const aw = x.windows.find(w => w.days === N) || x.windows[0];
      return [C(esc(x.name) + (x.alert_level ? ' ' + pill(x.alert_level, ALERT_TH[x.alert_level]) : '') + sub(`${x.campaign_id}${x.status ? ' · ' + (STATUS_EN[x.status] || x.status) : ''}`), x.name),
        money(x.today.cost), money(aw.avg.cost), dc(aw.change_pct.cost, null),
        num(x.today.conversions, 1), num(aw.avg.conversions, 1), dc(aw.change_pct.conversions),
        money(x.today.cpa), money(aw.avg.cpa), dc(aw.change_pct.cpa, true)];
    })) : empty('ไม่มีแคมเปญ');

  body.innerHTML = `
    ${kpis(CMP_ROWS.slice(0, 4).map(tile))}
    <div class="split">${panel(`ค่าใช้จ่ายรายวัน ${N + 1} วัน เทียบเส้นค่าเฉลี่ย`, cmpChart({ ...c, windows: W }))}${panel(`เรื่องที่ควรดู <span class="count">${fmt(c.alerts.length)}</span>`, alerts + alertFoot)}</div>
    ${panel('ตัวชี้วัดทั้งหมด', metricTable)}
    ${panel(`รายแคมเปญ <span class="count">${fmt(camps.length)}</span>`, campTable, ' <span class="small muted">% = เปลี่ยนจากค่าเฉลี่ยต่อวันของช่วงนั้น</span>')}`;
}

// แท่ง = ค่าใช้จ่ายรายวัน (วันที่เลือกสีเข้ม) · เส้นประ = ค่าเฉลี่ยต่อวันของแต่ละช่วง
function cmpChart(c) {
  const maxW = Math.max(...c.windows.map(w => w.days));
  const n = maxW + 1, start = Date.parse(c.date) - maxW * 864e5;
  const dateAt = i => new Date(start + i * 864e5).toISOString().slice(0, 10);
  const byDate = new Map(c.daily.map(d => [d.date, d]));
  const Wd = 1000, H = 220, L = 8, B = 22, T = 8, bw = (Wd - L * 2) / n;
  const max = Math.max(...c.daily.map(d => d.cost), ...c.windows.map(w => w.avg.cost || 0), 1);
  const y = v => H - B - (v / max) * (H - B - T);
  let bars = '';
  for (let i = 0; i < n; i++) {
    const d = byDate.get(dateAt(i)); if (!d) continue;
    const x = L + i * bw, sel = d.date === c.date;
    bars += `<rect class="bar${sel ? ' sel' : ''}" rx="2" x="${x + bw * 0.15}" y="${y(d.cost)}" width="${bw * 0.7}" height="${H - B - y(d.cost)}"><title>${d.date}\nค่าใช้จ่าย ${baht(d.cost)}\nconversion ${fmt(d.conversions, 1)}</title></rect>`;
  }
  const lines = c.windows.filter(w => w.days_with_data).map((w, i) => {
    const x1 = L + (n - 1 - w.days) * bw;
    return `<line class="avg avg${i}" x1="${x1}" x2="${L + (n - 1) * bw}" y1="${y(w.avg.cost)}" y2="${y(w.avg.cost)}"><title>เฉลี่ย ${w.days} วัน ${baht(w.avg.cost)}/วัน</title></line>`;
  }).join('');
  const step = Math.ceil(n / 10);
  const labels = Array.from({ length: n }, (_, i) => i % step === 0 || i === n - 1 ? `<text class="axis" x="${L + i * bw + bw / 2}" y="${H - 6}" text-anchor="middle">${dateAt(i).slice(5)}</text>` : '').join('');
  const legend = c.windows.map((w, i) => `<span><i class="avg-swatch avg${i}"></i>เฉลี่ย ${w.days} วัน ${baht(w.avg.cost)}</span>`).join('');
  return `<figure class="chart-fig">
    <div class="legend"><span><i style="background:var(--brand)"></i>${esc(thDate(c.date))} ${baht(c.totals.cost)}</span>${legend}</div>
    <div class="chart-box"><svg class="chart" viewBox="0 0 ${Wd} ${H}" preserveAspectRatio="none" role="img" aria-label="ค่าใช้จ่ายรายวัน ${n} วัน เทียบค่าเฉลี่ย">${bars}${lines}${labels}</svg></div>
    <figcaption class="small muted">${n} วันล่าสุด (แท่งเข้ม = วันล่าสุด) · ช่องว่าง = วันที่ไม่มีข้อมูล</figcaption></figure>`;
}

// ---------- proposals ----------
const TYPE_TH = { add_negative_keywords: 'เพิ่ม negative keyword', pause_keyword: 'หยุดคีย์เวิร์ด', enable_keyword: 'เปิดคีย์เวิร์ด', pause_ad_group: 'หยุดกลุ่มโฆษณา', enable_ad_group: 'เปิดกลุ่มโฆษณา', set_campaign_budget: 'ปรับงบแคมเปญ', set_keyword_bid: 'ปรับ bid คีย์เวิร์ด' };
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
function cardHtml(p, compact) {
  const ev = (p.evidence || []).map(e => `<span>${esc(e.label)}: <b>${esc(e.value)}</b></span>`).join('');
  const kws = p.type === 'add_negative_keywords' ? `<div class="kw">${((p.approved || p.proposed)?.keywords || []).map(k => `<span>${esc(typeof k === 'string' ? k : `${k.text} [${k.match_type || ''}]`)}</span>`).join('')}</div>` : '';
  const done = [
    p.decided_by_name ? `ตัดสินโดย ${esc(p.decided_by_name)} · ${esc(when(p.decided_at))}${p.edited_by_approver ? ' (แก้ค่า)' : ''}${p.decision_note ? ' · ' + esc(p.decision_note) : ''}` : '',
    p.error ? `<span class="down">⚠️ ${esc(p.error)}</span>` : '',
    p.status === 'applied' ? `<span class="up">✅ ยิงสำเร็จ ${esc(when(p.executed_at))}</span>` : '',
    ...(p.measurement || []).map(m => `📏 ${esc(m.days)} วัน: ${esc(m.summary)}`),
    p.status === 'pending' ? `<span class="muted">หมดอายุ ${esc(when(p.expires_at))}</span>` : ''
  ].filter(Boolean).map(x => `<div class="done">${x}</div>`).join('');
  const acts = p.status === 'pending' ? `<footer><button type="button" class="btn ok" data-act="approve" data-id="${esc(p.id)}">✅ อนุมัติ</button><button type="button" class="btn" data-act="edit" data-id="${esc(p.id)}">✏️ แก้ไขแล้วอนุมัติ</button><button type="button" class="btn no" data-act="reject" data-id="${esc(p.id)}">❌ ปฏิเสธ</button></footer>` : '';
  return `<article class="card" data-status="${esc(p.status)}">
    <header><span class="code">${esc(p.code)}</span>${pill(p.status)}</header>
    <h3>${esc(what(p))}</h3>
    <div>
      <div class="meta">${esc(p.platform)} · ${esc(TYPE_TH[p.type] || p.type)} · ${p.source === 'command' ? '💬 คนสั่ง' : '🤖 AI'} · ความเสี่ยง ${esc(p.risk || '-')}</div>
      ${kws}
      <p style="margin:6px 0">${esc(p.reason || '')}</p>
      ${ev ? `<div class="ev">${ev}</div>` : ''}
      ${p.expected_impact ? `<div class="meta" style="margin-top:6px">คาดว่า: ${esc(p.expected_impact)}</div>` : ''}
      ${done}
      ${compact ? '' : `<details><summary>ข้อมูลเต็ม / ประวัติ</summary><pre>${esc(JSON.stringify(p, null, 2))}</pre></details>`}
    </div>
    ${acts}
  </article>`;
}
function renderProposals() {
  const fs = propFilter ? propFilter.split(',') : null;
  const list = S.proposals.filter(p => !fs || fs.includes(p.status));
  const open = new Set([...document.querySelectorAll('#propList details[open]')].map(d => d.closest('.card')?.querySelector('.code')?.textContent));
  $('#propList').innerHTML = list.length ? list.map(p => cardHtml(p)).join('') : empty(S.proposals.length ? 'ไม่มีคำขอในสถานะนี้' : 'ยังไม่มีคำขอปรับ<br>รอ n8n เรียก <code>POST /proposals</code>');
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
      if (p.type === 'add_negative_keywords') fields = `<div class="muted">ติ๊กออกคำที่ไม่ต้องการ</div>` + (v.keywords || []).map((k, i) => `<label class="check"><input type="checkbox" name="kw" value="${i}" checked> ${esc(typeof k === 'string' ? k : k.text)}</label>`).join('');
      else if ('amount' in v) fields = `<label>งบใหม่ (บาท/วัน) · เดิม ${baht(p.before?.amount)}<input name="num" type="number" step="0.01" value="${esc(v.amount)}"></label>`;
      else if ('cpc_bid' in v) fields = `<label>bid ใหม่ (บาท) · เดิม ${baht(p.before?.cpc_bid)}<input name="num" type="number" step="0.01" value="${esc(v.cpc_bid)}"></label>`;
      else fields = `<label>proposed (JSON)<textarea name="json" rows="6" class="mono">${esc(JSON.stringify(v, null, 2))}</textarea></label>`;
      dialog(`แก้ไขแล้วอนุมัติ ${p.code}`, memberSelect() + fields, f => {
        let approved = JSON.parse(JSON.stringify(v));
        if (p.type === 'add_negative_keywords') { const keep = [...f.querySelectorAll('input[name=kw]:checked')].map(x => Number(x.value)); approved.keywords = (v.keywords || []).filter((_, i) => keep.includes(i)); if (!approved.keywords.length) throw new Error('ต้องเหลืออย่างน้อย 1 คำ'); }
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
    ${panel('สมาชิกกลุ่ม 🤖 Ads Agent', `<label class="sr" for="members">สมาชิก</label><textarea id="members" rows="5" class="mono">${esc(S.group.members.map(m => m.user_id + ', ' + m.name).join('\n'))}</textarea>
      <div class="row" style="margin-top:8px"><button type="button" class="btn primary" id="saveMembers">บันทึกสมาชิก</button><span class="muted small">บรรทัดละคน: user_id, ชื่อ · คนในกลุ่มคือคนที่กดอนุมัติได้</span></div>`)}
    ${panel('เกณฑ์ KPI · เป้าหมาย · นโยบายคำขอปรับ', `<label class="sr" for="settingsJson">settings JSON</label><textarea id="settingsJson" rows="22" class="mono">${esc(JSON.stringify(S.settings, null, 2))}</textarea>
      <div class="row" style="margin-top:8px"><button type="button" class="btn primary" id="saveSettings">บันทึก settings</button><span class="muted small">ค่าที่ GET /settings คืนให้ AI</span></div>`)}
    ${panel('ฐานข้อมูล', `<p class="muted small" style="margin:0 0 10px">ไฟล์ <code>${esc(c.db_file)}</code> (SQLite) ใน Docker volume <code>smartboss-mock-data</code> · ลบแล้วกู้คืนไม่ได้</p>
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
