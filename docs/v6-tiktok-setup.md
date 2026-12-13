# v6: เพิ่ม TikTok Ads (ระดับเดียวกับ Meta ใน v5)

`workflows/smartboss-ads-agent-v6.json` สร้างด้วย `node scripts/build_v6.js` (อ่าน v5 แล้วเขียน v6 ไม่แก้ v5) ส่วน TikTok อยู่ใน `scripts/v6_tiktok.js`
ตรวจแบบ offline: `node tests/check_v6_tiktok.js` และ `node tests/check_v6_tiktok_ai.js` (ผ่าน 2026-12-07) · ขั้น AI เพิ่มเติม (Analysis / Manager / Chat Summary) อยู่ใน `scripts/v6_tiktok_ai.js` **ยังไม่ได้ import เข้า n8n และยังไม่ได้ยิง TikTok API จริง**

## ทำงานยังไง

| แถวบนผัง | ทำอะไร | AI | เขียน TikTok |
|---|---|---|---|
| 🟦 TikTok sync (06:00 ทุกวัน) | `campaign/get/` → `adgroup/get/` → `report/integrated/get/` (BASIC, AUCTION_ADGROUP, รายวัน 30 วัน) → `/ingest/tiktok/adgroups` → `/ingest/complete` | ไม่มี | ไม่ |
| 🟦 TikTok Build Candidates | ทุก `tiktok_cycle_days` วัน (หรือ `analysis.force`) คิด KPI ช่วง D-9..D-3 เทียบ 7 วันก่อนหน้า แล้วคัดด้วยกฎ | ไม่มี | ไม่ |
| 🟪 TikTok Analysis Agent | (ผ่าน `TikTok Enough Data?`) อ่าน KPI บัญชี/แคมเปญ/ad group แล้วเขียน findings เป็น JSON ไม่เสนออะไร | มี | ไม่ |
| 🟪 TikTok Optimization Agent | เลือกจากรายการที่คัดแล้ว อ้างด้วย `candidate_id` เขียนเหตุผล (เห็นผลวิเคราะห์ประกอบ) | มี | ไม่ |
| 🟪 TikTok Manager Agent | ตรวจข้อเสนอที่ผ่านโค้ด: อนุมัติ / ตีกลับ / ปฏิเสธ (ไม่แก้ตัวเลข) | มี | ไม่ |
| 🟧 Validate → Manager → อ่านค่าจริง → Chat Summary → การ์ด | โค้ดเติมตัวเลขจากรายการเอง → Manager → **GET** ค่าจริงจาก TikTok → เช็คด้วยกฎเดียวกับโซนแดง → AI เขียนข้อความการ์ด 3 บรรทัด → การ์ด | มี (Manager, Chat Summary) | ไม่ (อ่านอย่างเดียว) |
| 🟥 แถวล่างสุดในโซนแดง | หลัง Claim + Kill Switch: อ่านค่าจริง → เทียบ before → `Apply TikTok Change` → อ่านกลับ → audit + `/result` | ไม่มี | **ใช่ จุดเดียว** |

เส้นทาง: `Route Daily By Platform` มี output ที่ 3 `tiktok` (เปิดเมื่อ `enable_tiktok = true` และ `tiktok_advertiser_id` ไม่ว่าง) · `Prepare Approved Change` ตั้ง `platform = tiktok` เมื่อ `type` ขึ้นต้นด้วย `tiktok_` · `Route Execute By Platform` มี output ที่ 3 `tiktok` (Google ยังเป็น output 1 เหมือน v5)

กฎที่โค้ดใช้คัดรายการ (ตั้งค่าใน `Workflow Config`):
- **ห้ามแตะ:** ad group ที่อายุไม่ถึง `tiktok_min_age_days`, แก้ไขภายในช่วงวิเคราะห์ (`modify_time` ≥ วันเริ่มช่วง), อายุ < 30 วันและผลลัพธ์ใน 30 วัน < `tiktok_learning_conversions` (50) หรือเป็น Smart+ · งบแคมเปญห้ามแตะถ้ามี ad group ข้างในที่ห้ามแตะ
- **นับว่าเปิดอยู่:** `operation_status = ENABLE` และ `secondary_status` เป็น `ADGROUP_STATUS_DELIVERY_OK` / `BUDGET_EXCEED` / `CAMPAIGN_EXCEED` และแคมเปญ `ENABLE`
- **หยุด ad group:** ใช้ไป ≥ `tiktok_pause_min_spend` ผลลัพธ์ 0 และแคมเปญยังมี ad group อื่นเปิดอยู่
- **เพิ่ม/ลดงบ:** เหมือน Meta (`tiktok_target_cpa` > 0 ใช้ CPA ไม่งั้นใช้ ROAS เทียบ `target_roas`) · เฉพาะ `budget_mode = BUDGET_MODE_DAY` · ทีละ `tiktok_budget_step_pct`% (ค่าเริ่มต้น 20 โค้ดตัดไม่ให้เกิน 30 เสมอ)
- การ์ดไม่เกิน `tiktok_max_cards_per_run` ใบต่อรอบ · ไม่มีโหมด auto ทุกใบต้องให้คนกดอนุมัติ

