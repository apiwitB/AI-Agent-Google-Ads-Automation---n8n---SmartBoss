# งาน v4 — จุดต่องาน (ถ้าโทเคนหมด อ่านไฟล์นี้)
เป้าหมาย: สร้าง `workflows/smartboss-ads-agent-v4.json` (ไฟล์ใหม่ ห้ามแก้ v3) จาก
`C:\Users\IT\Downloads\Smartboss Ads Agent v3 - Production.json` ตามสเปก `C:\Users\IT\Downloads\AI Agent Google Ads (1).html`
วิธี: `scripts/build_v4.js` (Node) อ่าน v3 แล้วเขียน v4
1. ประตูรอบ 7 วัน (06:00 เช็คทุกวัน; webhook analysis.force บังคับรัน + log) ช่วงข้อมูล D-9..D-3 เทียบ 7 วันก่อนหน้า
2. ดึง GA4, Search Console, GTM, change_event (credential googleApi อ่านอย่างเดียว) ข้อมูลไม่ครบ = เลื่อน 1 วัน
3. ตรวจข้ามแหล่งต่อแคมเปญ: Conv ต่าง >30% หยุด+แจ้ง, session/คลิก <70% เตือน, GTM publish เตือน, เพิ่งปรับ = ข้าม
4. คีย์เวิร์ดแพง/ถูก (CPC median x ROAS 4, 30 คลิก, CPA 500) + set_keyword_bid
5. Budget Guard รายชั่วโมง ไม่ใช้ AI (guard_auto_apply=false ตั้งต้น = ส่งการ์ด) เขียนผ่าน Apply Change จุดเดียวเท่านั้น
6. ตรวจ: JSON, เส้นต่อ, syntax, รันโค้ดกับข้อมูลจำลอง

สถานะ: เสร็จแล้ว (ตรวจด้วย node tests/check_v4.js ผ่าน · ยังไม่ได้ import เข้า n8n)
