// Build a Swagger-style HTML report from docs/google-ads-read-data.openapi.json
// then print it to PDF with headless Edge/Chrome.
// usage: node docs/build_read_report.js            (writes docs/google-ads-data-report.html + .pdf)
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const DOCS = __dirname;
const spec = JSON.parse(fs.readFileSync(path.join(DOCS, 'google-ads-read-data.openapi.json'), 'utf8'));
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// --- tiny markdown → HTML (paragraphs, tables, **bold**, `code`, > quote, - list)
function inline(s) {
  return esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');
}
function md(text) {
  const out = [];
  const blocks = String(text).split(/\n\s*\n/);
  for (const b of blocks) {
    const lines = b.split('\n').filter((l) => l.trim() !== '');
    if (!lines.length) continue;
    if (lines[0].startsWith('|')) {
      const rows = lines.filter((l) => !/^\|\s*-/.test(l)).map((l) => l.replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
      const [head, ...body] = rows;
      const num = (c) => /^[-฿]?[\d,]+(\.\d+)?%?$/.test(c);
      out.push('<table class="data"><thead><tr>' + head.map((h) => `<th>${inline(h)}</th>`).join('') + '</tr></thead><tbody>' +
        body.map((r) => '<tr>' + r.map((c) => `<td${num(c) ? ' class="num"' : ''}>${inline(c)}</td>`).join('') + '</tr>').join('') + '</tbody></table>');
    } else if (lines[0].startsWith('>')) {
      out.push('<div class="warn">' + inline(lines.map((l) => l.replace(/^>\s?/, '')).join(' ')) + '</div>');
    } else if (lines[0].startsWith('- ')) {
      out.push('<ul>' + lines.map((l) => `<li>${inline(l.slice(2))}</li>`).join('') + '</ul>');
    } else {
      out.push('<p>' + lines.map(inline).join('<br>') + '</p>');
    }
  }
  return out.join('\n');
}

// --- GAQL pretty print: one clause per line
const gaqlFmt = (q) => q.replace(/\s+(FROM|WHERE|ORDER BY|LIMIT)\s+/g, '\n$1 ').replace(/\s+AND\s+/g, '\n  AND ')
  .replace(/^SELECT\s+/, 'SELECT\n  ').replace(/,\s*(?=[a-z_]+\.)/g, ',\n  ');

// --- flatten response schema → field rows
function flatten(schema, prefix = '', rows = []) {
  for (const [k, v] of Object.entries(schema?.properties ?? {})) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (v.properties) flatten(v, p, rows);
    else if (k !== 'resourceName') rows.push([p, v.type + (v.type === 'array' ? '[]' : ''), v.description ?? '']);
  }
  return rows;
}

const tagOrder = spec.tags.map((t) => t.name);
const ops = Object.entries(spec.paths).map(([p, v]) => ({ path: p, ...v.post }));
ops.sort((a, b) => tagOrder.indexOf(a.tags[0]) - tagOrder.indexOf(b.tags[0]));

const realPath = '/customers/{customerId}/googleAds:search';
const server = spec.servers[0].url;
const params = spec.components.parameters;

