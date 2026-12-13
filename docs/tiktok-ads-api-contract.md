# ร่างสัญญา API: TikTok Ads ฝั่ง Smartboss

สถานะ: **ร่าง รอ Smartboss ยืนยัน** (เขียน 2026-12-07 สำหรับ workflow v6)
ใช้คู่กับ [smartboss-ads-api.md](smartboss-ads-api.md) และ [meta-ads-api-contract.md](meta-ads-api-contract.md) ทุกอย่างที่ไม่ได้เขียนไว้ในนี้ให้ใช้กติกาเดิม (Bearer `sbads_…`, HMAC บน webhook, upsert, ไม่เกิน 5,000 แถวต่อครั้ง)

v6 ต้องให้ Smartboss เพิ่ม 4 ข้อด้านล่าง ถ้ายังไม่เพิ่ม ฝั่ง n8n ไม่พัง: การส่งข้อมูลจะได้สถานะ failed และการ์ด TikTok สร้างไม่ได้ (ถูก log ไว้) ส่วนงาน Google / Meta เดินต่อตามปกติ

## 1. ส่งข้อมูลรายวันระดับ ad group (ใหม่)

`POST /api/agent/ads/ingest/tiktok/adgroups`

```json
{
  "platform": "tiktok",
  "account_id": "7012345678901234567",
  "rows": [{
    "date": "2026-12-17", "campaign_id": "1780000000000001", "campaign_name": "Pool Villa - Conversions",
    "adgroup_id": "1780000000000011", "adgroup_name": "Bangkok 25-44",
    "status": "ADGROUP_STATUS_DELIVERY_OK", "operation_status": "ENABLE",
    "budget_level": "adgroup", "daily_budget": 1000,
    "impressions": 12000, "reach": 8000, "frequency": 1.5, "clicks": 300,
    "spend": 980.5, "results": 4, "results_value": 22000
  }]
}
```

- `account_id` = TikTok `advertiser_id` (ตัวเลขยาว ส่งเป็น string เสมอ เพราะเกิน 2^53)
- `spend`, `daily_budget` เป็นหน่วยเงินของบัญชีแล้ว (TikTok ส่งเป็นหน่วยสกุลเงิน ไม่ใช่ micros และไม่ต้องหาร 100 แบบ Meta)
- `status` = `secondary_status` (สถานะการส่งโฆษณาที่ TikTok คิดให้) · `operation_status` = ที่ผู้ลงโฆษณาตั้งเอง (`ENABLE` / `DISABLE`)
- `budget_level`: `adgroup` (งบรายวันของ ad group) | `campaign` (งบรายวันระดับแคมเปญ รวม Campaign Budget Optimization) | `lifetime` | `none`
- `results` = ค่า metric ตาม `tiktok_result_metric` (ค่าเริ่มต้น `conversion`) · `results_value` = `tiktok_value_metric` (ค่าเริ่มต้น `total_complete_payment_rate` = มูลค่าการชำระเงิน)
- ส่งย้อนหลัง 30 วันทุกวัน upsert ทับด้วย key (`account_id`, `adgroup_id`, `date`)

## 2. จบรอบ (endpoint เดิม)

`POST /api/agent/ads/ingest/complete` ส่ง `platform: "tiktok"` และ `account_id`

```json
{ "platform": "tiktok", "account_id": "7012345678901234567", "from": "2026-11-07", "to": "2026-12-06", "status": "failed", "error": "TikTok Fetch Ad Groups: Access token is incorrect", "rows_upserted": 0 }
```

`status = failed` เมื่อ TikTok ตอบ `code ≠ 0` (TikTok ตอบ HTTP 200 แม้ error) หรือส่งแถวเข้า Smartboss ไม่ผ่าน ขอให้แยก "ข้อมูลล่าสุด" ของ TikTok จาก Google / Meta

## 3. คำขอปรับ (proposals) ชนิดใหม่ 3 ชนิด

