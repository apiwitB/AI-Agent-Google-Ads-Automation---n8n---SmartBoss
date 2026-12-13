# เทสต่อหลัง Create Approval Card ด้วย Postman

> **ชุดเก่า (v2):** ถ้าใช้ [smartboss-mock/](../smartboss-mock/README.md) อยู่ ให้กดอนุมัติ/ปฏิเสธในหน้าเว็บ http://localhost:8090 แทน mock นั้นส่ง webhook ที่เซ็นแล้วให้เอง

หลัง `Create Approval Card` ระบบจริงจะรอให้คนในกลุ่ม 🤖 Ads Agent กด Approve/Reject แล้ว **SmartBoss ยิง webhook กลับมาที่ n8n** ตอนเทส เราใช้ Postman ทำหน้าที่เป็น SmartBoss แทน

```
n8n ──POST /proposals──► SmartBoss (mock)   ← การ์ดถูกสร้าง (จบรอบ daily)
                          คนกด Approve/Reject
Postman ──POST webhook──► n8n (Smartboss Webhook)   ← ไฟล์นี้
n8n ──POST /proposals/:id/claim──► SmartBoss (mock) ← mock ตอบตาม id
n8n ──Google Ads (mock)── อ่าน → ปรับ → อ่านยืนยัน
n8n ──POST /proposals/:id/result──► SmartBoss (mock)
```

## ไฟล์

| ไฟล์ | ใช้ทำอะไร |
|---|---|
| `smartboss-webhook-tests.postman_collection.json` | 8 request พร้อม body ตายตัว และ pre-request script ที่เซ็นลายเซ็นให้อัตโนมัติ |
| `smartboss-local.postman_environment.json` | มีตัวแปร `webhook_secret` ว่างไว้ ให้ใส่ค่าเอง (ไม่เก็บ secret ในไฟล์) |

## ตั้งค่าครั้งแรก

1. Postman → Import ทั้ง 2 ไฟล์ → เลือก environment **Smartboss Ads - local debug**
2. ใส่ `webhook_secret` = ค่า `SMARTBOSS_WEBHOOK_SECRET` ในไฟล์ `D:\n8n\.env`
3. ตัวแปรของ collection: `base_url = http://localhost:5678`, `webhook_path = webhook-test/smartboss-ads-agent-v2`

## ทุกครั้งที่ส่ง 1 request

1. ใน n8n ตั้ง `mock_scenario` ใน **Workflow Config** ตามตารางด้านล่าง
2. ดับเบิลคลิก **Smartboss Webhook** → **Listen for test event** (test URL รับได้ทีละ 1 request ถ้าไม่กด Postman จะได้ 404)
3. กด Send ใน Postman
4. ดูผลใน n8n: แท็บ Executions และ Data table `ads_agent_audit_log`

n8n ตอบ Postman ทันทีด้วย HTTP 200 `{"message":"Workflow was started"}` ก่อนตรวจลายเซ็น ผลจริงต้องดูใน n8n ไม่ใช่ใน Postman

> ต้องส่งจาก request **ใน collection ที่ import มา** เท่านั้น script เซ็นลายเซ็นอยู่ระดับ collection ถ้าเปิดแท็บ request ใหม่เอง จะไม่มี header `X-Smartboss-*` และจะแดงที่ Verify Signature

## ทางเลือก: ส่งด้วย PowerShell (ไม่ต้องใช้ Postman)

`send-signed-webhook.ps1` อ่าน secret จาก `D:\n8n\.env` เซ็นลายเซ็นแล้วส่งให้ในคำสั่งเดียว (กด Listen for test event ใน n8n ก่อน)

```powershell
.\postman\send-signed-webhook.ps1
.\postman\send-signed-webhook.ps1 -Id MOCK-P-EDIT-0002
.\postman\send-signed-webhook.ps1 -Id MOCK-P-409-0004
.\postman\send-signed-webhook.ps1 -Event proposal.rejected -Id MOCK-P-0005
.\postman\send-signed-webhook.ps1 -Sign forged
```

## Header ที่ต้องส่ง (script ใส่ให้เอง)

