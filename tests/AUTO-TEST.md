# Auto test (โหมด MOCK) — วิธีรันซ้ำ

> **ชุดเก่า (v2/v3):** mock ในไฟล์นี้คือ workflow `Smartboss Ads - Mock API (debug)` + `tests/mock/*.js` ใช้กับ auto test ของ v2/v3 เท่านั้น งานใหม่ (Main, Step 1, v6, เดโม) ใช้ [smartboss-mock/](../smartboss-mock/README.md) แทน

ทดสอบ workflow `Nk4HLrDdbDySfY9Z` ตาม `tests/scenarios.json` (13 scenario) โดยไม่แตะ Google Ads / SmartBoss จริง (v3: ดูหัวข้อท้ายไฟล์)
เครื่องมือ: n8n MCP (`mcp__28e26072-...__*`, ต้องโหลดผ่าน ToolSearch ก่อน) + Python

## ขั้นตอนต่อ 1 scenario (รันทีละอัน ตามลำดับ ห้ามขนาน)

1. ตั้ง mock scenario: `update_workflow` op
   `{"type":"setNodeParameter","nodeName":"Workflow Config","path":"/assignments/assignments/13/value","value":"<mock_scenario>"}`
   (versionName เช่น `Auto-test: <id>`) แก้ค่านี้ค่าเดียว ห้ามแตะ `debug_mode` / credential / ห้าม publish
2. จดเวลาเริ่ม (UTC) แล้วสั่งรัน `execute_workflow` (`executionMode: "manual"`)
   - `kind: daily` -> `triggerNodeName: "Daily 06:00"` ไม่มี inputs
   - `kind: webhook` -> `triggerNodeName: "Smartboss Webhook"`, `inputs` = ผลลัพธ์ของ
     `python tests/make_webhook.py <scenario_id>` (สร้าง body + header + ลายเซ็น HMAC ให้ อ่าน secret จาก `D:\n8n\.env` ไม่พิมพ์ออกมา)
     ต้องยิงภายใน 5 นาทีหลังสร้างลายเซ็น
3. poll `get_workflow_execution` (ไม่ต้อง includeData) จนสถานะไม่ใช่ running (1-3 วินาที)
4. จด execution id ไว้ ยังไม่ต้องดึงข้อมูล (ดึงทีเดียวตอนจบจากฐานข้อมูล n8n ดูหัวข้อ "ตอนจบ")
5. audit rows: `get_data_table_rows` ตาราง `sPRBeIFeD9Rrb3Ig` โปรเจกต์ `UxEsYMPQPPdryIyA`
   หมายเหตุ: filter `createdAt gte` ผ่าน MCP คืน 0 แถวเสมอ (พบตอนรันครั้งแรก) ให้ดึงแบบ `sortBy createdAt:desc` แล้วบันทึกเป็น
   `tests/results/raw/audit_all.json` (`{"rows":[...]}`) `extract.py` จะจับคู่แถวกับ execution ตามช่วงเวลา start-stop เอง
   (หรือวางไฟล์ `<id>.audit.json` ต่อ scenario เพื่อกำหนดเอง)

## ตอนจบ

- ตั้ง mock scenario กลับเป็น `auto` (op เดียวกับข้อ 1)
- ดึงข้อมูลดิบจริงของทุก execution จากสำเนาฐานข้อมูล n8n (ไม่ต้องคัดลอกจาก output ของ tool):
  ```powershell
  mkdir $env:TEMP\n8ndb -Force
  docker cp n8n:/home/node/.n8n/database.sqlite $env:TEMP\n8ndb\
  docker cp n8n:/home/node/.n8n/database.sqlite-wal $env:TEMP\n8ndb\
  docker cp n8n:/home/node/.n8n/database.sqlite-shm $env:TEMP\n8ndb\
  python tests/dump_from_db.py $env:TEMP\n8ndb\database.sqlite auto=<id> human=<id> stale=<id> ...
  Remove-Item -Recurse $env:TEMP\n8ndb
  ```
  ลบสำเนาทิ้งทุกครั้ง เพราะมี credential (เข้ารหัส) อยู่ในไฟล์ และห้ามชี้สคริปต์ไปที่ไฟล์จริงใน container