## ขั้น AI ของ TikTok (เท่ากับ Google, `scripts/v6_tiktok_ai.js`)

```
TikTok Build Candidates → TikTok Enough Data? ─true→ TikTok Analysis Agent → TikTok Optimization Agent → TikTok Validate Proposals → TikTok Proposal Valid?
                            (false: ไม่เรียก AI)                                   ▲                                             ├false→ Log TikTok Invalid Proposal
                                                                                    │ send_back                                   └true→ TikTok Manager Agent → Attach TikTok Review → TikTok Review Decision
                                                                                    └──────────────────────────────────────────────────────────────────────────────────────────────┤
   pass → TikTok Read Live Before Card → TikTok Check Live Before Card → TikTok Still Valid Before Card? ─true→ TikTok Chat Summary → Create TikTok Approval Card       reject → Log TikTok Manager Rejected
```

1. **Analysis** (`TikTok Analysis Agent`, `gpt-6.1-sol` + `TikTok Analysis JSON Schema` + `JSON Fixer (TikTok Analysis)`): `TikTok Enough Data?` ข้าม AI (ไม่เสียโทเคน) ถ้าไม่มี candidate, ไม่มียอดใช้จ่าย หรือวันที่ใช้งบน้อยกว่า `tiktok_analysis_min_days` · input คือ KPI ที่ `TikTok Build Candidates` คิดไว้แล้ว (ภาพรวมบัญชีช่วงนี้/ก่อนหน้า, `campaigns_kpi`, `adgroups_kpi` 30 อันดับ, candidates, รายการห้ามแตะพร้อมเหตุผล) · ตอบ `summary` + `findings` (ตัวเลขจากข้อมูลเท่านั้น ไม่มีข้อเสนอ) · `TikTok Optimization Agent` อ่านผลด้วย `$('TikTok Analysis Agent').first()` และอ่านบัญชี/candidates จาก `TikTok Build Candidates` ตรง ๆ จึงยังใช้ได้ในรอบตีกลับ
2. **Manager** (`TikTok Manager Agent`, `gpt-6-astra`) แบบเดียวกับ Meta (docs/v6-meta-manager.md): approve / revise (ตีกลับไม่เกิน `tiktok_manager_max_revisions` รอบ นับด้วย `$runIndex` เกินแล้ว = reject) / reject → `Log TikTok Manager Rejected` (event `tiktok_manager_rejected`) · `Attach TikTok Review` เช็คแบบตายตัวที่ทำให้เข้มขึ้นอย่างเดียว: ชนิดคำขอต้องเป็น tiktok_* 3 แบบ, ปรับงบไม่เกิน `min(tiktok_budget_step_pct, max_budget_change_pct, 30)`, ข้อเสนอขัดกันในแคมเปญเดียวกัน, รีวิวผิดรูปแบบ = reject · Manager แก้ตัวเลขไม่ได้ · tool มีแค่ `get_past_proposals (TikTok)` (GET, `platform=tiktok`, `customer_id` = advertiser id) · **TikTok ไม่มี validate-only Manager จึงเป็นด่านหลักก่อนการ์ด** (บอกไว้ใน prompt)
3. **Chat Summary** (`TikTok Chat Summary`, chainLlm + `gpt-6-luna`): เขียนเหตุผล 3 บรรทัด บรรทัด 2 สร้างจากโค้ด (เช่น `งบรายวัน ad group "X" ฿1,000 → ฿1,200/วัน (+20%)` หรือ `หยุด ad group "X" (กลับมาเปิดได้)`) · การ์ดใช้ข้อความนี้เป็น `reason` เฉพาะเมื่อได้ 3 บรรทัดพอดี และ**แทนบรรทัด 2 ด้วยข้อความจากโค้ดเสมอ** ถ้า LLM ล้ม (`onError: continueRegularOutput`, retry 2 ครั้ง) หรือรูปแบบผิด ใช้ `reason` เดิม (Google ไม่มี fallback นี้)
- ไม่มี node AI ตัวไหนไปถึงโซนแดง (`Route Execute By Platform`, `Apply TikTok Change`, `Apply Meta Change`, `Apply Change`) test ตรวจ
- ที่แก้ใน node เดิม: `TikTok Build Candidates` ส่ง `account_totals_prev`, `campaigns_kpi`, `adgroups_kpi` เพิ่ม · `TikTok Validate Proposals` รวม output ทุก item (`$input.all()`) · `TikTok Check Live Before Card` อ่าน `$('Attach TikTok Review').item` แทน `$('TikTok Proposal Valid?').item` (มี agent + loop คั่น) · `Create TikTok Approval Card` อ่านข้อเสนอจาก `$('TikTok Check Live Before Card').item` (input ตอนนี้คือข้อความจาก Chat Summary)
- ผัง: x ของ Enough Data? / Analysis / Optimization / Manager / Attach ตรงกับ Google · Validate / Valid? ย้ายไป x ของ Meta (6960 / 7180) · Chat Summary **ไม่ได้อยู่ที่ x ของ Google (9380)** เพราะเส้น auto-apply ของ v4 (`Prepare Auto Change → Kill Switch Off?`) ผ่านแถว TikTok ที่ x≈9560 การ์ดจึงคงที่ 9440 และ node ก่อนหน้าเลื่อนซ้ายทีละ 220

