// สร้าง workflows/smartboss-ads-agent-v7.json = v6 เฉพาะ Google Ads + แถว Sync/วิเคราะห์/AI Recommend ที่ใช้งานได้จริงจากไฟล์ 2platform
// ต่อกับ smartboss-mock (http://smartboss-mock:8080) แทน Smartboss จริง · ไม่แก้ v6 และไฟล์ 2platform
// ใช้: node scripts/build_v7.js [v6.json] [2platform.json]
//
// สิ่งที่เปลี่ยนจาก v6 (รายละเอียดใน docs/v7-google-mock.md):
//  1. ตัด Meta / TikTok ทั้งหมด (node, sticky, config) และตัวแยกแพลตฟอร์ม 2 ตัว
//  2. ใส่แถว Step 1 (sync ครบ 4 ระดับ → /report → วิเคราะห์ด้วยกฎ → AI Recommend → /analyses) แทน Send Rows / Mark Sync ของ v6
//  3. credential Google Ads ใช้ Service Account (googleApi) แบบเดียวกับ 2platform ที่ใช้ได้จริง และผูก credential Smartboss เดิม
//  4. ค่าเริ่มต้นชี้ mock · webhook path ใหม่ · ปิด GA4 / Search Console / GTM ไว้ก่อน
//  5. เอา temperature ออกจากโมเดล OpenAI ทุกตัว (gpt-6.1-sol รับแค่ค่าเริ่มต้น)
//  6. execute_mode = validate_only เป็นค่าเริ่มต้น: กดอนุมัติแล้ว Google แค่ตรวจคำสั่ง ไม่แก้จริง จนกว่าจะตั้ง live + allowed_customer_ids (กฎเหล็กข้อ 9)
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const ROOT = path.join(__dirname, '..');
const w = JSON.parse(fs.readFileSync(process.argv[2] || path.join(ROOT, 'workflows/smartboss-ads-agent-v6.json'), 'utf8'));
const p2 = JSON.parse(fs.readFileSync(process.argv[3] || path.join(ROOT, 'workflows/Smartboss-Ads-Step1-Sync + Analyze-2platform.json'), 'utf8'));
const OUT = path.join(ROOT, 'workflows/smartboss-ads-agent-v7.json');

const N = (n, wf = w) => { const x = wf.nodes.find((y) => y.name === n); if (!x) throw Error('no node ' + n); return x; };
const has = (n) => w.nodes.some((y) => y.name === n);
const isSticky = (n) => n.type === 'n8n-nodes-base.stickyNote';
const rep = (o, a, b) => {
  let hits = 0;
  const go = (v) => typeof v === 'string' ? (v.includes(a) ? (hits++, v.split(a).join(b)) : v)
    : Array.isArray(v) ? v.map(go) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, go(x)])) : v;
  o.parameters = go(o.parameters); if (!hits) throw Error('no match in ' + o.name + ': ' + a);
};
const link = (a, b, out = 0, type = 'main') => { const m = ((w.connections[a] ??= {})[type] ??= []); while (m.length <= out) m.push([]); m[out] ??= []; m[out].push({ node: b, type, index: 0 }); };
const removeNodes = (pred) => {
  const gone = new Set(w.nodes.filter(pred).map((n) => n.name));
  w.nodes = w.nodes.filter((n) => !gone.has(n.name));
  for (const k of Object.keys(w.connections)) {
    if (gone.has(k)) { delete w.connections[k]; continue; }
    for (const t of Object.keys(w.connections[k])) w.connections[k][t] = w.connections[k][t].map((o) => (o || []).filter((x) => !gone.has(x.node)));
  }
  return gone;
};
const cfgList = () => N('Workflow Config').parameters.assignments.assignments;
const setCfg = (name, value) => { const a = cfgList().find((x) => x.name === name); if (a) a.value = value; else cfgList().push({ id: 'v7_' + name, name, value, type: typeof value }); };

Object.assign(w, { name: 'Smartboss Ads Agent v7 - Google (mock)', active: false, pinData: {} });
for (const k of ['id', 'versionId']) delete w[k];

