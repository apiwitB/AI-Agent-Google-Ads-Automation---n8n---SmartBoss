# v7: Google Ads อย่างเดียว + Smartboss mock

ไฟล์: `workflows/smartboss-ads-agent-v7.json` (128 node) · สร้างด้วย `node scripts/build_v7.js` (อ่าน v6 + ไฟล์ 2platform ไม่แก้ทั้งสองไฟล์) · ทดสอบ `node tests/check_v7.js`
สถานะ: เทสต์ offline ผ่าน 13 ข้อ (รวมชุดตรวจกฎ Google ของ v4 ทั้งชุด และส่งการ์ดจริงเข้า mock) **ยังไม่ได้ import เข้า n8n และยังไม่ได้รันกับ Google / OpenAI จริง**

## มาจากไหน

| ส่วน | มาจาก | ทำอะไร |
|---|---|---|
| 0️⃣ Sync + วิเคราะห์ทุกวัน (แถวบนสุด) | **Step 1 ในไฟล์ 2platform** (ส่วนที่ใช้งานได้จริงกับบัญชีแล้ว) | sync 4 ระดับ → `/ingest/*` → `/report` → วิเคราะห์ด้วยกฎ → AI Recommend → `/analyses` |
| 1️⃣–3️⃣ รอบเสนอปรับทุก 7 วัน | v6 (Google) | KPI + คัดคีย์เวิร์ด/คำค้นด้วยกฎ → Analysis → Optimization → Manager → validateOnly → การ์ด |
| 4️⃣ อนุมัติ → ยิงจริง | v6 (Google) | webhook (HMAC) → Claim → Kill Switch → อ่านค่าจริง → เทียบ → `Apply Change` → อ่านยืนยัน → `/result` |
| Budget Guard, Heartbeat, ปฏิเสธ | v6 | เหมือนเดิม |

## เปลี่ยนอะไรจาก v6

1. **ตัด Meta / TikTok** ทั้งหมด (node, sticky, config) และตัวแยกแพลตฟอร์ม `Route Daily By Platform`, `Route Execute By Platform`
2. **ใส่แถว Step 1** แทน `Send Rows To Smartboss` / `Mark Sync Complete` ของ v6 (v6 ส่งแค่แถวแคมเปญ Step 1 ส่งครบทุกระดับ) · `Pipeline Config` เปลี่ยนชื่อเป็น `Sync Settings` และอ่าน `customer_id`, URL, เวอร์ชัน API จาก `Workflow Config`
3. **credential Google Ads เปลี่ยนเป็น Service Account (googleApi)** ตัวเดียวกับที่ 2platform ใช้อ่านบัญชีได้จริง (v6 ใช้ `googleAdsOAuth2Api` ที่ยังไม่เคยตั้ง) และผูก Header Auth ของ Smartboss ตัวเดิม
4. **ค่าเริ่มต้นชี้ mock** `http://smartboss-mock:8080` · webhook path `smartboss-ads-agent-v7` · ปิด GA4 / Search Console / GTM (`enable_*` = false) เพราะยังไม่มี property และ credential
5. **เอา temperature ออกจากโมเดล OpenAI ทุกตัว** (`gpt-6.1-sol` ตอบ 400 ถ้าตั้งค่าอื่นนอกจากค่าเริ่มต้น)
6. **ตัดทางปรับเองของ AI** (`Once Per Change Per Day`, `Prepare Auto Change`, `auto_apply_types`) v6 มีเส้นจาก Manager → `Apply Change` โดยไม่ผ่านคน (ปิดอยู่แต่เส้นยังอยู่) ซึ่งขัดกฎเหล็กข้อ 1–2 · v7 ทุกข้อเสนอจาก AI ต้องเป็นการ์ด
7. **`execute_mode = validate_only` เป็นค่าเริ่มต้น** กดอนุมัติแล้วส่ง `validateOnly: true` ให้ Google แค่ตรวจ แล้วรายงานกลับเป็น `failed` พร้อมข้อความ "ทดสอบเท่านั้น" (ไม่รายงานสำเร็จปลอม) · จะแก้จริงต้องตั้ง `live` **และ** ใส่เลขบัญชีใน `allowed_customer_ids` (กฎเหล็กข้อ 9)
8. เพิ่ม `Manual Run` สำหรับกดทดสอบ (เข้าเส้น daily)

## ต้องทำก่อนรัน (ใน n8n / mock)

