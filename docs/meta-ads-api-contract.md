# ร่างสัญญา API: Meta Ads (Facebook + Instagram) ฝั่ง Smartboss

สถานะ: **ร่าง รอ Smartboss ยืนยัน** (เขียน 2026-12-04 สำหรับ workflow v5)
ใช้คู่กับ [smartboss-ads-api.md](smartboss-ads-api.md) ทุกอย่างที่ไม่ได้เขียนไว้ในนี้ให้ใช้กติกาเดิม (Bearer `sbads_…`, HMAC บน webhook, upsert, ไม่เกิน 5,000 แถวต่อครั้ง)

ตอนนี้ Smartboss รับเฉพาะข้อมูลแบบ Google (keyword, search term) v5 ต้องให้ Smartboss เพิ่ม 4 ข้อด้านล่าง ถ้ายังไม่เพิ่ม ฝั่ง n8n ไม่พัง: การส่งข้อมูลจะได้สถานะ failed และการ์ด Meta สร้างไม่ได้ (ถูก log ไว้) ส่วนงาน Google Ads เดินต่อตามปกติ

## 1. ส่งข้อมูลรายวันระดับ ad set (ใหม่)

`POST /api/agent/ads/ingest/meta/adsets`

```json
{
  "platform": "meta",
  "account_id": "1234567890",
  "rows": [{
    "date": "2026-12-17", "campaign_id": "120210000000001", "campaign_name": "Pool Villa - Conversions",
    "adset_id": "120210000000011", "adset_name": "Bangkok 25-44", "status": "ACTIVE",
    "budget_level": "adset", "daily_budget": 1000,
    "impressions": 12000, "reach": 8000, "frequency": 1.5, "clicks": 300, "link_clicks": 210,
    "spend": 980.5, "results": 4, "results_value": 22000
  }]
}
```

- `account_id` = เลขบัญชีโฆษณาแบบไม่มี `act_`
- `spend`, `daily_budget` เป็นหน่วยเงินของบัญชีแล้ว (n8n หาร `meta_currency_offset` ให้ ค่าเริ่มต้น 100 สำหรับ THB)
- `budget_level`: `adset` | `campaign` (Advantage+ campaign budget, `daily_budget` คืองบของแคมเปญ) | `lifetime` | `none`
- `results` = ผลรวมของ action ที่ตั้งใน `meta_result_action_types` · `results_value` = มูลค่าจาก `meta_value_action_types`
- ส่งย้อนหลัง 30 วันทุกวัน upsert ทับด้วย key (`account_id`, `adset_id`, `date`)

## 2. จบรอบ (ใช้ endpoint เดิม เพิ่มฟิลด์)

`POST /api/agent/ads/ingest/complete` ส่ง `platform: "meta"` และ `account_id` แทน `customer_id`

```json
{ "platform": "meta", "account_id": "1234567890", "from": "2026-11-20", "to": "2026-12-19", "status": "success", "rows_upserted": 840 }
```

ขอให้แยก "ข้อมูลล่าสุด" ของ Meta กับ Google ออกจากกัน

## 3. คำขอปรับ (proposals) ชนิดใหม่ 3 ชนิด

`POST /api/agent/ads/proposals` เพิ่ม `platform`, `account_id`, `target_level` และชนิด:

| type | before | proposed | เขียนอะไรใน Meta |
|---|---|---|---|
| `meta_set_adset_budget` | `{ "amount": 1000 }` | `{ "amount": 1200 }` | `daily_budget` ของ ad set |
| `meta_set_campaign_budget` | `{ "amount": 2000 }` | `{ "amount": 2400 }` | `daily_budget` ของแคมเปญ (CBO) |
| `meta_pause_adset` | `{ "status": "ACTIVE" }` | `{ "status": "PAUSED" }` | `status` ของ ad set |

```json
{
  "platform": "meta", "customer_id": "1234567890", "account_id": "1234567890",
  "type": "meta_set_adset_budget", "campaign_id": "120210000000001", "campaign_name": "Pool Villa - Conversions",
  "target_level": "adset", "target_id": "120210000000011", "target_name": "Bangkok 25-44",
  "before": { "amount": 1000 }, "proposed": { "amount": 1200 },
  "reason": "ROAS 5 เท่า สูงกว่าเป้า 4 เท่า ผลลัพธ์ 21 ครั้งใน 7 วัน",
  "evidence": [{ "label": "ใช้ไป 2026-12-11–2026-12-17", "value": "฿2,100" }],
  "risk": "low", "expected_impact": "...", "source": "ai"
}
```

ที่ขอให้ Smartboss ทำ:
- เพิ่ม 3 ชนิดนี้ใน `allowed_types` ของ org
- ผู้อนุมัติแก้ `amount` ได้ แต่ไม่ควรให้เกิน ±30% จาก `before` (n8n ตรวจซ้ำและจะตอบ `stale` ถ้าเกิน)
- `customer_id` ใส่เลขบัญชี Meta ไว้เพื่อให้ใช้ระบบเดิมได้ ถ้า Smartboss อยากแยกฟิลด์ ให้ยึด `platform` + `account_id`
- การ์ดควรแสดงไอคอนหรือคำว่า "Meta" ให้เห็นชัดว่าไม่ใช่ Google

## 4. Webhook `proposal.approved` และ `/result`

- `proposal.approved` ส่ง proposal ตัวเต็มเหมือนเดิม ต้องมี `type`, `target_id`, `customer_id`, `before`, `approved` หรือ `proposed`
- n8n แยกทางด้วย `type` ที่ขึ้นต้นด้วย `meta_` (ไม่เชื่อฟิลด์ `platform` อย่างเดียว)
- `POST /proposals/{id}/claim` ใช้แบบเดิม ต้องสำเร็จก่อนแตะ Meta
- `POST /proposals/{id}/result` เพิ่ม `result.platform`:

```json
{ "status": "applied", "result": { "platform": "meta", "resource_names": ["120210000000011"], "before": "฿1,000/วัน", "after": "฿1,200/วัน" } }
```

`status` อื่นเหมือนเดิม: `failed` | `stale` พร้อม `error`

## คำถามถึง Smartboss

1. ยอมให้ใช้ endpoint ใหม่ `/ingest/meta/adsets` ไหม หรืออยากรวมเข้า `/ingest/campaigns` โดยมี `platform`
2. Dashboard จะแสดง Meta ร่วมกับ Google ในหน้าเดียวหรือแยกแท็บ (กระทบว่า Rule Engine ต้องคิด KPI ของ Meta ด้วยไหม)
3. `GET /report` จะคืนข้อมูล Meta ให้แชท ("สรุปยอด Meta เมื่อวาน") ได้เมื่อไร