// ---------- 1. ตัด Meta / TikTok ----------
const PLATFORM = /\bMeta\b|TikTok/;
removeNodes((n) => PLATFORM.test(n.name));
for (const a of [...cfgList()]) if (/^(meta_|tiktok_|enable_meta|enable_tiktok|enable_google_ads)/.test(a.name)) cfgList().splice(cfgList().indexOf(a), 1);
// ตัวแยกแพลตฟอร์ม: เหลือ Google ทางเดียว จึงต่อตรง
removeNodes((n) => n.name === 'Route Daily By Platform' || n.name === 'Route Execute By Platform');
link('Route Trigger', 'Cycle Due?', 0); link('Route Trigger', 'Cycle Due?', 1);
link('Kill Switch Off?', 'Build Read Request', 0);
// Step 1 ส่งข้อมูลครบทุกระดับเข้า Smartboss แล้ว จึงเอาตัวส่งเฉพาะแคมเปญของ v6 ออก (ไม่ส่งซ้ำ)
removeNodes((n) => n.name === 'Send Rows To Smartboss' || n.name === 'Mark Sync Complete');

// ---------- 2. ชื่อ / webhook / heartbeat ----------
N('Smartboss Webhook').webhookId = crypto.randomUUID();
N('Smartboss Webhook').parameters.path = 'smartboss-ads-agent-v7';
rep(N('Send Heartbeat'), '"version": "6.0", "workflow": "ads-agent-manager-v6"', '"version": "7.0", "workflow": "ads-agent-v7-google"');

// ---------- 3. credential: ใช้ตัวเดียวกับไฟล์ 2platform ที่ใช้ได้จริง ----------
const GOOGLE_CRED = N('Fetch Account', p2).credentials.googleApi;
const SB_CRED = N('Send Account', p2).credentials.httpHeaderAuth;
for (const n of w.nodes) {
  const p = n.parameters;
  if (p.nodeCredentialType === 'googleAdsOAuth2Api') { p.nodeCredentialType = 'googleApi'; n.credentials = { googleApi: { ...GOOGLE_CRED } }; }
  else if (p.nodeCredentialType === 'googleApi') n.credentials = { googleApi: { ...GOOGLE_CRED } };
  if (p.genericAuthType === 'httpHeaderAuth') n.credentials = { httpHeaderAuth: { ...SB_CRED } };
}

// ---------- 4. ค่าเริ่มต้นสำหรับ mock ----------
setCfg('smartboss_base_url', 'http://smartboss-mock:8080');
for (const k of ['enable_ga4', 'enable_search_console', 'enable_gtm']) setCfg(k, false); // ยังไม่มี credential / property · เปิดเมื่อพร้อม
setCfg('execute_mode', 'validate_only'); // validate_only | live
setCfg('allowed_customer_ids', ''); // เลขบัญชีทดสอบที่ยอมให้แก้จริงเมื่อ execute_mode = live คั่นด้วย ,

// ---------- 5. OpenAI: ห้ามตั้ง temperature ----------
for (const n of w.nodes) if (n.type.includes('lmChatOpenAi') && n.parameters.options) delete n.parameters.options.temperature;

// ---------- 6. execute_mode: ยิงจริงได้เฉพาะ live + บัญชีในรายการ ----------
{
  const c = N('Check Current Value');
  const code = c.parameters.jsCode;
  const n = (code.match(/validateOnly: false/g) || []).length;
  if (!n) throw Error('Check Current Value: ไม่พบ validateOnly: false');
  c.parameters.jsCode = `// v7: ยิงจริงได้เฉพาะ execute_mode = live และบัญชีอยู่ใน allowed_customer_ids · ไม่งั้นส่ง validateOnly ให้ Google แค่ตรวจ (กฎเหล็กข้อ 9)
const __cfg7 = $('Workflow Config').first().json;
const __allowed7 = String(__cfg7.allowed_customer_ids ?? '').split(',').map((s) => s.replace(/[^0-9]/g, '')).filter(Boolean);
const LIVE = __cfg7.execute_mode === 'live' && __allowed7.includes(String($('Build Read Request').item.json.customer_id ?? '').replace(/-/g, ''));
` + code.split('validateOnly: false').join('validateOnly: !LIVE');
  rep(c, 'return {', 'out.dry_run = !LIVE;\nreturn {');
  const r = N('Result: Applied');
  rep(r, 'const resource_names =', "if (c.dry_run) { ok = false; error = 'ทดสอบเท่านั้น (execute_mode = validate_only หรือบัญชีไม่อยู่ใน allowed_customer_ids): Google ตรวจคำสั่งผ่าน แต่ไม่ได้แก้จริง'; }\nconst resource_names =");
}

