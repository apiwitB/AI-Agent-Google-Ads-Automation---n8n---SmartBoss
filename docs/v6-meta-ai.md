# v6: AI เพิ่มอีก 2 ขั้นให้ Meta (Analysis Agent + Chat Summary)

สร้างโดย `scripts/v6_meta_ai.js` (เรียกจาก `scripts/build_v6.js` หลัง Meta Manager และ TikTok) ไม่แก้ v4/v5
ตรวจแบบ offline: `node scripts/build_v6.js && node tests/check_v6_meta_ai.js` (ร่วมกับ `check_v6_meta_manager.js`, `check_v6_tiktok.js`, `check_v4.js` กับไฟล์ v6) **ยังไม่ได้ import เข้า n8n และยังไม่ได้เรียก OpenAI / Smartboss / Meta จริง**

## ผัง

```
Meta Build Candidates → Meta Enough Data? ─true→ Meta Analysis Agent → Meta Optimization Agent → … (Manager) … → Validate With Meta ─ok→ Meta Chat Summary → Create Meta Approval Card
                              └false→ (จบรอบ ไม่เรียก AI)                                                              └error→ Log Meta Rejected
```

## 1. Meta Analysis Agent (`GPT-6.1 Sol (Meta Analysis)`, `Meta Analysis JSON Schema`, `JSON Fixer (Meta Analysis)`)
- อ่านอย่างเดียว **ไม่มี tool** ไม่เสนองบ ได้ KPI ที่ `Meta Build Candidates` คิดไว้แล้ว: `account_totals`, candidates (metrics 7 วัน D-9..D-3 เทียบ `previous_7_days`, `why`), รายการห้ามแตะพร้อมเหตุผล (Learning / เพิ่งสร้าง / เพิ่งแก้ครั้งใหญ่) และเกณฑ์ CPA/ROAS
- ตอบ JSON: `summary`, `findings[1..8]` (`kind` problem/opportunity, `level`, `target_name`, `title`, `metric`, `value`, `candidate_id` ใช้อ้างอิงเท่านั้น), `learning_note` ตัวเลขต้องมาจากข้อมูลที่ให้ (กฎเหล็กข้อ 6)
- ส่งผลให้ `Meta Optimization Agent` ผ่านข้อความ prompt `$('Meta Analysis Agent').first().json.output` (อ้างด้วยชื่อ node ไม่ใช่ `$json`) รอบตีกลับของ Manager ซึ่ง input เป็น item รีวิวจึงยังเห็นผลวิเคราะห์เหมือนเดิม และ candidates ยังอ่านจาก `Meta Build Candidates` เหมือนเดิม prompt บอกให้ยึด metrics ของ candidate ถ้าขัดกับผลวิเคราะห์ และเลือกได้เฉพาะ `candidate_id` เท่านั้น
- ประตู `Meta Enough Data?` (เหมือน `Enough Data?` ของ Google): ผ่านเมื่อมี candidate อย่างน้อย 1 ข้อ **และ** `account_totals.spend > 0` **และ** `days_with_spend >= meta_analysis_min_days` ถ้าไม่ผ่านจบรอบ ไม่เรียก AI ไม่มี node ต่อ (Meta ไม่มีหน้า dashboard แบบ Google) หมายเหตุ: `Meta Build Candidates` คืน `[]` อยู่แล้วเมื่อไม่มี candidate ประตูนี้จึงเพิ่มแค่เรื่องวันที่ใช้งบน้อยเกินไป และ `meta_last_cycle` ถูกบันทึกไปแล้วก่อนถึงประตู (รอบนั้นนับว่าใช้ไป)