- [ ] สร้าง Data Table **`ads_agent_audit_log`** คอลัมน์: `event`, `source`, `proposal_id`, `campaign_id`, `campaign_name`, `before_amount` (number), `after_amount` (number), `confidence` (number), `decided_by`, `status`, `note`
- [ ] `Workflow Config` → `customer_id` (ว่างไว้ในไฟล์ ถ้าใช้บัญชีจริงให้ใช้แค่อ่าน และคง `validate_only`)
- [ ] ผูก credential **OpenAI** ที่ node โมเดลทุกตัว และยืนยันว่า key ใช้ **`gpt-6-astra`** (Manager) และ **`gpt-6-luna`** (Chat Summary) ได้ (ยืนยันแล้วแค่ `gpt-6.1-sol`)
- [ ] n8n env: `SMARTBOSS_WEBHOOK_SECRET` (ตัวเดียวกับ mock) และ `NODE_FUNCTION_ALLOW_BUILTIN=crypto`
- [ ] mock → ตั้งค่า: Webhook URL `http://n8n:5678/webhook/smartboss-ads-agent-v7` (ยังไม่ publish ใช้ `/webhook-test/...`) · เพิ่มสมาชิกกลุ่ม · ตั้ง `goal.target_cpa`
- [ ] ถ้าจะทดสอบแก้จริง: Service Account ต้องมีสิทธิ์ **Standard** ขึ้นไปในบัญชี Google Ads (อ่านได้ ≠ เขียนได้) และใช้บัญชีทดสอบเท่านั้น
- [ ] ปิด workflow v6 / Main ที่ใช้ webhook หรือ schedule เดียวกัน

## ต้องปรับต่อ (ตรรกะ ยังไม่ได้ทำ)

| เรื่อง | ทำไม | ข้อเสนอ |
|---|---|---|
| **กฎของ v6 ยึด ROAS แต่บัญชีนี้ใช้ CPA** | บัญชีไม่ได้ตั้ง conversion value (ROAS = 0) แต่ `Build Keyword Candidates` แบ่ง "คุ้ม/ไม่คุ้ม" ด้วย `target_roas` = 4 และกฎงบเดือนดู ROAS → ทุกคำจะเป็น "ไม่คุ้ม" และห้ามเพิ่มงบ | เพิ่มโหมด CPA (`primary_kpi` แบบ Step 1 + `target_cpa`) |
| **เกณฑ์คัดสูงเกินขนาดบัญชี** | `kw_min_cost` / `st_min_cost` = ฿1,000 แต่คำที่เสียเงินมากสุดของบัญชีนี้ราว ฿96–106 ต่อ 30 วัน → จะไม่มีการ์ดหยุดคีย์เวิร์ด/คำเชิงลบเลย | ตั้งตามขนาดบัญชี หรือคิดจาก CPA บัญชี (เช่น spend ≥ 2 × CPA) |
| **`brand_terms` เป็นของลูกค้าอื่น** | ค่าเดิม "ซีบรีซ,seabreeze" | ใส่ชื่อแบรนด์ของบัญชีนี้ |
| **อ่าน Google ซ้ำ 2 รอบ** | แถว 0️⃣ ดึง 60 วันทุกวัน และรอบ 7 วันดึงเองอีก | ให้รอบ 7 วันอ่านจาก `/report` ของ Smartboss แทน |
| **AI วิเคราะห์ซ้ำ 2 ตัว** | AI Recommend (ทั้งบัญชี) กับ Analysis Agent (รายแคมเปญ) ทำงานคล้ายกัน | ส่งผลจาก `/analyses` ให้ Optimization Agent แล้วเลิกใช้ Analysis Agent (ลดค่า AI) |
| **ตัวนับรอบ 7 วัน** | `Cycle Due?` เก็บวันที่ใน static data ซึ่ง n8n บันทึกเฉพาะตอน workflow ทำงานจริง (ไม่บันทึกตอนกดรันเอง) | ตอนทดสอบด้วย Manual Run จะถือว่าถึงรอบทุกครั้ง |
| **ป้ายใต้ node** | มีเฉพาะแถว 0️⃣ | เพิ่มให้ node ของ v6 ถ้าต้องการ |
| Budget Guard ทางลดงบเอง (`guard_auto_apply`) | ไม่ใช่ AI แต่แก้ Ads โดยไม่มีคนอนุมัติถ้าเปิด | คงปิดไว้ (`monthly_budget` = 0 ปิดทั้ง Guard) |