// ---------- 6b. ตัดทางปรับเองของ AI (กฎเหล็กข้อ 1–2) ----------
// v6: Manager มั่นใจ ≥ 80% + ชนิดอยู่ใน auto_apply_types → Prepare Auto Change → Apply Change โดยไม่มีคนอนุมัติ (ปิดอยู่เพราะ auto_apply_types ว่าง แต่เส้นยังอยู่)
// v7: ทุกข้อเสนอจาก AI ต้องเป็นการ์ดให้คนอนุมัติ · เก็บ node Confidence ≥ 80%? ไว้เพราะ Chat Summary อ่านค่าจากมัน
removeNodes((n) => n.name === 'Once Per Change Per Day' || n.name === 'Prepare Auto Change');
link('Confidence ≥ 80%?', 'Build Validate Request', 0);
for (const a of [...cfgList()]) if (a.name === 'auto_apply_types') cfgList().splice(cfgList().indexOf(a), 1);
rep(N('Confidence ≥ 80%?'), "$('Workflow Config').first().json.auto_apply_types.split(',').map(s => s.trim()).includes($json.change_type)", 'false');
N('Confidence ≥ 80%?').notes = 'v7: ไม่มีทางปรับเองแล้ว ทั้งสองทางไปส่งการ์ด · เก็บไว้เพราะ Chat Summary อ่านค่าจาก node นี้';

// ---------- 7. แถว Step 1 จากไฟล์ 2platform (Google เท่านั้น) ----------
const SKIP = new Set(['Manual Run', 'Daily 06:00', 'Daily 15:00 Bangkok', 'Note Future Platforms']);
const fromP2 = (n) => !SKIP.has(n.name) && !SKIP.has(n.name.replace(/^Label: /, '')) && !/TikTok|Pipeline Config1|Run Context1/.test(n.name)
  && !(isSticky(n) && /TikTok/.test(n.parameters.content || ''));