| key ใหม่ | ค่าเริ่มต้น | ความหมาย |
|---|---|---|
| `tiktok_analysis_min_days` | 3 | จำนวนวันที่มีการใช้งบขั้นต่ำก่อนเรียก Analysis |
| `tiktok_manager_max_revisions` | 1 | ตีกลับให้ AI แก้ reason ได้กี่รอบ (0 = ไม่ตีกลับ) |

ยังไม่ได้ทดสอบ (หลัง import): `$('TikTok Proposal Valid?').all(0, $runIndex)` ได้ items ของรอบที่ถูกต้องในรอบ 2 · `$('Attach TikTok Review').item` / `$('TikTok Check Live Before Card').item` จับคู่ถูกเมื่อมีหลายใบ (โดยเฉพาะ item ที่ Chat Summary error แล้ว continue) · Smartboss รองรับ `platform=tiktok` ใน GET /proposals หรือไม่ · คุณภาพ prompt จริงกับ gpt-6.1-sol / gpt-6-astra / gpt-6-luna · บรรทัด 1 และ 3 ของ Chat Summary ยังเป็นตัวเลขที่ LLM เขียน (เหมือน Google) ไม่มีโค้ดตรวจ · เส้นตีกลับ (Decision → Optimization) บน canvas ไม่ทับ sub-node

## ⚠️ ต่างจากกฎเหล็กใน CLAUDE.md (ต้องให้เจ้าของโปรเจกต์ตัดสิน)

### 1. node เขียนจุดที่สาม (กฎข้อ 2 "มีจุดเดียวที่เขียนได้")
v5 มี `Apply Change` (Google) และ `Apply Meta Change` แล้ว v6 เพิ่ม `Apply TikTok Change` เป็นจุดที่สาม เพราะแต่ละแพลตฟอร์มใช้ credential คนละแบบ ชดเชยด้วย:
- อยู่ในโซนแดง หลัง `Claim Proposal` และ `Kill Switch Off?` ตัวเดียวกับ Google/Meta (`tests/check_v6_tiktok.js` ตรวจว่าตัดเส้น Kill Switch แล้วไปไม่ถึง)
- URL รับได้แค่ 3 path (`adgroup/update/`, `campaign/update/`, `adgroup/status/update/`) ถ้าไม่ตรงจะยิงไป `invalid-path/`
- `TikTok Check Current Value` ยอมให้ body เป็นงบรายวันหรือ `operation_status: DISABLE` ของ ad group เดียวเท่านั้น ห้าม `DELETE` · ตรวจ `advertiser_id` ตรงกับที่ตั้งไว้ · เปลี่ยนงบเกิน 30% = stale
- ไม่มีเส้นจาก AI ตัวไหน (TikTok/Meta) เข้าโซนแดง · มี POST ไป TikTok แค่ node เดียว (test ตรวจ)

ถ้าเจ้าของรับได้ ควรแก้ข้อความข้อ 2 เป็น "จุดเดียวต่อแพลตฟอร์ม"

