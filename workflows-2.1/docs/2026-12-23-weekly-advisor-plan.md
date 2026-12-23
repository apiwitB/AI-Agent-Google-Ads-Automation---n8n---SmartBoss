# แผนสร้าง AI ตัวแนะนำรวม

**เป้าหมาย:** แถวที่ 7 ในไฟล์หลัก อ่านผลของ AI 2 ตัว ส่งคำแนะนำ 1 ข้อความทุกวันจันทร์ 09:00
**แบบ:** [2026-12-23-weekly-advisor-design.md](2026-12-23-weekly-advisor-design.md)
**วิธีทำ:** ทำในเซสชันนี้ ไม่ commit จนกว่าเจ้าของงานสั่ง

## ข้อบังคับ
- ไม่สร้างการ์ด ไม่เรียก Google / Meta · node ที่ต่อเน็ตเรียกได้แค่ `/weekly-review` `/messages` `/summaries` ของเว็บ
- ไม่มีเลขบัญชีในข้อมูลที่ส่งให้ AI · 1 node รับเส้นไม่เกิน 3 (ยกเว้น Workflow Config)

## งาน
1. **เว็บ** `web/weekly-review.js` → `weeklyReview(deps, q)` ใช้ที่ `GET /api/agent/ads/weekly-review?customer_id&from&to`
   คืน `{ ok, period, google, meta, cards, line_clicks }` · ฝั่งละ `{ result: {date, body}|null, no_result_reason, last_data, totals, change_pct }`
   ผลหรือการ์ดเก่ากว่า 6 วันไม่นับ · เพิ่มไฟล์ใน `Dockerfile` · ทดสอบใน `web/test.js`
2. **โค้ดตรวจ** `code/w9-advisor.js` → `buildAdvisorInput(review)`, `checkAdvice(ai_input, output)` · คำสั่ง AI `prompts/advisor.md`
3. **workflow** W9 ใน `build.js` + `platform` ในบทสรุปของ W3 / W8 + โซนที่ 7 ในไฟล์หลัก + คำอธิบาย node
4. **ทดสอบ** `test-workflows.js` และลองใน n8n ชั่วคราวที่ตัดเน็ต
5. **คู่มือ** README, CLAUDE.md, APPROACH.md

## จุดที่ต้องมีเทสต์
- AI ล้มหรือตอบไม่ตรงรูปแบบ → ยังส่งฉบับที่โค้ดเขียนเอง
- AI เอาตัวเลขของ Meta มาใส่ฝั่ง Google → ตัดออก
- มีผลฝั่งเดียว / ผลค้างจากสัปดาห์ก่อน → ไม่ถูกนับเป็นผลรอบนี้
- ชื่อแคมเปญมีตัวเลข → ไม่ถูกตัดเพราะชื่อ
- การ์ดถูกกดไปแล้วก่อน 09:00 → ไม่ถูกแนะนำ