function opHtml(op, i) {
  const [node, what] = op.summary.split(' — ');
  const desc = op.description.split('\n\n');
  const fileLine = desc.find((d) => d.startsWith('ไฟล์ผลลัพธ์') || d.startsWith('ไม่มีไฟล์'));
  const summaryMd = desc.filter((d) => !d.startsWith('**เรียกจริง') && d !== fileLine).join('\n\n');
  const body = op.requestBody.content['application/json'].example.query;
  const ok = op.responses['200'];
  const okContent = ok.content?.['application/json'];
  const fields = flatten(okContent?.schema?.properties?.results?.items);
  const example = okContent?.example?.results?.[0];
  return `
<section class="op" id="op-${op.operationId}">
  <div class="op-head">
    <span class="method">POST</span>
    <span class="path">${esc(realPath)}</span>
    <span class="node">${esc(node)}</span>
  </div>
  <div class="op-body">
    <h3>${i + 1}. ${esc(what)}</h3>
    <p class="muted">n8n node <code>${esc(node)}</code> · ${inline(fileLine ?? '')} · ${esc(ok.description)}</p>

    <h4>Parameters</h4>
    <table class="params"><thead><tr><th>ชื่อ</th><th>อยู่ใน</th><th>จำเป็น</th><th>คำอธิบาย</th></tr></thead><tbody>
      <tr><td><code>customerId</code></td><td>path</td><td>ใช่</td><td>${esc(params.CustomerId.description)} · ค่าที่ใช้: <code>${esc(params.CustomerId.schema.example)}</code></td></tr>
      <tr><td><code>login-customer-id</code></td><td>header</td><td>ไม่</td><td>${esc(params.LoginCustomerId.description)}</td></tr>
      <tr><td><code>Authorization</code></td><td>header</td><td>ใช่</td><td>Bearer token จาก credential Google Service Account (n8n ใส่ให้)</td></tr>
    </tbody></table>

    <h4>Request body <span class="ct">application/json</span></h4>
    <pre class="code">{
  "query": <span class="str">"""</span>
${esc(gaqlFmt(body)).split('\n').map((l) => '    ' + l).join('\n')}
  <span class="str">"""</span>
}</pre>

    <h4>Response 200 · ฟิลด์ใน <code>results[]</code></h4>
    ${fields.length ? `<table class="params fields"><thead><tr><th>ฟิลด์ (JSON)</th><th>ชนิด</th><th>คำอธิบาย</th></tr></thead><tbody>
      ${fields.map(([f, t, d]) => `<tr><td><code>${esc(f)}</code></td><td>${esc(t)}</td><td>${esc(d)}</td></tr>`).join('')}
    </tbody></table>` : '<p class="muted">ยังไม่มีผลจริง</p>'}

    ${example ? `<h4>ตัวอย่าง response (แถวแรกจากผลจริง)</h4><pre class="code json">${esc(JSON.stringify(example, null, 2))}</pre>` : ''}

    <h4>สรุปผลที่ได้</h4>
    <div class="summary">${md(summaryMd)}</div>
  </div>
</section>`;
}

const info = spec.info;
const html = `<!doctype html>
<html lang="th"><head><meta charset="utf-8">
<title>${esc(info.title)}</title>
<style>
  @page { size: A4; margin: 14mm 12mm 16mm; }
  * { box-sizing: border-box; }
  body { font-family: "Leelawadee UI", Tahoma, sans-serif; font-size: 10pt; color: #3b4151; margin: 0; }
  code, pre { font-family: Consolas, "Leelawadee UI", monospace; }
  code { background: #f3f4f6; padding: 0 3px; border-radius: 3px; font-size: 9pt; }
  h1 { font-size: 22pt; margin: 0 0 4px; color: #3b4151; }
  h2 { font-size: 14pt; border-bottom: 1px solid #d0d7de; padding-bottom: 4px; margin: 18px 0 8px; }
  h3 { font-size: 12pt; margin: 0 0 4px; }
  h4 { font-size: 10pt; margin: 14px 0 6px; padding: 4px 8px; background: #fafafa; border-left: 3px solid #49cc90; }
  .muted { color: #6b7280; font-size: 9pt; margin: 0 0 6px; }
  .cover { border: 1px solid #d0d7de; border-radius: 6px; padding: 16px 18px; margin-bottom: 12px; }
  .version { display: inline-block; background: #7d8492; color: #fff; border-radius: 10px; padding: 1px 8px; font-size: 8pt; vertical-align: middle; margin-left: 6px; }
  .oas { background: #89bf04; }
  .server { margin-top: 10px; font-size: 9pt; }
  .server code { font-size: 10pt; }
  .warn { background: #fff8e1; border: 1px solid #f0d98a; color: #5c4a00; padding: 6px 10px; border-radius: 4px; margin: 8px 0; }
  .toc .row { display: flex; align-items: center; gap: 8px; border: 1px solid #49cc90; background: rgba(73,204,144,.08); border-radius: 4px; padding: 4px 8px; margin: 4px 0; }
  .toc .tag { font-weight: bold; margin: 10px 0 2px; font-size: 10.5pt; }
  .method { background: #49cc90; color: #fff; font-weight: bold; font-size: 9pt; padding: 3px 0; width: 56px; text-align: center; border-radius: 3px; flex: none; display: inline-block; }
  .path { font-family: Consolas, monospace; font-weight: bold; font-size: 9.5pt; }
  .node { margin-left: auto; color: #3b4151; font-size: 9pt; }
  .toc .row .what { color: #6b7280; font-size: 9pt; }
  .op { border: 1px solid #49cc90; border-radius: 4px; margin: 0 0 14px; break-before: page; }
  .op-head { display: flex; align-items: center; gap: 10px; background: rgba(73,204,144,.12); border-bottom: 1px solid #49cc90; padding: 6px 10px; }
  .op-body { padding: 10px 12px; }
  table { border-collapse: collapse; width: 100%; margin: 4px 0 8px; font-size: 8.5pt; }
  th, td { border-bottom: 1px solid #e5e7eb; padding: 3px 6px; text-align: left; vertical-align: top; }
  th { background: #f6f8fa; font-weight: bold; border-bottom: 1px solid #d0d7de; }
  tr { break-inside: avoid; }
  td.num { text-align: right; white-space: nowrap; }
  .fields td:first-child { white-space: nowrap; }
  pre.code { background: #333; color: #fff; padding: 8px 10px; border-radius: 4px; font-size: 8pt; white-space: pre-wrap; word-break: break-word; margin: 4px 0 8px; }
  pre.json { max-height: none; }
  .str { color: #a5d6a7; }
  .ct { font-weight: normal; color: #6b7280; font-size: 8.5pt; margin-left: 6px; }
  .summary p { margin: 4px 0; }
  ul { margin: 4px 0 4px 18px; padding: 0; }
  .foot { color: #9ca3af; font-size: 8pt; margin-top: 10px; }
</style></head>
<body>
  <div class="cover">
    <h1>${esc(info.title)} <span class="version">${esc(info.version)}</span> <span class="version oas">OAS 3.1</span></h1>
    ${md(info.description)}
    <div class="server">Server: <code>${esc(server)}</code> · Endpoint ที่ใช้ทุกหัวข้อ: <span class="method">POST</span> <code>${esc(realPath)}</code></div>
  </div>

  <h2>สารบัญ endpoint</h2>
  <div class="toc">
    ${tagOrder.map((t) => `<div class="tag">${esc(t)}</div>` + ops.filter((o) => o.tags[0] === t).map((o) => {
      const [node, what] = o.summary.split(' — ');
      const n = (o.responses['200'].description.match(/([\d,]+) แถว/) ?? [])[1];
      return `<div class="row"><span class="method">POST</span><span class="path">googleAds:search</span><span class="what">${esc(what)}</span><span class="node"><code>${esc(node)}</code>${n ? ` · ${n} แถว` : ''}</span></div>`;
    }).join('')).join('')}
  </div>
  <p class="foot">สร้างจาก docs/google-ads-read-data.openapi.json ด้วย docs/build_read_report.js · ตัวเลขทุกตัวมาจากผลที่ดึงจริง</p>

  ${ops.map(opHtml).join('\n')}
</body></html>`;

