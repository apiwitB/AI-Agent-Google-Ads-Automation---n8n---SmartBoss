// ใส่ขั้น AI Recommend ลงใน workflow ที่ export จาก n8n (เช่นไฟล์รวม 2 platform) โดยไม่ต้อง build ใหม่ทั้งไฟล์
// ตรวจหาแถว Google (Analyze Ad Performance → Save Analysis) และแถว TikTok (Analyze TikTok Ad Performance → Save TikTok Analysis)
// รันซ้ำได้: ของเดิมถูกแทนที่ (เก็บ id และ credential ที่ผูกไว้แล้ว)
// ใช้: node scripts/add-ai-recommend.js ["workflows/Smartboss-Ads-Step1-Sync + Analyze-2platform.json"]
'use strict';
const fs = require('fs');
const path = require('path');
const { addAiRecommend, aiNames } = require('./lib/ai-recommend-nodes');
const { GOOGLE, TIKTOK, addLabels, aiLabels } = require('./lib/step1-node-notes');

const ROOT = path.join(__dirname, '..');
const file = path.resolve(ROOT, process.argv[2] || 'workflows/Smartboss-Ads-Step1-Sync + Analyze-2platform.json');
const wf = JSON.parse(fs.readFileSync(file, 'utf8'));
const has = n => wf.nodes.some(x => x.name === n);
// ชื่อ Pipeline Config ที่แถวนั้นใช้ (ไฟล์รวมจาก n8n อาจเป็น "Pipeline Config1")
const cfgOf = save => {
  const m = JSON.stringify(wf.nodes.find(x => x.name === save).parameters).match(/\$\(\\?['"](Pipeline Config\d*)\\?['"]\)/);
  if (!m) throw new Error('หา Pipeline Config ของ ' + save + ' ไม่พบ');
  return m[1];
};
const rows = [
  { analyze: 'Analyze Ad Performance', save: 'Save Analysis', suffix: '', idSeed: 'step1' },
  { analyze: 'Analyze TikTok Ad Performance', save: 'Save TikTok Analysis', suffix: ' (TikTok)', idSeed: 'step1-tiktok' }
].filter(r => has(r.analyze) && has(r.save));
if (!rows.length) throw new Error('ไม่พบแถววิเคราะห์ใน ' + file);
for (const r of rows) { addAiRecommend(wf, { ...r, cfg: cfgOf(r.save) }); console.log(`ใส่ AI Recommend ที่ ${r.analyze} (config: ${cfgOf(r.save)})`); }

// แถวแยกของ TikTok (ส่งสำเร็จ / ล้มเหลว) ต้องห่างกันอย่างน้อย 300 จึงมีที่วางป้ายใต้ node แถวบน
{
  const top = wf.nodes.find(n => n.name === 'Build TikTok Ingest Batches'), low = wf.nodes.find(n => n.name === 'Build TikTok Failed Sync Result');
  if (top && low && low.position[1] - top.position[1] < 300) { low.position = [low.position[0], top.position[1] + 300]; console.log('ขยับ Build TikTok Failed Sync Result ลงให้มีที่วางป้าย'); }
}

// sticky ป้ายใต้ทุก node · ไฟล์รวมจาก n8n เปลี่ยนชื่อ node ที่ซ้ำเป็น "...1" จึงต้องจับคู่ชื่อตาม config ที่แถวนั้นใช้
const results = [];
for (const r of rows) {
  const cfg = cfgOf(r.save), suffix = cfg.slice('Pipeline Config'.length);
  const rename = { 'Pipeline Config': cfg, 'Run Context': 'Run Context' + suffix, 'Manual Run': rows.length > 1 ? '(skip)' : 'Manual Run' };
  results.push(addLabels(wf, r.suffix ? TIKTOK : GOOGLE, { rename, idSeed: r.idSeed }));
  results.push(addLabels(wf, aiLabels(aiNames(r.suffix)), { color: () => 6, idSeed: r.idSeed }));
}
if (rows.length > 1) results.push(addLabels(wf, { 'Manual Run': 'กดรันเองตอนทดสอบ (เริ่มทั้ง Google และ TikTok)' }, { color: () => 4 }));
for (const n of wf.nodes) if (n.notesInFlow) { delete n.notes; delete n.notesInFlow; } // ล้าง Notes แบบเดิม
const conflicts = results.flatMap(r => r.conflicts);
console.log('ใส่ป้าย ' + results.reduce((s, r) => s + r.added, 0) + ' node' + (conflicts.length ? ' · หาที่ว่างไม่ได้: ' + conflicts.join(', ') : ''));

const names = new Set(wf.nodes.map(n => n.name));
const dangling = Object.entries(wf.connections).flatMap(([k, c]) => [k, ...Object.values(c).flat(2).map(t => t.node)]).filter(n => !names.has(n));
if (dangling.length) throw new Error('เส้นชี้ไป node ที่ไม่มีอยู่: ' + [...new Set(dangling)].join(', '));
if (JSON.stringify(wf).includes(':mutate')) throw new Error('พบ :mutate');
fs.writeFileSync(file, JSON.stringify(wf, null, 2) + '\n');
console.log(`wrote ${path.relative(ROOT, file)} · ${wf.nodes.filter(n => !n.type.includes('sticky')).length} nodes`);