## 2. Meta Chat Summary (`GPT-6 Luna (Meta Chat Summary)`, chainLlm)
- อยู่หลัง output สำเร็จของ `Validate With Meta` ก่อน `Create Meta Approval Card` เขียนเหตุผลการ์ด ≤ 3 บรรทัด: บรรทัด 1 ปัญหา/โอกาสพร้อมตัวเลขจริง · **บรรทัด 2 สร้างจากโค้ดตามตัวอักษร** `งบ ฿X → ฿Y/วัน (+N%)` หรือ `งบแคมเปญ "…" ฿X → …` หรือ `หยุด ad set "…" (กลับมาเปิดได้)` · บรรทัด 3 ความมั่นใจของ Manager ไม่ให้แต่งตัวเลขเพิ่ม
- อ่านข้อมูลจาก `$('Attach Meta Review').item.json` (ไม่ใช่จาก output ของ Validate)
- การ์ดใช้ `reason: String($json.text ?? '').trim() || p.reason` ถ้า LLM ล้ม (`onError: continueRegularOutput` + retry 2 ครั้ง) หรือคืนข้อความว่าง การ์ดยังส่งด้วยเหตุผลเดิมจาก Optimization Agent (ต่างจาก Google ที่ Chat Summary ไม่มี onError แล้วหยุดทั้งใบ)
- ตัวเลขใน body ของการ์ด (งบ, target_id, evidence) ยังมาจาก `Attach Meta Review` ทั้งหมด LLM แก้ได้แค่ข้อความ `reason`

## ความปลอดภัย
ทั้ง 2 ขั้นไม่มี tool ไม่มีเส้นไปโซนแดง (`Route Execute By Platform`, `Apply Meta Change`, `Apply Change`, `Apply TikTok Change`) ผลของ AI ไหลเข้า prompt / ข้อความการ์ดเท่านั้น `tests/check_v6_meta_ai.js` ตรวจ reachability ให้

## ที่เปลี่ยนใน node เดิม (ใน v6 เท่านั้น)
- `Meta Optimization Agent`: prompt เพิ่มส่วน "ผลวิเคราะห์" และกฎ 1 ข้อ (ยึด metrics ถ้าขัดกัน)
- `Create Meta Approval Card`: ย้ายไป x=9600 (เท่ากับ Google) และ `reason` ใช้ข้อความ summary มี fallback
- `Note 2 Meta Rules`, `Note 2 Meta AI`, `Note 3 Meta` (กว้างขึ้นเป็น 1560): แก้ข้อความไทย
- ไม่ได้ขยับ node ของ Google / TikTok

## Config
| key | ค่าเริ่มต้น | ความหมาย |
|---|---|---|
| `meta_analysis_min_days` | 3 | จำนวนวันที่ใช้งบอย่างน้อยในช่วง 7 วัน ก่อนเรียก Analysis Agent |

## ยังไม่ได้ทดสอบ (ต้องลองหลัง import)
- [ ] `$('Attach Meta Review').item` จาก `Meta Chat Summary` (chainLlm) และ `Create Meta Approval Card` จับคู่ถูกข้อเมื่อมีหลายการ์ดพร้อมกัน (chainLlm ต้องส่ง pairedItem ต่อ เหมือน `Chat Summary` ของ Google; ถ้าไม่ ให้เปลี่ยนเป็น Code node ที่ merge ด้วย index)
- [ ] เมื่อ `Meta Chat Summary` error แล้ว `continueRegularOutput` ส่ง item ต่อ และ `$json.text` ว่างจริง การ์ดตกไปใช้ reason เดิม
- [ ] `Meta Analysis Agent` + schema + JSON Fixer กับ `gpt-6.1-sol` จริง (ตัวเลขใน findings ตรงกับ input ไหม, `candidate_id` ว่างได้ไหม) และขนาด prompt เมื่อ candidate เยอะ
- [ ] `Meta Enough Data?` ค่า `meta_analysis_min_days` เหมาะกับบัญชีจริงหรือไม่ และ false branch ที่ไม่มีปลายทางไม่ทำให้ execution แสดงเป็นผิดปกติ
- [ ] คุณภาพข้อความของ Luna (บรรทัด 2 ตรงตัวอักษร ไม่เพิ่มตัวเลข) ผ่านการดูจริง
- [ ] เส้นบน canvas ไม่ทับ sub-node / sticky หลัง import (ตรวจด้วยตา)