| Header | ค่า |
|---|---|
| `Content-Type` | `application/json` |
| `X-Smartboss-Event` | ค่า `event` ใน body |
| `X-Smartboss-Timestamp` | Unix time (วินาที) ตอนส่ง ต้องไม่เก่ากว่า 5 นาที |
| `X-Smartboss-Signature` | `sha256=` + hex(HMAC_SHA256(secret, `"<timestamp>.<raw body>"`)) |

ห้ามแก้ body หลัง script เซ็นแล้ว และอย่าใส่ตัวแปรสุ่มของ Postman (เช่น `{{$isoTimestamp}}`) ใน body เพราะค่าที่เซ็นจะไม่ตรงกับค่าที่ส่ง

## Body ตายตัวแต่ละสถานการณ์

### 1. Approve ตามที่เสนอ · `mock_scenario = human`

```json
{
  "event": "proposal.approved",
  "org_id": "MOCK-ORG",
  "sent_at": "2026-11-25T09:00:00.000Z",
  "_mock": true,
  "data": { "id": "MOCK-P-0001", "code": "MOCK-2569-0001", "type": "set_campaign_budget", "customer_id": "0000000000" }
}
```

ผลที่ต้องเห็น: `Claim Proposal` → `Prepare Approved Change` (new_amount **2400**) → Read Current 1500 ตรง → Apply → Read Back 2400 → `Result: Applied` status **applied** → `Report Result To Smartboss` → Audit Log แถว source `human`

### 2. Approve แต่คนแก้ตัวเลขเป็น 2,000 · `mock_scenario = human`

```json
{
  "event": "proposal.approved",
  "org_id": "MOCK-ORG",
  "sent_at": "2026-11-25T09:00:00.000Z",
  "_mock": true,
  "data": { "id": "MOCK-P-EDIT-0002", "code": "MOCK-2569-0002", "type": "set_campaign_budget", "customer_id": "0000000000" }
}
```

id มีคำว่า `EDIT` mock จะตอบ `approved.amount = 2000` (AI เสนอ 2400) ผลที่ต้องเห็น: `Prepare Approved Change` ใช้ **2000** ไม่ใช่ 2400 → applied ฿2,000 (ทดสอบกติกา "ใช้ proposal.approved เสมอ ไม่ใช่ proposed")

### 3. Approve แต่ค่าใน Google เปลี่ยนแล้ว · `mock_scenario = stale`

```json
{
  "event": "proposal.approved",
  "org_id": "MOCK-ORG",
  "sent_at": "2026-11-25T09:00:00.000Z",
  "_mock": true,
  "data": { "id": "MOCK-P-0003", "code": "MOCK-2569-0003", "type": "set_campaign_budget", "customer_id": "0000000000" }
}
```

ผลที่ต้องเห็น: Read Current ได้ **1650** ≠ 1500 → `Value Still Matches?` False → `Result: Stale` → `Report Result To Smartboss` status **stale** · `MOCK · Apply New Budget` ต้องไม่ถูกเรียก

### 4. Approve แต่จอง (claim) ไม่ได้ · `mock_scenario` อะไรก็ได้

```json
{
  "event": "proposal.approved",
  "org_id": "MOCK-ORG",
  "sent_at": "2026-11-25T09:00:00.000Z",
  "_mock": true,
  "data": { "id": "MOCK-P-409-0004", "code": "MOCK-2569-0004", "type": "set_campaign_budget", "customer_id": "0000000000" }
}
```

id มี `409` mock จะตอบ HTTP 409 (เหมือนมีคนกดไปแล้ว หรือการ์ดหมดอายุ) ผลที่ต้องเห็น: `Claim Proposal` ออกทาง error → `Log Claim Refused` · ไม่มี node ในกลุ่ม "เช็คซ้ำ + ปรับ" ทำงาน

### 5. Reject · `mock_scenario` อะไรก็ได้

```json
{
  "event": "proposal.rejected",
  "org_id": "MOCK-ORG",
  "sent_at": "2026-11-25T09:00:00.000Z",
  "_mock": true,
  "data": {
    "id": "MOCK-P-0005", "code": "MOCK-2569-0005", "type": "set_campaign_budget", "customer_id": "0000000000",
    "reason": "[MOCK] เพิ่มทีเดียว 60% มากไป ขอดูผลที่ +20% ก่อน"
  }
}
```

ผลที่ต้องเห็น: `Route Trigger` ออกแท็บ rejected → `Close Rejected Proposal` บันทึก status `rejected` และเหตุผลใน `note`

