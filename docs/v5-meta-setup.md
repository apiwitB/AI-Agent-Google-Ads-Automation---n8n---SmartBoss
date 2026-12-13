# v5: เพิ่ม Meta Ads (Facebook + Instagram)

`workflows/smartboss-ads-agent-v5.json` = v4 + Meta Ads สร้างด้วย `node scripts/build_v5.js` (อ่าน v4 แล้วเขียน v5 ไม่แก้ v4)
ตรวจแบบ offline: `node tests/check_v5.js` และ `node tests/check_v4.js workflows/smartboss-ads-agent-v5.json` (ผ่านทั้งคู่ 2026-12-04) **ยังไม่ได้ import เข้า n8n และยังไม่ได้ยิง Meta API จริง**

## ผังบน canvas

![ผัง v5](v5-canvas.png)

แยกเส้นทาง 3 ชั้น ไม่มี router ตัวใหญ่ตัวเดียว:
1. `Route Trigger` แยกตาม**งาน** ลำดับ output ตรงกับแถวบนลงล่าง: วิเคราะห์ประจำรอบ (daily / analysis.force) → รับการอนุมัติ → Budget Guard → ปฏิเสธ → Heartbeat
2. `Route Daily By Platform` แยกงานวิเคราะห์เป็น **Google** / **Meta** (เปิดได้ทั้งคู่ ใช้ `enable_google_ads`, `enable_meta`)
3. `Route Execute By Platform` แยกตอนยิงจริงหลัง Kill Switch: แถวบน Meta · แถวล่าง Google

แบ่งคอลัมน์เป็น 4 ส่วนจากซ้ายไปขวา แต่ละส่วนมีแถว Google และแถว Meta ตรงกัน:
**1️⃣ ดึงข้อมูล** (ฟ้า ไม่มี AI) → **2️⃣ วิเคราะห์** (ฟ้า = กฎ/KPI, ม่วง = AI) → **3️⃣ ตรวจ + ส่งการ์ด** (ส้ม) → **4️⃣ อนุมัติ → ยิงจริง** (แดง)
แถวรับการอนุมัติและ Budget Guard อยู่ระดับเดียวกับ Kill Switch เส้นจึงวิ่งตรงเข้าโซนแดง · ผลลัพธ์ของ Google รวมผ่าน `Google Outcome` (NoOp) แบบเดียวกับ `Meta Outcome` เพื่อไม่ให้เส้นไขว้

## ทำงานยังไง

| แถวบนผัง | ทำอะไร | AI | เขียน Meta |
|---|---|---|---|
| 🟦 Meta sync (06:00 ทุกวัน) | ดึง campaigns, ad sets, insights รายวัน 30 วัน → ส่ง `/ingest/meta/adsets` → `/ingest/complete` | ไม่มี | ไม่ |
| 🟦 Meta Build Candidates | ทุก `meta_cycle_days` วัน (หรือ `analysis.force`) คิด KPI ช่วง D-9..D-3 เทียบ 7 วันก่อนหน้า แล้วคัดรายการด้วยกฎ | ไม่มี | ไม่ |
| 🟪 Meta Optimization Agent | เลือกจากรายการที่คัดแล้ว อ้างด้วย `candidate_id` เขียนเหตุผล | มี | ไม่ |
| 🟧 Meta Validate → validate_only → การ์ด | โค้ดเติมตัวเลขจากรายการเอง ส่ง `execution_options: ["validate_only"]` ให้ Meta ตรวจ แล้วสร้างการ์ด | ไม่มี | ไม่ (validate_only) |
| 🟥 แถวบนในโซนแดง | หลัง Claim + Kill Switch: อ่านค่าจริง → เทียบ before → `Apply Meta Change` → อ่านกลับ → audit + `/result` | ไม่มี | **ใช่ จุดเดียว** |

กฎที่โค้ดใช้คัดรายการ (ตั้งค่าใน `Workflow Config`):
- **ห้ามแตะ:** ad set ที่ `learning_stage_info.status = LEARNING`, อายุไม่ถึง `meta_min_age_days`, หรือแก้ครั้งใหญ่ (`last_sig_edited_ts`) ภายในช่วงวิเคราะห์ · งบแคมเปญ (CBO) ห้ามแตะถ้ามี ad set ข้างในที่ห้ามแตะ
- **หยุด ad set:** ใช้ไป ≥ `meta_pause_min_spend` แต่ผลลัพธ์ 0 และแคมเปญยังเหลือ ad set ที่เปิดอีกอย่างน้อย 1 ตัว
- **เพิ่มงบ:** ผลลัพธ์ ≥ `meta_min_results` และ (ถ้าตั้ง `meta_target_cpa` > 0) CPA ≤ 80% ของเป้า ไม่งั้นใช้ ROAS ≥ `target_roas`
- **ลดงบ:** ใช้ไป ≥ `meta_pause_min_spend` และ CPA > 150% ของเป้า หรือ ROAS < ครึ่งหนึ่งของ `target_roas`
- ปรับงบทีละ `meta_budget_step_pct`% (ค่าเริ่มต้น 20 ต่ำกว่าเพดานรวม `max_budget_change_pct` 30 เพราะ Meta อาจกลับเข้า Learning ถ้าเปลี่ยนงบมาก)
- การ์ดไม่เกิน `meta_max_cards_per_run` ใบต่อรอบ · Meta ไม่มีโหมด auto ทุกใบต้องให้คนกดอนุมัติ