### 2. TikTok ไม่มี validate-only (กฎข้อ 9 "ยิง validateOnly ก่อนส่งการ์ด")
TikTok API for Business ไม่มีโหมด validate-only / dry-run สำหรับ update (หาใน SDK ทางการและเอกสารแล้วไม่พบ เอกสารของบริษัทที่ทำ integration ก็บอกว่า TikTok ไม่มี dry run) **ไม่ได้ทำของปลอม** แทนด้วย:
- `TikTok Read Live Before Card` อ่านค่าจริง (GET อย่างเดียว) ก่อนการ์ด → `TikTok Check Live Before Card` เช็คด้วยฟังก์ชันเดียวกับโซนแดง (บัญชี, สถานะ, งบตรง, ad group สุดท้าย, ≤30%)
- ข้อจำกัด: ข้อผิดพลาดที่ TikTok ตรวจเฉพาะตอนเขียน (เช่น งบต่ำกว่าขั้นต่ำของสกุลเงิน, ad group อยู่ระหว่าง review) จะเห็นครั้งแรกตอนกดอนุมัติ → ได้ผล `failed` พร้อมข้อความจาก TikTok ไม่มีอะไรเปลี่ยน
- ทางเลือก: ทดสอบกับ TikTok Sandbox (`tiktok_api_base = https://sandbox-ads.tiktok.com/open_api` + token ของ sandbox) ก่อนใช้บัญชีจริง

### 3. ไม่มี field Learning phase (เทียบกับ Meta ที่มี `learning_stage_info`)
`adgroup/get/` v1.3 ไม่มี field บอกว่ากำลัง Learning ที่เรายืนยันได้ (`secondary_status` ไม่มีค่า LEARNING) จึงใช้ตัวแทน: อายุ, จำนวนผลลัพธ์ 30 วัน, `modify_time` ถ้าพบ field จริงภายหลังให้แก้ฟังก์ชัน `protect` ใน `TikTok Build Candidates`

### 4. ผังโซนแดง
ผู้ใช้อยากให้แถว TikTok อยู่ใต้แถว Meta ทุกส่วน ส่วน 1–3 ทำได้ แต่ในโซนแดงแถว TikTok อยู่ **ใต้แถว Google** เพราะ `Route Execute By Platform` ต้องให้ Google เป็น output 1 (test v4/v5) TikTok จึงเป็น output 2 ถ้าวางไว้กลางเส้นจะไขว้ · กล่อง Kill Switch block (`Log Kill Switch Block`, `Blocked After Claim?`, `Report Kill Switch Block`) ย้ายลงล่างสุดเพื่อไม่ให้เส้นไขว้

## ตั้งค่าก่อนใช้

1. **TikTok:** สร้าง app ใน TikTok API for Business ขอสิทธิ์ Ad Account Management + Reporting ให้เจ้าของบัญชีโฆษณาอนุญาต แล้วเอา long-term access token (ช่วงทดสอบใช้ Sandbox หรือบัญชีที่ได้รับอนุญาตเท่านั้น ตามกฎข้อ 9)
2. **n8n credential:** สร้าง **Header Auth** ชื่อ `TikTok Business API` · Name = `Access-Token` · Value = token · workflow อ้างชื่อนี้ใน 7 node (TikTok Fetch ×3, TikTok Read Live Before Card, TikTok Read Current Value, Apply TikTok Change, TikTok Read Back Value) ถ้า import แล้วไม่ผูกเอง ให้เลือกเองทีละ node **ระวังอย่าเลือก `Smartboss Ads API`** (จะส่ง token Smartboss ไป TikTok)
3. **Workflow Config:** `tiktok_advertiser_id` (ตัวเลขล้วน) · `tiktok_api_base` / `tiktok_api_version` · ตรวจ `tiktok_result_metric` / `tiktok_value_metric` ให้ตรงกับเป้าหมายบัญชี แล้วตั้ง `enable_tiktok = true` (ค่าเริ่มต้นปิด)
4. **Smartboss:** เปิด endpoint และชนิดคำขอตาม [tiktok-ads-api-contract.md](tiktok-ads-api-contract.md)
5. **Webhook:** path `smartboss-ads-agent-v6` อย่าเปิด v5 กับ v6 พร้อมกันกับ Smartboss เดียวกัน

## ความมั่นใจของ field / endpoint ที่ใช้

