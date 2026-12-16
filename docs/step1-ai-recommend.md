# Step 1: AI Recommend (คำแนะนำ + executive summary)

ขั้นนี้ทำ Phase 3–4 ของ skill `ad-performance-report` โดยให้ AI เขียนเฉพาะข้อความแนะนำสำหรับคนอ่าน **ไม่มี tool ไม่สร้าง proposal ไม่แตะ Ads** การปรับจริง (Optimization, Manager, การ์ดอนุมัติ) อยู่ใน v6

```
Analyze (rules) → Build AI Input → Use AI Recommend? ─true→ AI Recommend (OpenAI + JSON Schema) → Check AI Output → Save (/analyses)
                                                  └false (ปิดไว้ / gate ไม่ผ่าน / ไม่มีแคมเปญ) ────────────┘
```

| ส่วน | ไฟล์ต้นทาง |
|---|---|
| เตรียมข้อมูล + ตรวจคำตอบ | `workflows/code/ad-recommend.js` |
| prompt | `prompts/ad-recommend.md` |
| JSON schema | `schemas/ad-recommend-output.json` |
| แทรก node | `scripts/lib/ai-recommend-nodes.js` |
| sticky ป้ายใต้ทุก node (บอกว่า node ทำอะไร) | `scripts/lib/step1-node-notes.js` (สี 4 ตั้งค่า · 5 อ่าน/ส่ง/วิเคราะห์ · 6 AI) |

## Check AI Output ตรวจอะไร (กฎเหล็กข้อ 5–6)
- ตรง schema: `priority` high/medium/low, ต้องมี `title` / `action` / `why`, `evidence` 1–4 ข้อเป็นตัวเลข, ไม่เกิน 5 ข้อ
- `target.id` ต้องมีอยู่จริงในข้อมูล (campaign, keyword, คำค้น, platform)
- ทุกตัวเลขในข้อความและ `evidence` ต้องมีในข้อมูลที่ส่งให้ AI (ยอมรับการปัดเศษ 0–2 ตำแหน่ง และอัตราส่วนที่เขียนเป็น %) ยกเว้นจำนวนเต็ม 0–10
- ข้อที่ไม่ผ่านจะถูกทิ้งและบันทึกเหตุผลที่ `ai.rejected` ข้อที่ผ่านจะเก็บไว้
- ผลลัพธ์อยู่ที่ `ai.status`: `ok` / `partial` (ทิ้งบางส่วน) / `rejected` (ทิ้งทั้งหมด) / `failed` (เรียก AI ไม่สำเร็จ) / `skipped`
- ทุกกรณียังบันทึก analysis ได้ (flag `AI_FAILED` / `AI_OUTPUT_REJECTED` / `AI_OUTPUT_PARTIAL` / `AI_SKIPPED`) ส่วน `status` ของ analysis ยังคงเป็นสถานะของข้อมูลเหมือนเดิม

## ตั้งค่าก่อนใช้
1. n8n → Credentials → **OpenAI API** ใส่ API key (`sk-...`) แล้วผูกที่ node `OpenAI Model (Recommend)` / `OpenAI Model (Recommend TikTok)` ห้ามใส่ key ในไฟล์ (กฎเหล็กข้อ 8)
2. โมเดลตั้งเป็น `gpt-6.1-sol` ถ้า key ใช้ไม่ได้ ให้เปลี่ยนที่ node โมเดล หรือแก้ `AI_MODEL` ใน `scripts/lib/ai-recommend-nodes.js` แล้ว build ใหม่
3. ถ้าต้องการปิด ให้ตั้ง `enable_ai_recommend` = false ใน Pipeline Config

## สร้าง / ทดสอบ
- `node scripts/build-step1-workflow.js` และ `node scripts/build-step1-tiktok-workflow.js` (ใส่ AI ให้อัตโนมัติ)
- ไฟล์รวม 2 platform ที่ export จาก n8n: `node scripts/add-ai-recommend.js` (รันซ้ำได้ เก็บ id และ credential เดิมไว้ · สำรองก่อนแก้ครั้งแรกไว้ที่ `backups/2026-12-14-before-ai-recommend/`)
- `node tests/check_ai_recommend.js` (offline ไม่เรียก OpenAI) และ `node tests/check_step1.js`

## ยังไม่ได้ทดสอบ (ต้องลองหลัง import)
- [ ] เรียก `gpt-6.1-sol` จริงด้วย key ที่ได้มา: คำตอบผ่าน Structured Output Parser และสัดส่วนข้อที่ถูกทิ้ง (ถ้าทิ้งเยอะ ให้ปรับ prompt)
- [ ] `onError: continueRegularOutput` ของ chainLlm ส่ง item `{ error }` ต่อไปที่ `Check AI Output` จริง
- [ ] ผังบน canvas ไม่ทับกันหลัง import (ตรวจด้วยตา)