- `python tests/extract.py` -> สร้าง `tests/results/results.json` (13 scenario, ตรวจ assertion ตาม `assertion_types`, สรุป pass/fail) รันซ้ำได้ ไม่ต้องเรียก n8n

## หมายเหตุ

- รอบล่าสุด (mock data v2 หลายแคมเปญ, Display 900005 = 18 conversions): auto=653 human=674 stale=692 revise=710 nodata=625 approve=630 approve_edit=636 approve_stale=642 claim_409=646 reject=648 ping=649 forged=650 old=651 (ผ่านครบ 13/13) ดึงดิบจาก DB ด้วย `dump_from_db.py` และ `audit_all.json` สร้างจากตาราง `data_table_user_sPRBeIFeD9Rrb3Ig` ในสำเนา DB (ตัวกรอง createdAt ผ่าน MCP ใช้ไม่ได้) เฉพาะแถวที่ตกในช่วงเวลาของ execution (id 26-33)
- ประเภท assertion ที่เพิ่ม: `eq` รับ `where` ({field: value}) เลือก item แรกที่ตรงทุก field (ใช้ `{"campaign_id":"900001"}` กับ Compute KPI เพราะตอนนี้มี 5 item) · `items` นับจำนวน item ทุก output ของ run (`run` default 0, ใส่ `branch` เพื่อนับเฉพาะ output นั้น)
- รอบแรก (execution 409-489): ไฟล์ raw ทั้ง 13 ไฟล์ดึงจากฐานข้อมูล n8n ด้วย `tests/dump_from_db.py` แล้ว (ตรงกับ execution จริงทุกตัว)
- สร้างรายงาน: `python tests/report/build_report.py` -> `tests/report/ads-agent-v2-test-report.html`

## v3 (Budget + Keyword) — `tests/scenarios-v3.json` (19 scenario)

ขั้นตอนเหมือน v2 ทุกข้อ ต่างกันที่:

- workflow: ใส่ id ของ v3 แทน `V3_WORKFLOW_ID` ใน `tests/scenarios-v3.json` (ฟิลด์ `workflow_id`) · webhook path `smartboss-ads-agent-v3` · v3 ยังไม่ publish ใช้ `execute_workflow` แบบ manual เหมือนเดิม
- ตั้ง mock scenario ที่ `Workflow Config` index 13 (`/assignments/assignments/13/value`) เหมือนเดิม ค่าใหม่ `kw_auto`, `kw_human`, `kw_stale`, `kw_undo` (field config ใหม่ของ v3 ต่อท้ายหลัง index 13 จึงไม่ขยับ)
- webhook: `python -I tests/make_webhook.py <scenario_id> --spec tests/scenarios-v3.json` (scenario อ่านฟิลด์ `type` ได้: `pause_keyword` / `add_negative_keywords` / `enable_keyword`, default `set_campaign_budget`; ฟิลด์ `data_extra` (object) ถูก merge เข้า `data`)
- raw dir: `tests/results/v3/raw/<id>.json` (+ `audit_all.json`) · ผลลัพธ์: `tests/results/v3/results.json`
  ```powershell
  python -I tests/extract.py --spec tests/scenarios-v3.json --raw tests/results/v3/raw --out tests/results/v3/results.json
  ```
  `dump_from_db.py` เขียนลง `tests/results/raw/` เสมอ: ถ้ารัน v3 ให้ย้ายไฟล์ที่ได้ไป `tests/results/v3/raw/` ทันที (อย่าให้ทับ raw ของ v2)
