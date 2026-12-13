# v6: Manager Agent สำหรับ Meta Ads

สร้างโดย `scripts/v6_meta_manager.js` (เรียกจาก `scripts/build_v6.js` ก่อนโมดูล TikTok) ไม่แก้ v4/v5
ตรวจแบบ offline: `node scripts/build_v6.js && node tests/check_v6_meta_manager.js` (ร่วมกับ `check_v5.js` และ `check_v4.js` กับไฟล์ v6) **ยังไม่ได้ import เข้า n8n และยังไม่ได้เรียก OpenAI / Smartboss / Meta จริง**

## Manager ตรวจอะไร

Manager (`Meta Manager Agent`, โมเดล `gpt-6-astra` เหมือนฝั่ง Google) ตรวจทีละข้อเสนอที่ผ่านโค้ดแล้ว (`Meta Proposal Valid?` = true):
1. ตัวเลขใน `reason` / `expected_impact` ตรงกับ `metrics` และ `previous_7_days` ของ candidate ต้นทางจริง ไม่แต่งตัวเลข (กฎเหล็กข้อ 6)
2. ทิศทางมีหลักฐานรองรับ (เพิ่มงบเมื่อผลดีกว่าเป้า CPA/ROAS · ลดหรือหยุดเมื่อใช้ไปมากแต่ผลแย่) ข้อมูลน้อย/ผันผวนให้ลดคะแนนหรือ reject
3. ความเสี่ยง Learning: ขั้นปรับงบไม่เกิน `meta_budget_step_pct` · แคมเปญที่มี ad set ห้ามแตะ (Learning, เพิ่งสร้าง, เพิ่งแก้ครั้งใหญ่) ห้ามกระทบ
4. ไม่หยุด ad set สุดท้ายที่ยังเปิดอยู่
5. ข้อเสนอที่ขัดกันในแคมเปญเดียวกัน
6. เรียก `get_past_proposals (Meta)` (GET อย่างเดียว) ดูข้อเสนอคล้ายกันและเหตุผลที่คนเคยปฏิเสธ แล้วให้คะแนน 4 ด้าน + `confidence` (schema เดียวกับ Google)

**Manager ห้ามแก้ตัวเลข** ตอบได้ 3 แบบ: `approve` / `revise` (เขียน `reason` ใหม่) / `reject` ส่วนงบ, %, `target_id`, `validate_body` มาจากโค้ด (`Meta Build Candidates` → `Meta Validate Proposals`) เสมอ

## ผัง

```
Meta Optimization Agent → Meta Validate Proposals → Meta Proposal Valid? ─true→ Meta Manager Agent
   ▲                                                         └false→ Log Meta Invalid Proposal
   │ send_back (ไม่เกิน meta_manager_max_revisions รอบ)
   └──────────────── Meta Review Decision ◄── Attach Meta Review ◄──┘
                       ├ pass   → Validate With Meta (validate_only) → Create Meta Approval Card
                       └ reject → Log Meta Manager Rejected (event `meta_manager_rejected`)
```

- `Attach Meta Review` (Code) จับคู่รีวิวกับข้อเสนอตามลำดับ (ถ้าจำนวนไม่เท่ากัน โยน error ไม่ส่งการ์ด) แล้วใส่ `decision` = `pass` / `revise` / `reject` พร้อมเช็กแบบตายตัวที่ทำให้เข้มขึ้นอย่างเดียว: (ก) ปรับงบเกิน `min(meta_budget_step_pct, max_budget_change_pct)` → reject (ข) ข้อเสนอในแคมเปญเดียวกันที่ขัดกัน (มีงบระดับแคมเปญร่วมกับข้อเสนออื่น หรือหยุด ad set 2 ตัวขึ้นไป) → เก็บข้อแรก ที่เหลือ reject (ค) verdict ผิดรูปแบบ → reject
- ผ่านแล้วเพิ่มแถว `Manager AI · มั่นใจ N% · เหตุผล` ใน `evidence` ของการ์ด
- Meta ไม่มี auto-apply ทุกการ์ดยังต้องให้คนกดอนุมัติ Manager เป็นตัวกรองก่อนถึงคน
- AI ทั้งสองตัว (Optimization, Manager) ไม่มีเส้นไปโซนแดง (`Route Execute By Platform`, `Apply Meta Change`, `Apply Change`) tool ของ Manager มีแค่ `get_past_proposals (Meta)`