### 6. Ping

```json
{ "event": "ping", "org_id": "MOCK-ORG", "sent_at": "2026-11-25T09:00:00.000Z", "_mock": true, "data": { "message": "[MOCK] ทดสอบการเชื่อมต่อ" } }
```

ผลที่ต้องเห็น: ผ่าน Verify Signature แล้ว `Route Trigger` ไม่ออกทางไหน จบเงียบ

### 7. ลายเซ็นปลอม และ 8. Timestamp เก่าเกิน 5 นาที

ใช้ body แบบข้อ 1 แต่ request ใส่ header `X-Test-Sign: forged` หรือ `X-Test-Sign: old` ให้ script ส่งค่าผิดโดยตั้งใจ (header นี้ถูกลบก่อนส่ง) ผลที่ต้องเห็น: `Verify Signature` แดง "ลายเซ็น webhook ไม่ถูกต้องหรือเก่าเกิน 5 นาที" และไม่มี node ไหนทำงานต่อ

## SmartBoss ต้องตอบอะไรกลับมาให้ n8n

ตอนนี้ Mock API ตอบแทน SmartBoss ให้ทั้งหมด ตารางนี้คือรูปแบบที่ workflow ใช้งานจริง (ระบบ SmartBoss จริงต้องตอบอย่างน้อย field เหล่านี้)

| n8n เรียก | SmartBoss ต้องตอบ | field ที่ workflow อ่าน |
|---|---|---|
| `POST /proposals` (Create Approval Card) | `{ "ok": true, "id": "…", "code": "ADS-2569-0001", "status": "pending", "group_members": 3 }` · 400 ผิดนโยบาย · 409 มีคำขอซ้ำ | ยังไม่อ่าน (เก็บไว้ใน execution) |
| `POST /proposals/:id/claim` | 200 `{ "ok": true, "proposal": {…} }` · **409** ห้ามยิง | `proposal.id`, `customer_id`, `campaign_id`, `campaign_name`, `before.amount`, **`approved.amount`** (ถ้าไม่มีใช้ `proposed.amount`), `reason`, `evidence` (หา label "ความมั่นใจ Manager"), `decided_by_name` |
| `POST /proposals/:id/result` | `{ "ok": true }` | ไม่อ่าน |

ตัวอย่างคำตอบ claim ที่ mock ส่ง (สถานการณ์ 1):

```json
{
  "ok": true,
  "proposal": {
    "id": "MOCK-P-0001", "code": "MOCK-2569-0001", "status": "executing",
    "customer_id": "0000000000", "type": "set_campaign_budget",
    "campaign_id": "900001", "campaign_name": "[MOCK] ค้นหา — แบรนด์",
    "before": { "amount": 1500 }, "proposed": { "amount": 2400 }, "approved": { "amount": 2400 },
    "reason": "[MOCK] ROAS 6.2 แต่งบหมดเร็ว เสียการแสดงผล 38%",
    "evidence": [{ "label": "ความมั่นใจ Manager", "value": "67%" }],
    "decided_by_name": "[MOCK] คุณสมชาย (ผู้จัดการการตลาด)",
    "edited_by_approver": false
  },
  "_mock": true
}
```

body ที่ n8n ส่งไป `/result`:

```json
{ "status": "applied", "result": { "resource_names": ["customers/0000000000/campaignBudgets/900001"], "before": 1500, "after": 2400 } }
{ "status": "stale",   "error": "งบรายวันใน Google ตอนนี้ ฿1,650 ไม่ใช่ ฿1,500 แบบตอนเสนอ" }
{ "status": "failed",  "error": "<ข้อความ error>" }
```

## รันทั้ง collection ด้วย Postman CLI

ใช้ได้กับ production URL เท่านั้น (test URL รับทีละ request) จึงต้อง publish workflow หลักก่อน ซึ่งจะเปิด schedule ทุกตัวด้วย ถ้ายังไม่พร้อมให้ส่งทีละ request ใน Postman แทน

```powershell
postman collection run postman/smartboss-webhook-tests.postman_collection.json -e postman/smartboss-local.postman_environment.json --env-var "webhook_secret=<ค่าใน D:\n8n\.env>" --env-var "webhook_path=webhook/smartboss-ads-agent-v2"
```