const lane = JSON.parse(JSON.stringify(p2.nodes.filter(fromP2)));
const laneNames = new Set(lane.map((n) => n.name));
const clash = lane.filter((n) => has(n.name === 'Pipeline Config' ? 'Sync Settings' : n.name)).map((n) => n.name);
if (clash.length) throw Error('ชื่อซ้ำกับ v6: ' + clash.join(', '));
// Pipeline Config → Sync Settings (ค่าเฉพาะงานนี้) · ค่าที่ใช้ร่วมอ่านจาก Workflow Config
for (const n of lane) {
  if (n.name === 'Pipeline Config') n.name = 'Sync Settings';
  if (n.name === 'Label: Pipeline Config') n.name = 'Label: Sync Settings';
  n.id = crypto.createHash('md5').update('v7:' + n.name).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*/, '$1-$2-$3-$4-$5');
  const s = JSON.stringify(n.parameters).split("$('Pipeline Config')").join("$('Sync Settings')");
  n.parameters = JSON.parse(s);
}
// comment ใน analyzer ที่ชวนเพิ่ม Meta ไม่ใช้แล้วใน v7 (Google เท่านั้น)
{ const a = lane.find((n) => n.name === 'Analyze Ad Performance'); a.parameters.jsCode = a.parameters.jsCode.replace(/^\/\/ เพิ่ม platform ในอนาคต:[^\n]*\n/m, ''); }
const settings = lane.find((n) => n.name === 'Sync Settings');
for (const a of settings.parameters.assignments.assignments) {
  if (['smartboss_base_url', 'customer_id', 'login_customer_id', 'ads_api_version'].includes(a.name)) a.value = `={{ $('Workflow Config').first().json.${a.name} }}`;
}
const label = lane.find((n) => n.name === 'Label: Sync Settings');
if (label) label.parameters.content = 'ตั้งค่าเฉพาะงาน sync/วิเคราะห์: จำนวนวัน, KPI หลัก, เปิด/ปิด AI · customer_id และ URL อ่านจาก Workflow Config';
const noteCfg = lane.find((n) => n.name === 'Note Config');
if (noteCfg) noteCfg.parameters.content = '## 0️⃣ Sync + วิเคราะห์ทุกวัน (จาก Step 1 ที่ใช้งานได้จริง)\n- เริ่มจาก `Route Trigger` (daily) ทุกวัน · `customer_id`, URL Smartboss อ่านจาก **Workflow Config**\n- **Sync Settings**: `sync_days` (60) ≥ `analysis_days` (30) × 2 · `run_sync` = false วิเคราะห์จากข้อมูลเดิม · `primary_kpi` · `enable_ai_recommend`\n- ผลเก็บที่ `/analyses` ดูได้ที่แท็บผลวิเคราะห์ของ mock\n- แถวนี้อ่านอย่างเดียว ไม่มีการแก้ Ads';
// วางแถวนี้เหนือผัง v6 ชิดซ้ายเท่ากับแถว Google ของ v6
const box = (n) => ({ x: n.position[0], y: n.position[1], w: isSticky(n) ? n.parameters.width || 240 : 220, h: isSticky(n) ? n.parameters.height || 160 : 140 });
const laneMinX = Math.min(...lane.map((n) => box(n).x)), laneMaxY = Math.max(...lane.map((n) => box(n).y + box(n).h));
const v6MinY = Math.min(...w.nodes.map((n) => box(n).y));
const dx = 1100 - laneMinX, dy = v6MinY - 200 - laneMaxY;
for (const n of lane) n.position = [n.position[0] + dx, n.position[1] + dy];
w.nodes.push(...lane);
for (const [from, c] of Object.entries(p2.connections)) {
  if (!laneNames.has(from)) continue;
  const f = from === 'Pipeline Config' ? 'Sync Settings' : from;
  for (const [type, outs] of Object.entries(c)) outs.forEach((o, i) => (o || []).forEach((t) => { if (laneNames.has(t.node)) link(f, t.node === 'Pipeline Config' ? 'Sync Settings' : t.node, i, type); }));
}
link('Route Trigger', 'Sync Settings', 0); // daily เท่านั้น (analysis.force = รันรอบเสนอปรับอย่างเดียว)

// ---------- 8. trigger รันเองตอนทดสอบ ----------
const daily = N('Daily 06:00');
w.nodes.push({ parameters: {}, id: crypto.createHash('md5').update('v7:Manual Run').digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*/, '$1-$2-$3-$4-$5'), name: 'Manual Run', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [daily.position[0], daily.position[1] - 200] });
link('Manual Run', 'Workflow Config'); // trigger_source ไม่มี event → 'daily'