## ⚠️ ต่างจากกฎเหล็กใน CLAUDE.md ข้อ 2

กฎเดิมบอกว่า "มีจุดเดียวที่เขียนได้" คือ node เขียน Google Ads v5 มี node เขียนจุดที่สองคือ `Apply Meta Change` เพราะ HTTP Request node หนึ่งตัวผูก credential ได้แบบเดียว (Google OAuth กับ Meta token แยกกัน) ชดเชยด้วย:
- ทั้งสอง node อยู่ในโซนแดง หลัง `Claim Proposal` และ `Kill Switch Off?` ตัวเดียวกัน
- `Meta Check Current Value` ยอมให้ body เป็น `{ daily_budget }` หรือ `{ status: "PAUSED" }` เท่านั้น ห้าม DELETED/ARCHIVED และตรวจว่า object อยู่ในบัญชีที่ตั้งไว้
- `tests/check_v5.js` ตรวจว่าไม่มีเส้นจาก AI เข้าโซนแดง และ POST ไป Graph API มีแค่ `Apply Meta Change` กับ `Validate With Meta` (validate_only)

ต้องให้เจ้าของโปรเจกต์ตัดสินว่าจะแก้ข้อความกฎข้อ 2 ใน CLAUDE.md เป็น "จุดเดียวต่อแพลตฟอร์ม" หรือไม่

## ตั้งค่าก่อนใช้

1. **Meta:** สร้าง System User ใน Business Manager ให้สิทธิ์บัญชีโฆษณา ออก token ที่มี `ads_read` และ `ads_management` (ช่วงทดสอบใช้บัญชีโฆษณาทดสอบหรือบัญชีที่ได้รับอนุญาตเท่านั้น ตามกฎเหล็กข้อ 9)
2. **n8n credential:** สร้าง `Facebook Graph API` ใส่ token แล้วผูกกับทุก node ที่ URL เป็น `graph.facebook.com` (7 node: Meta Fetch ×3, Validate With Meta, Meta Read Current Value, Apply Meta Change, Meta Read Back Value) ถ้าเลือก credential ชนิดนี้ใน HTTP Request ไม่ได้ ให้ใช้ Header Auth `Authorization: Bearer <token>` แทน
3. **Workflow Config:** ใส่ `meta_ad_account_id` (มีหรือไม่มี `act_` ก็ได้) ตรวจ `meta_api_version` ให้เป็นเวอร์ชันที่ Meta ยังรองรับ แล้วตั้ง `enable_meta = true` (ค่าเริ่มต้นปิด)
4. **action ที่นับเป็นผลลัพธ์:** ค่าเริ่มต้น `purchase,lead,onsite_conversion.messaging_conversation_started_7d` ระวังนับซ้ำถ้าใส่ทั้ง `purchase` และ `offsite_conversion.fb_pixel_purchase` ให้ดูชื่อ action จริงใน insights ของบัญชีก่อน
5. **Smartboss:** ต้องเปิด endpoint และชนิดคำขอตาม [meta-ads-api-contract.md](meta-ads-api-contract.md)
6. **Webhook:** path ใหม่ `smartboss-ads-agent-v5` อย่าเปิด v4 กับ v5 พร้อมกันกับ Smartboss เดียวกัน

## ต้องลองกับของจริงหลัง import (ยังไม่ได้ทดสอบ)

- [ ] การแบ่งหน้าของ HTTP Request (`after` cursor) ทำงานกับ Graph API และได้ 1 item ต่อหน้า
- [ ] field expansion `campaign{id,adsets.limit(100){status}}` ใน `Meta Read Current Value` ใช้ได้ ถ้าไม่ได้ การหยุด ad set จะได้ stale ทุกครั้ง (ปลอดภัย แต่ใช้งานไม่ได้)
- [ ] `execution_options: ["validate_only"]` ตอบสำเร็จสำหรับการเปลี่ยนงบและการหยุด
- [ ] `learning_stage_info` มีครบทุก ad set ที่เปิดอยู่
- [ ] `meta_currency_offset` ของบัญชีเป็น 100 จริง (THB)
- [ ] ไล่ DoD ข้อ 1–4 ซ้ำกับ Meta: ได้การ์ด → กดอนุมัติ → ค่าใน Meta เปลี่ยน → บอทตอบ · ปฏิเสธ/หมดอายุ/kill switch ไม่มีอะไรเปลี่ยน · แก้งบใน Ads Manager ก่อนกด → stale

## ยังไม่ได้ทำใน v5

- แชท "สรุปยอด Meta" (รอ Smartboss ให้ `/report` คืน Meta)
- Budget Guard รายชั่วโมงของ Meta
- Manager Agent ตรวจข้อเสนอ Meta (ตอนนี้ใช้กฎในโค้ด + คนอนุมัติทุกใบแทน)
- TikTok Ads