`POST /api/agent/ads/proposals` ใช้ฟิลด์เหมือน Meta (`platform`, `account_id`, `target_level`) และชนิด:

| type | target_level | before | proposed | เขียนอะไรใน TikTok |
|---|---|---|---|---|
| `tiktok_set_adgroup_budget` | `adgroup` | `{ "amount": 1000 }` | `{ "amount": 1200 }` | `budget` ของ ad group (`POST adgroup/update/`) |
| `tiktok_set_campaign_budget` | `campaign` | `{ "amount": 2000 }` | `{ "amount": 2400 }` | `budget` ของแคมเปญ (`POST campaign/update/`) |
| `tiktok_pause_adgroup` | `adgroup` | `{ "status": "ENABLE" }` | `{ "status": "DISABLE" }` | `operation_status` ของ ad group (`POST adgroup/status/update/`) |

```json
{
  "platform": "tiktok", "customer_id": "7012345678901234567", "account_id": "7012345678901234567",
  "type": "tiktok_set_adgroup_budget", "campaign_id": "1780000000000001", "campaign_name": "Pool Villa - Conversions",
  "target_level": "adgroup", "target_id": "1780000000000011", "target_name": "Bangkok 25-44",
  "before": { "amount": 1000 }, "proposed": { "amount": 1200 },
  "reason": "ROAS 5 เท่า สูงกว่าเป้า 4 เท่า ผลลัพธ์ 21 ครั้งใน 7 วัน",
  "evidence": [{ "label": "ใช้ไป 2026-12-11–2026-12-17", "value": "฿2,100" }],
  "risk": "low", "expected_impact": "...", "source": "ai"
}
```

ที่ขอให้ Smartboss ทำ:
- เพิ่ม 3 ชนิดนี้ใน `allowed_types` ของ org
- ผู้อนุมัติแก้ `amount` ได้ แต่ไม่ควรเกิน ±30% จาก `before` (n8n ตรวจซ้ำ ถ้าเกินจะตอบ `stale` และไม่ยิง)
- `campaign_id` ต้องส่งกลับมาใน `proposal.approved` ด้วย เพราะ n8n อ่าน ad group ทั้งแคมเปญเพื่อตรวจว่าไม่ใช่ ad group สุดท้ายที่เปิดอยู่
- การ์ดควรแสดงไอคอนหรือคำว่า "TikTok" ชัดเจน · ไม่มีปุ่ม "ลบ" ในชนิดใดเลย

## 4. Webhook `proposal.approved` และ `/result`

- n8n แยกทางด้วย `type` ที่ขึ้นต้นด้วย `tiktok_` (ไม่เชื่อฟิลด์ `platform` อย่างเดียว)
- `POST /proposals/{id}/claim` ใช้แบบเดิม ต้องสำเร็จก่อนแตะ TikTok
- `POST /proposals/{id}/result`:

```json
{ "status": "applied", "result": { "platform": "tiktok", "resource_names": ["1780000000000011"], "before": "฿1,000/วัน", "after": "฿1,200/วัน" } }
```

`status` อื่นเหมือนเดิม: `failed` (TikTok ตอบ code ≠ 0 หรืออ่านค่ากลับไม่ตรง) | `stale` (ค่าใน TikTok เปลี่ยนไปแล้ว / ad group สุดท้าย / เกิน 30%) พร้อม `error`

## คำถามถึง Smartboss

1. ใช้ endpoint แยก `/ingest/tiktok/adgroups` ได้ไหม หรืออยากรวมกับ `/ingest/meta/adsets` เป็น `/ingest/social` ที่มี `platform`
2. `customer_id` ของ TikTok ยาว 19 หลัก ฝั่ง Smartboss เก็บเป็น string หรือไม่
3. ต้องการให้การ์ด TikTok แสดงสถานะ Learning ไหม (TikTok API ไม่บอกตรงๆ n8n ใช้ตัวแทน ดู docs/v6-tiktok-setup.md)