// ---------- 9. sticky ที่พูดถึง Meta / TikTok ----------
N('Note Setup').parameters.content = `## ⚙️ ตั้งค่าก่อนใช้ (v7: Google Ads + Smartboss mock)
1. **Workflow Config**: \`customer_id\` (บัญชีทดสอบก่อน), \`login_customer_id\` (ถ้าเข้าผ่าน MCC) · \`smartboss_base_url\` = \`http://smartboss-mock:8080\`
2. credential: **Google Service Account** (googleApi, scope adwords) ใช้กับ Google Ads ทุก node · **Header Auth** \`Authorization: Bearer <token จากหน้าตั้งค่า mock>\` · **OpenAI**
3. env \`SMARTBOSS_WEBHOOK_SECRET\` (ตัวเดียวกับ mock) และ \`NODE_FUNCTION_ALLOW_BUILTIN=crypto\`
4. mock → ตั้งค่า → Webhook URL = \`http://n8n:5678/webhook/smartboss-ads-agent-v7\` และเพิ่มสมาชิกกลุ่ม
5. **execute_mode** = \`validate_only\` (ค่าเริ่มต้น): กดอนุมัติแล้ว Google แค่ตรวจ ไม่แก้จริง · แก้จริงต้องตั้ง \`live\` + ใส่บัญชีทดสอบใน \`allowed_customer_ids\`
6. \`kill_switch = true\` หยุดการแก้ Ads ทันที
7. Google: \`kw_*\` / \`st_*\`, \`brand_terms\`, \`monthly_budget\` (ทุกข้อเสนอจาก AI ต้องให้คนอนุมัติ) · GA4 / Search Console / GTM ปิดไว้ (\`enable_*\`)
8. สร้าง Data Table \`ads_agent_audit_log\` ก่อนรัน · ห้ามเปิด v6 กับ v7 พร้อมกัน`;
N('Note 4 Execute').parameters.content = `## 4️⃣ อนุมัติ → ยิงจริง (โซนแดง ไม่มี AI)
Claim ต้องสำเร็จ → Kill Switch → อ่านค่าจริง → เทียบค่าเดิม → เขียนที่ \`Apply Change\` จุดเดียว → อ่านยืนยัน → Audit Log + ผลกลับ Smartboss
ค่าเปลี่ยนระหว่างทาง = stale ไม่ยิง · ทางอัตโนมัติมีการ์ดย้อนกลับ ยกเว้นคำเชิงลบ
**v7:** \`execute_mode = validate_only\` → ส่ง \`validateOnly: true\` แล้วรายงานผลเป็น failed พร้อมบอกว่าเป็นการทดสอบ`;

N('Note 3 Google').parameters.content = '## 3️⃣ ตรวจ + ส่งการ์ด · Google\nกฎธุรกิจต่อชนิด → validateOnly กับ Google → Luna สรุป → การ์ดให้คนอนุมัติ\n**v7:** ไม่มีทางปรับเองแล้ว คะแนน Manager ใช้แสดงในการ์ดเท่านั้น';
N('Note 1 Google').parameters.content = '## 1️⃣ ดึงข้อมูลรอบเสนอปรับ · Google Ads (ทุก 7 วัน อ่านอย่างเดียว ไม่มี AI)\nแถวล่าง: ครบรอบ 7 วันไหม → (GA4 → Search Console → Tag Manager ปิดไว้ใน v7) → ประวัติการแก้ → ยอดเดือนนี้\nแถวบน: คีย์เวิร์ด + คำค้นหา 7 วัน (ต้องอยู่สูงกว่าแถวแคมเปญ: execution order v1) · แถวกลาง: แคมเปญ D-16..D-1 → คิด KPI\n**v7:** การส่งข้อมูลเข้า Smartboss ย้ายไปแถว 0️⃣ (Step 1) ด้านบนแล้ว';

// ---------- ตรวจ ----------
const names = w.nodes.map((n) => n.name);
if (new Set(names).size !== names.length) throw Error('ชื่อ node ซ้ำ');
const left = names.filter((n) => PLATFORM.test(n));
if (left.length) throw Error('ยังเหลือ Meta/TikTok: ' + left.join(', '));
const refs = [...JSON.stringify(w.nodes.map((n) => n.parameters)).matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]).filter((r) => !names.includes(r));
if (refs.length) throw Error('อ้าง node ที่ไม่มี: ' + [...new Set(refs)].join(', '));
const dangling = Object.entries(w.connections).flatMap(([k, c]) => [k, ...Object.values(c).flat(2).map((t) => t.node)]).filter((n) => !names.includes(n));
if (dangling.length) throw Error('เส้นชี้ไป node ที่ไม่มี: ' + [...new Set(dangling)].join(', '));
fs.writeFileSync(OUT, JSON.stringify(w, null, 2) + '\n');
console.log(`wrote ${path.relative(ROOT, OUT)} · ${w.nodes.filter((n) => !isSticky(n)).length} nodes (${lane.filter((n) => !isSticky(n)).length} จาก Step 1)`);
