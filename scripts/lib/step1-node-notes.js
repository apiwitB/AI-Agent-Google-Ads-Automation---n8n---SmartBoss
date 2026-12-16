// sticky note ภาษาไทยเล็กๆ ใต้ทุก node ใน Step 1 บอกว่า node นั้นทำอะไร (ชื่อ sticky: "Label: <ชื่อ node>")
// สี: เขียว 4 = trigger/ตั้งค่า · น้ำเงิน 5 = อ่าน/ส่ง/วิเคราะห์ (ไม่มี AI) · ม่วง 6 = AI
// วางใต้ node ก่อน ถ้าทับ node / ป้ายอื่น / หัวข้อของ sticky ใหญ่ จะลองเตี้ยลง เลื่อนซ้ายขวา หรือวางเหนือ node
// ใช้โดย build-step1-workflow.js, build-step1-tiktok-workflow.js และ add-ai-recommend.js (ไฟล์รวม 2 platform)
'use strict';

const GOOGLE = {
  'Manual Run': 'กดรันเองตอนทดสอบ',
  'Daily 06:00': 'รันอัตโนมัติทุกวัน 06:00',
  'Pipeline Config': 'ตั้งค่า Google: customer_id, URL Smartboss, จำนวนวัน, KPI หลัก, เปิด/ปิด AI',
  'Run Context': 'ตรวจ customer_id แล้วคิดช่วงวันที่ sync และช่วงวิเคราะห์ (นับถึงเมื่อวาน)',
  'Run Sync?': 'run_sync = true → ดึง Google ใหม่ · false → วิเคราะห์จากข้อมูลเดิม',
  'Google Ads Enabled?': 'enable_google = true → ดึง Google · false → ข้ามไปวิเคราะห์',
  'Fetch Account': 'อ่านข้อมูลบัญชี Google Ads (ชื่อ, สกุลเงิน, timezone) · อ่านอย่างเดียว',
  'Map Account': 'แปลงข้อมูลบัญชีเป็นรูปแบบ Smartboss',
  'Send Account': 'ส่งข้อมูลบัญชีเข้า Smartboss (/accounts)',
  'Fetch Campaign Daily': 'อ่าน metrics แคมเปญรายวัน + งบ + impression share · อ่านอย่างเดียว',
  'Map Campaign Rows': 'แปลงเป็นแถวรายวันของแคมเปญ แบ่งก้อนละ 5,000',
  'Send Campaign Rows': 'ส่งแถวแคมเปญเข้า Smartboss (/ingest/campaigns)',
  'Fetch Ad Group Daily': 'อ่าน metrics ad group รายวัน · อ่านอย่างเดียว',
  'Map Ad Group Rows': 'แปลงเป็นแถวรายวันของ ad group',
  'Send Ad Group Rows': 'ส่งแถว ad group เข้า Smartboss (/ingest/ad-groups)',
  'Fetch Keyword Daily': 'อ่าน metrics คีย์เวิร์ดรายวัน · อ่านอย่างเดียว',
  'Map Keyword Rows': 'แปลงเป็นแถวรายวันของคีย์เวิร์ด',
  'Send Keyword Rows': 'ส่งแถวคีย์เวิร์ดเข้า Smartboss (/ingest/keywords)',
  'Fetch Search Terms Daily': 'อ่านคำค้นที่ลูกค้าพิมพ์จริงรายวัน · อ่านอย่างเดียว',
  'Map Search Term Rows': 'แปลงเป็นแถวรายวันของคำค้น',
  'Send Search Term Rows': 'ส่งแถวคำค้นเข้า Smartboss (/ingest/search-terms)',
  'Summarize Sync': 'นับแถวที่ส่งและเวลาที่ใช้ของรอบนี้',
  'Complete Sync': 'แจ้ง Smartboss ว่า sync สำเร็จ (/ingest/complete)',
  'Analysis Window': 'เตรียมช่วงวันที่ที่จะวิเคราะห์',
  'Get Google Report': 'ขอรายงานจาก Smartboss (/report) ช่วงนี้เทียบช่วงก่อน',
  'Analyze Ad Performance': 'วิเคราะห์ด้วยกฎ ไม่ใช้ AI: gate, KPI, เทียบช่วงก่อน, ป้ายแคมเปญ, flags',
  'Save Analysis': 'บันทึกผลวิเคราะห์ + คำแนะนำ AI ที่ Smartboss (/analyses)'
};