## จำกัดรอบตีกลับ

เหมือน Google คือนับด้วย `$runIndex` (ของ `Attach Meta Review`) แต่ Meta ตั้งเพดานผ่านค่า config: `meta_manager_max_revisions` (ค่าเริ่มต้น **1**) รอบแรก (`$runIndex` = 0) ที่ `revise` ถูกส่งกลับ `Meta Optimization Agent` ถ้ารอบถัดไปยัง `revise` อีกจะถูกนับเป็น **reject** (ไม่วนซ้ำ ไม่ปล่อยไปให้คน ต่างจาก Google ที่ปล่อย revise ให้คนตัดสิน) ตั้งเป็น 0 = ไม่ส่งกลับเลย
ตอนตีกลับ AI เห็นเฉพาะ candidate ที่ถูกตีกลับ (กรองด้วย `candidate_id`) และ `revision_notes` จึงเปลี่ยนได้แค่ `reason` ถ้าแก้ไม่ได้ให้ตอบ `proposals = []` ข้อเสนอนั้นหายไปเงียบๆ (ไม่มี log)

## ที่เปลี่ยนใน node เดิม (ใน v6 เท่านั้น)

- `Meta Validate Proposals`: อ่านข้อเสนอจากทุก item ที่เข้ามา (`$input.all()`) เพราะตอนตีกลับ Agent รันทีละ item · ย้ายไป x=6960 และ `Meta Proposal Valid?` ไป x=7180 (ตรงกับ Google) เพื่อเว้นที่ให้ Manager ที่ x=7600
- `Meta Optimization Agent`: prompt อ่านข้อมูลบัญชี/รายการจาก `Meta Build Candidates` ตรง ๆ (ไม่ใช่ `$json`) เพราะ input รอบตีกลับเป็น item ที่มีรีวิว และเพิ่มบรรทัด "ข้อติจาก Manager"
- `Create Meta Approval Card` และ `Log Meta Rejected`: เปลี่ยน `$('Meta Proposal Valid?').item.json` เป็น `$('Attach Meta Review').item.json` เพราะตอนนี้มี agent และ loop คั่นกลาง การอ้าง paired item ข้ามข้อนั้นไม่น่าเชื่อถือ (Attach เป็น Code node ที่ใช้ index จับคู่เอง และห่างจากการ์ดแค่ Switch + HTTP ที่ส่ง pairedItem ต่อ)
- `Note 2 Meta AI` / `Note 3 Meta`: ข้อความไทยพูดถึง Manager

## Config

| key | ค่าเริ่มต้น | ความหมาย |
|---|---|---|
| `meta_manager_max_revisions` | 1 | จำนวนรอบสูงสุดที่ตีกลับให้ AI แก้ reason |
| `meta_budget_step_pct` | 20 | (เดิม) เพดานขั้นปรับงบ ใช้ทั้งใน prompt และเช็กแบบตายตัว |

## ยังไม่ได้ทดสอบ (ต้องลองหลัง import)

- [ ] `$('Meta Proposal Valid?').all(0, $runIndex)` ใน Code node ได้ items ของรอบที่ถูกต้อง โดยเฉพาะรอบ 2 หลัง loop
- [ ] `$('Attach Meta Review').item` ใน `Create Meta Approval Card` / `Log Meta Rejected` จับคู่ถูกข้อ (หลาย item พร้อมกัน)
- [ ] Agent ที่รันทีละ item ตอนตีกลับ คืน 1 output ต่อ 1 input และ `Meta Validate Proposals` รวมได้ถูก
- [ ] `get_past_proposals (Meta)`: Smartboss รองรับ query `platform=meta` และกรอง `customer_id` ของบัญชี Meta หรือไม่ (ถ้าไม่รองรับ จะได้รายการว่างหรือปนกับ Google ผลคือ Manager ได้ข้อมูลอดีตน้อยลง ไม่อันตราย)
- [ ] ความคมของ prompt จริงกับ `gpt-6-astra` (ยังไม่เคยรันกับ LLM) และเส้น loop กลับบน canvas ไม่ทับ sub-node (ตรวจด้วยตาหลัง import)
- [ ] ค่า `meta_manager_max_revisions` ที่เหมาะ และเกณฑ์ `confidence` (ตอนนี้ไม่ใช้ตัดสิน แค่แสดงในการ์ด)