| สิ่งที่ใช้ | ความมั่นใจ | ที่มา / หมายเหตุ |
|---|---|---|
| `GET campaign/get/`, `adgroup/get/` + `advertiser_id`, `fields`, `filtering`, `page`, `page_size` | สูง | SDK ทางการ (AdgroupApi.md) |
| `POST adgroup/status/update/` `{advertiser_id, adgroup_ids, operation_status}` | สูง | SDK ทางการ (AdgroupStatusUpdateBody) |
| `POST adgroup/update/` `{advertiser_id, adgroup_id, budget}` | กลาง | SDK ทางการมี field นี้ แต่ไม่แน่ใจว่าส่งบาง field แล้ว field อื่นคงเดิม (partial update) **ต้องลองก่อน** มี `adgroup/budget/update/` ที่เป็น endpoint งบโดยเฉพาะในบาง SDK ถ้า partial update มีปัญหาให้เปลี่ยนไปใช้ตัวนั้น |
| `POST campaign/update/` `{advertiser_id, campaign_id, budget}` | สูง–กลาง | SDK ทางการ (CampaignUpdateBody) |
| `operation_status` ENABLE/DISABLE/DELETE/FROZEN, `secondary_status` ADGROUP_STATUS_* | สูง | enum ของ SDK ภาษา Go (bububa/tiktok-business) |
| `budget_mode` BUDGET_MODE_DAY / TOTAL / INFINITE, ad group ใต้ CBO คืน budget 0 | กลาง–สูง | คอมเมนต์ใน SDK Go |
| `budget_optimize_on`, `is_smart_performance_campaign`, `create_time`, `modify_time` (`YYYY-MM-DD HH:MM:SS`) | กลาง | SDK Go · timezone ของเวลา**สมมติเป็น UTC** |
| report: `dimensions ["adgroup_id","stat_time_day"]`, metric `spend, impressions, clicks, reach, frequency, conversion, campaign_id, campaign_name, adgroup_name` | กลาง | เอกสาร metric ภายนอก · ถ้า field ใดใช้ไม่ได้ TikTok ตอบ error ทั้ง request (sync = failed ปลอดภัย) |
| `total_complete_payment_rate` = มูลค่าการชำระเงิน | ต่ำ–กลาง | ชื่อแปลกแต่พบในรายการ metric · ต้องดูของจริง |
| เงินเป็นหน่วยสกุลบัญชี ไม่ใช่ micros | สูง | SDK ใช้ float |
| ทุก response HTTP 200 + `code` (0 = สำเร็จ) | สูง | รูปแบบมาตรฐานของ TikTok API |

## ต้องลองกับของจริงหลัง import (ยังไม่ได้ทดสอบ)

- [ ] credential `TikTok Business API` ผูกครบ 7 node และไม่มี node TikTok ใช้ credential Smartboss
- [ ] การแบ่งหน้า (`page` + `page_info.total_page`) ได้ 1 item ต่อหน้า และหยุดเมื่อ `code ≠ 0`
- [ ] `fields` ทุกตัวใน `campaign/get/` และ `adgroup/get/` ใช้ได้ (ถ้าตัวใดผิด TikTok ปฏิเสธทั้ง request)
- [ ] report ได้แถวรายวันจริง, `stat_time_day` 30 วันไม่เกินเพดาน, metric ผลลัพธ์/มูลค่าตรงกับ Ads Manager
- [ ] `filtering={"campaign_ids":[…]}` ใช้ได้กับทั้ง `campaign/get/` และ `adgroup/get/`
- [ ] `adgroup/update/` ที่ส่งแค่ `budget` **ไม่ล้าง field อื่น** (targeting, schedule, bid) ลองใน Sandbox ก่อนเท่านั้น
- [ ] `create_time` / `modify_time` เป็น UTC จริงไหม
- [ ] งบขั้นต่ำต่อวันของ THB: ลดงบ 20% แล้วต่ำกว่าขั้นต่ำ → ควรได้ `failed` พร้อมข้อความ ไม่เปลี่ยนอะไร
- [ ] ไล่ DoD ข้อ 1–4 ซ้ำกับ TikTok: ได้การ์ด → กดอนุมัติ → ค่าใน TikTok เปลี่ยน → บอทตอบ · ปฏิเสธ/หมดอายุ/kill switch ไม่มีอะไรเปลี่ยน · แก้งบใน TikTok Ads Manager ก่อนกด → stale
- [ ] ดูผังใน n8n ว่าเส้นไม่ไขว้จริง (test ตรวจแค่เส้นตรงโดยประมาณ)

## ยังไม่ได้ทำใน v6 (TikTok)

- แชท "สรุปยอด TikTok", Budget Guard รายชั่วโมงของ TikTok
- งบตลอดอายุ (`BUDGET_MODE_TOTAL`) และ Smart+ / GMV Max: ไม่เสนอปรับ