const TIKTOK = {
  'Manual Run': 'กดรันเองตอนทดสอบ',
  'Daily 15:00 Bangkok': 'รันอัตโนมัติทุกวัน 15:00 เวลาไทย',
  'Pipeline Config': 'ตั้งค่า TikTok: advertiser_id, API (Sandbox), timezone, metric, จำนวนวัน, เปิด/ปิด AI',
  'Run Context': 'ตรวจ advertiser_id แล้วคิดช่วงปัจจุบันและช่วงก่อนหน้า (ช่วงละไม่เกิน 30 วัน)',
  'TikTok Enabled?': 'enable_tiktok = true → ดึง TikTok · false → จบ',
  'Fetch TikTok Advertiser': 'อ่านข้อมูลบัญชีโฆษณา · อ่านอย่างเดียว',
  'Fetch TikTok Campaigns': 'อ่านรายการแคมเปญ (งบ, สถานะ) · อ่านอย่างเดียว',
  'Fetch TikTok Ad Groups': 'อ่านรายการ ad group (งบ, สถานะ) · อ่านอย่างเดียว',
  'Fetch TikTok Current Report': 'อ่านรายงานรายวันช่วงปัจจุบัน · อ่านอย่างเดียว',
  'Fetch TikTok Previous Report': 'อ่านรายงานช่วงก่อนหน้า (ไว้เทียบ) · อ่านอย่างเดียว',
  'Build TikTok Data': 'รวมทุกหน้า ตรวจ error แล้วต่อเป็นแถวรายวันของ ad group',
  'TikTok API Data Valid?': 'ไม่มี error → ส่งเข้า Smartboss · มี error → บันทึกว่าล้มเหลว',
  'Build TikTok Ingest Batches': 'แบ่งแถวเป็นก้อนละ 5,000',
  'Send TikTok Rows To Smartboss': 'ส่งแถวเข้า Smartboss (/ingest/tiktok/adgroups) · endpoint ยังเป็นร่าง',
  'Build TikTok Sync Result': 'สรุปผลการส่ง: สำเร็จ/ล้มเหลว, จำนวนแถว',
  'Build TikTok Failed Sync Result': 'สรุปว่า sync ล้มเหลว พร้อม error จาก TikTok',
  'Complete TikTok Sync': 'แจ้งผล sync ให้ Smartboss (/ingest/complete)',
  'Evaluate TikTok Sync': 'รวม error ทั้งหมด ตัดสินว่ารอบนี้สำเร็จไหม',
  'TikTok Sync Succeeded?': 'สำเร็จ → วิเคราะห์ต่อ · ล้มเหลว → จบ',
  'Analyze TikTok Ad Performance': 'รวม ad group เป็นแคมเปญ แล้ววิเคราะห์ด้วยกฎ ไม่ใช้ AI',
  'Save TikTok Analysis': 'บันทึกผลวิเคราะห์ + คำแนะนำ AI ที่ Smartboss (/analyses)'
};

// ขั้น AI Recommend (key ตาม aiNames ใน ai-recommend-nodes.js)
const AI = {
  build: 'เตรียมข้อมูลให้ AI ด้วยโค้ด: ตัดให้สั้น, แปลงเป็น %, บอกหน่วย ฿',
  gate: 'มีข้อมูลพอ → เรียก AI · ไม่งั้นข้าม (AI_SKIPPED)',
  chain: 'AI เขียนสรุป + คำแนะนำ 3–5 ข้อ · ไม่มี tool ไม่แตะ Ads',
  model: 'โมเดล OpenAI · ผูก credential ที่นี่ · ห้ามตั้ง temperature',
  parser: 'บังคับให้ AI ตอบ JSON ตาม schema',
  check: 'ตรวจคำตอบ AI: ตัวเลข/id ต้องมีในข้อมูลจริง ไม่ผ่าน = ทิ้ง'
};
const CONFIG_NODES = /^(Manual Run|Daily |Pipeline Config|Run Context)/;

const LABEL = 'Label: ';
const isSticky = n => n.type === 'n8n-nodes-base.stickyNote';
const isLabel = n => isSticky(n) && n.name.startsWith(LABEL);
// ขนาดโดยประมาณบน canvas (รวมชื่อใต้ node)
function boxOf(n) {
  const [x, y] = n.position;
  if (isSticky(n)) return { x, y, w: n.parameters.width || 240, h: n.parameters.height || 160 };
  if (/lmChat|outputParser|embeddings|memory|\.tool/i.test(n.type)) return { x, y, w: 80, h: 120 };
  if (/chainLlm|\.agent/.test(n.type)) return { x, y, w: 260, h: 140 };
  return { x, y, w: 100, h: 140 };
}
const hit = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const HEADER = 120; // ส่วนหัวข้อของ sticky ใหญ่ ห้ามบัง