- ลำดับ: v2 regression (13) -> v3 regression (13 ตัวแรก) -> keyword scenarios (kw_auto, kw_human, kw_stale, kw_approve, neg_approve_edit, kw_undo)
- **ห้ามรัน v2 กับ v3 พร้อมกัน** (mock workflow `wiF7S9j0QUFGkJgx` และ state ในนั้นใช้ร่วมกัน) และห้าม publish ทั้งสองตัว
- ตอนจบ: ตั้ง `mock_scenario` กลับเป็น `auto` **ทั้งใน v2 และ v3**
- assertion เพิ่ม: `where` ใช้ dotted path ได้ (เช่น `{"received.type":"pause_keyword"}`) เมื่อ item ไม่มี field ชื่อนั้นที่ระดับบนสุด · scenario daily ของ v2 ทั้ง 5 มีเช็คเพิ่มว่า `Build Keyword Candidates` ออก 0 item และ `Keyword Agent` ไม่ทำงาน
- proposal id ของ mock claim (ต้องมี `KW-`, `NEG-`, `KWUNDO` ตามที่ mock/smartboss.js จับ): `MOCK-P-KW-0010`, `MOCK-P-NEG-EDIT-0011`, `MOCK-P-KWUNDO-0012`
- **merged lane (2026-11-25, `docs/ads-agent-v3-merge-contract.md`)**: v3 รวมเลนงบกับเลนคีย์เวิร์ดเป็นเลน AI เดียว (92 node: Analysis Agent, Optimization Agent, Manager Agent, Chat Summary) ชื่อ node ใน spec เปลี่ยนแล้ว: `Keyword Proposal Valid?`->`Proposal Valid?`, `Pass Keyword Rules?`->`Pass Business Rules?`, `Keyword Manager Agent`->`Manager Agent`, `Keyword Confidence ≥ 80%?`->`Confidence ≥ 80%?`, `Create Keyword Approval Card`->`Create Approval Card`, `Validate Keyword Proposals`/`Has Proposal?`/`Draft Proposal`->`Split And Validate Proposals` (ข้อเสนอทุกชนิดผ่านตัวนี้, 1 item ต่อข้อเสนอ) · `Keyword Agent` ถูกลบ: 5 scenario v2 เช็ค `Attach Keyword Candidates` (5 item, nodata = 1) และ `budget_eligible` = true แทน · scenario `kw_*` เช็ค `Optimization Agent` 4 item, `Split And Validate Proposals` 2 item, `Analysis Agent` `output.keyword_findings.0.metric` = `pause_candidate`, `Manager Agent` 1 run/2 item (kw_auto: `Prepare Auto Change` 2 item, `Chat Summary` ไม่ทำงาน · kw_human: `Chat Summary` 2 item) · `revise` เช็ค `Split And Validate Proposals` 2 run · ต้องรัน mock ที่รองรับโหมด `(โหมดรวม)` (tests/mock/openai.js) ก่อน
- assertion ของ 6 scenario ใหม่เป็นร่างจาก spec ข้อ 4-5 (spec ข้อ 8 ไม่ได้ระบุ assertion) ยังไม่เคยรันกับ v3 จริง ให้ปรับถ้า field/ชนิดข้อมูลไม่ตรง (เช่น `campaign_id`, `criterion_id` เป็น string)

### ผลรอบแรก v3 (2026-11-25)
- v2 13/13 ผ่าน (exec 1112–1220) · v3 18/19 ผ่าน (exec 1221–1423)
- `kw_auto` (1340) ไม่ผ่านเพราะ mock เก็บสถานะคีย์เวิร์ดด้วย resourceName เต็ม แต่โหมด mock `customer_id` ว่าง (`customers//...`) อ่านกลับไม่เจอ แก้ `gads.js` ให้ใช้แค่ `adGroupId~criterionId` เป็น key แล้ว publish mock ใหม่ รันซ้ำ exec 1429: Result: Applied 2 รายการ applied, Offer Undo Card ส่ง enable_keyword (ยังไม่ได้ dump raw ใหม่ลง tests/results/v3)

### ผลหลังรวมเป็นสาย AI เดียว (2026-11-25)
- v2 13/13 (exec 1482–1590) · v3 merged 19/19 (exec 1591–1802) ไม่มีการแก้ assertion
- กลุ่มบนผัง "3 · กฎธุรกิจ + แยกทางด้วยคะแนน" ถูก n8n ลบตอน update_workflow ครั้งแรก (มีทางเข้า 2 ทาง) เป็นแค่การจัดกลุ่มบนผัง ไม่กระทบการทำงาน