// อัปเดต spec ที่ฝังอยู่ใน swagger-ui.html (ตัวเลือก gads_data) ให้ตรงกับไฟล์ JSON
{
  const ui = path.join(DOCS, 'swagger-ui.html');
  const h = fs.readFileSync(ui, 'utf8');
  const re = /(\n    gads_data: )".*"(\r?\n    };)/;
  if (re.test(h)) {
    const specText = fs.readFileSync(path.join(DOCS, 'google-ads-read-data.openapi.json'), 'utf8');
    fs.writeFileSync(ui, h.replace(re, (m, a, b) => a + JSON.stringify(specText).replace(/<\//g, '<\\/') + b));
    console.log('updated', ui);
  } else console.log('skip swagger-ui.html: gads_data not found');
}

const htmlOut = path.join(DOCS, 'google-ads-data-report.html');
const pdfOut = path.join(DOCS, 'google-ads-data-report.pdf');
fs.writeFileSync(htmlOut, html);

const browsers = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'];
const exe = browsers.find((b) => fs.existsSync(b));
if (!exe) { console.log('wrote', htmlOut, '(no Edge/Chrome found for PDF)'); process.exit(0); }
// พาธโปรเจคมีอักขระนอก ASCII: ให้เบราว์เซอร์เขียนลงโฟลเดอร์ temp ก่อน แล้วค่อยคัดลอก
const os = require('os');
const { pathToFileURL } = require('url');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gads-report-'));
const tmpPdf = path.join(tmpDir, 'report.pdf');
const tmpHtml = path.join(tmpDir, 'report.html');
fs.copyFileSync(htmlOut, tmpHtml);
execFileSync(exe, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(tmpDir, 'profile')}`,
  '--no-pdf-header-footer', `--print-to-pdf=${tmpPdf}`, pathToFileURL(tmpHtml).href], { stdio: 'ignore', timeout: 90000 });
fs.copyFileSync(tmpPdf, pdfOut);
fs.rmSync(tmpDir, { recursive: true, force: true });
console.log('wrote', htmlOut, '\nwrote', pdfOut, fs.statSync(pdfOut).size, 'bytes');