// map: { ชื่อ node: ข้อความ } · rename: ชื่อจริงในไฟล์ที่ต่างจากชื่อมาตรฐาน · color: (ชื่อมาตรฐาน) => สี
function addLabels(wf, map, { rename = {}, color = name => (CONFIG_NODES.test(name) ? 4 : 5), idSeed = 'label' } = {}) {
  const crypto = require('crypto');
  const targets = Object.entries(map).map(([std, text]) => ({ std, text, node: wf.nodes.find(n => n.name === (rename[std] || std)) })).filter(t => t.node);
  const names = new Set(targets.map(t => t.node.name));
  wf.nodes = wf.nodes.filter(n => !(isLabel(n) && names.has(n.name.slice(LABEL.length))));
  for (const t of targets) { delete t.node.notes; delete t.node.notesInFlow; }

  const nodes = wf.nodes.filter(n => !isSticky(n));
  // sticky ใหญ่ที่มี node อยู่ข้างใน (กรอบของแถว): ห้ามบังแค่หัวข้อ
  // sticky ที่ไม่มี node ข้างใน (หมายเหตุลอยๆ): ย้ายลงไปใต้ป้ายได้ ไม่นับเป็นสิ่งกีดขวาง
  // sticky ที่ครอบ node หรือวางเป็นหัวข้ออยู่เหนือแถว (ห่างไม่เกิน 150) นับเป็นกรอบ ห้ามย้าย
  const frames = wf.nodes.filter(n => isSticky(n) && !isLabel(n) && nodes.some(x => hit(boxOf(x), { ...boxOf(n), h: boxOf(n).h + 150 })));
  const loose = wf.nodes.filter(n => isSticky(n) && !isLabel(n) && !frames.includes(n));
  const obstacles = () => [
    ...nodes.map(boxOf),
    ...wf.nodes.filter(isLabel).map(boxOf),
    ...frames.map(boxOf).map(s => ({ ...s, h: Math.min(s.h, HEADER) }))
  ];
  const pushLoose = r => {
    for (const s of loose) {
      const b = boxOf(s);
      if (!hit(r, b)) continue;
      s.position = [b.x, r.y + r.h + 20];
      // ถ้าย้ายแล้วไปทับ node ให้ลงต่อจนพ้น
      for (let i = 0; i < 20; i++) { const o = nodes.map(boxOf).find(n => hit(boxOf(s), n)); if (!o) break; s.position = [b.x, o.y + o.h + 20]; }
    }
  };
  const conflicts = [];
  targets.sort((a, b) => a.node.position[0] - b.node.position[0] || a.node.position[1] - b.node.position[1]);
  for (const t of targets) {
    const b = boxOf(t.node);
    // ความกว้างไม่เกินระยะถึง node ข้างๆ ในแถวเดียวกัน
    const gap = Math.min(...nodes.filter(n => n !== t.node && Math.abs(n.position[1] - b.y) < 150).map(n => Math.abs(n.position[0] - b.x)).filter(d => d > 0), 400);
    const w = Math.max(150, Math.min(190, gap - 16));
    let spot = null;
    search:
    for (const h of [130, 110, 90]) for (const dy of ['below', 'above']) for (const dx of [0, -40, 40, -80, 80]) {
      const r = { x: Math.round(b.x + b.w / 2 - w / 2 + dx), y: dy === 'below' ? b.y + b.h + 4 : b.y - h - 8, w, h };
      if (!obstacles().some(o => hit(r, o))) { spot = r; break search; }
    }
    if (!spot) { spot = { x: Math.round(b.x + b.w / 2 - w / 2), y: b.y + b.h + 4, w, h: 110 }; conflicts.push(t.node.name); }
    pushLoose(spot);
    const name = LABEL + t.node.name;
    wf.nodes.push({ parameters: { content: t.text, width: spot.w, height: spot.h, color: color(t.std) }, id: crypto.createHash('md5').update(idSeed + ':' + name).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*/, '$1-$2-$3-$4-$5'), name, type: 'n8n-nodes-base.stickyNote', typeVersion: 1, position: [spot.x, spot.y] });
  }
  return { added: targets.length, conflicts };
}
const aiLabels = names => Object.fromEntries(Object.entries(AI).map(([k, v]) => [names[k], v]));

module.exports = { GOOGLE, TIKTOK, AI, LABEL, isLabel, boxOf, hit, addLabels, aiLabels };
