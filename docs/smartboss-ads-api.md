**เริ่มต้น** [ภาพรวม](#overview) [การยืนยันตัวตน](#auth) **API (n8n → Smartboss)** [1. สถานะ](#status) [2. ส่งข้อมูลโฆษณา](#ingest) [3. ข้อมูลให้ AI อ่าน](#read) [4. บทสรุปจาก AI](#summary) [5. คำขอปรับ](#proposals) [6. กลุ่มแชท Ads Agent](#group) **Smartboss → n8n** [7. Webhook](#webhook) **ก่อนสร้าง workflow** [กฎความปลอดภัย](#safety) [workflow ที่ต้องมี](#workflows)

# Smartboss Ads API สำหรับ n8n

API ทั้งหมดที่ n8n ใช้คุยกับโมดูล Google Ads ของ Smartboss: ส่งข้อมูลโฆษณาเข้า อ่านตัวเลขให้ AI เสนอคำขอปรับ รอคนอนุมัติในกลุ่มแชท แล้วรายงานผลการปรับกลับ · อัปเดต 17 พ.ย. 2569

## ภาพรวม

AI ทั้งหมดอยู่บน n8n · Smartboss **ไม่เรียก Google Ads API เอง** และไม่ถือ token ของ Google

```
n8n ดึง Google Ads ──► POST /ingest/*  ──► Smartboss เก็บ + Rule Engine คิด KPI
AI บน n8n          ──► GET /report, /search-terms, /settings  (อ่านตัวเลขที่คิดแล้ว)
AI เสนอ            ──► POST /proposals ──► การ์ดเข้ากลุ่มแชท 🤖 Ads Agent
สมาชิกกลุ่มกด ✅ (คนแรกชนะ) ──► webhook proposal.approved ──► n8n
n8n                ──► POST /claim ──► ยิง Google Ads ──► POST /result ──► การ์ดอัปเดต
7/14 วันต่อมา      ──► POST /measurement ──► ผลวัดขึ้นในการ์ดเดิม
```

คนอนุมัติ = **สมาชิกกลุ่มแชท "🤖 Ads Agent"** (กลุ่มเดียวต่อบริษัท) ทุกคนในกลุ่มกดได้ · **กดได้ครั้งเดียว คนแรกชนะ** · เพิ่ม/เอาคนออกที่เมนูสมาชิกของกลุ่มในแชท

## การยืนยันตัวตน

| ทิศทาง | วิธี |
| --- | --- |
| n8n → Smartboss | `Authorization: Bearer sbads_…` ออก token ที่หน้า **Google Ads › การเชื่อมต่อ n8n** (ผู้ดูแลระบบ) · ผูกกับบริษัทเดียว · ตัวเต็มแสดงครั้งเดียว · ยกเลิกได้ทันที |
| Smartboss → n8n | Webhook ตั้ง URL + ออก secret ที่หน้าเดียวกัน · เซ็นทุกครั้งด้วย HMAC-SHA256 (ดู [ข้อ 7](#webhook)) |

ใน n8n ใช้ credential แบบ **Header Auth**: Name `Authorization` · Value `Bearer sbads_…`

ทุก endpoint ตอบ JSON · ผิดพลาดตอบ `{ "ok": false, "error": "ข้อความภาษาไทย" }` พร้อม HTTP 400 / 401 / 403 / 404 / 409 · Base URL = โดเมนของ Smartboss

ทุกคำขอที่ใช้ token นับเป็นสัญญาณว่า n8n ยังออนไลน์ (เงียบเกิน 15 นาที แดชบอร์ดขึ้น "ออฟไลน์")

## 1. สถานะ

POST/api/agent/ads/heartbeat

บอกว่า n8n ยังออนไลน์ แนะนำ Schedule Trigger ทุก 5 นาที · ข้อมูลที่ส่งโชว์ที่หน้าการเชื่อมต่อ

```
{ "version": "1.0", "workflow": "ads-daily" }
```

## 2. ส่งข้อมูลโฆษณาเข้า Smartboss

ลำดับต่อรอบ: accounts → campaigns → ad-groups → keywords → search-terms → complete

- ส่งย้อนหลัง 30 วันทุกรอบ (conversion ของวันก่อนยังเปลี่ยนได้) · upsert ทับ ส่งซ้ำได้
- ครั้งละไม่เกิน 5,000 แถว · body ไม่เกิน 10 MB · ชื่อฟิลด์ snake_case แบนตามผล GAQL
- เงิน: ส่ง `cost` เป็นหน่วยเงิน หรือ `cost_micros` ตามที่ Google ส่งมาก็ได้ (หารล้านให้) · `daily_budget` เหมือนกัน
- `*_impr_share`, `*_lost_is`, `*_impr_pct` เป็นเศษส่วน 0–1 ตามที่ API คืนมา · `date` = YYYY-MM-DD

POST/api/agent/ads/accountsGET = รายชื่อบัญชี

```
{ "accounts": [{ "customer_id": "896-928-8097", "name": "baanpoolvilla.com", "currency_code": "THB", "time_zone": "Asia/Bangkok" }] }
```

POST/api/agent/ads/ingest/campaigns

```
{
  "customer_id": "8969288097",
  "rows": [{
    "campaign_id": "2214", "name": "Pattaya Pool Villa", "status": "ENABLED", "channel_type": "SEARCH",
    "daily_budget_micros": 1500000000, "date": "2026-11-16",
    "impressions": 4000, "clicks": 300, "cost_micros": 1455000000, "conversions": 25, "conversions_value": 0,
    "search_impr_share": 0.62, "search_budget_lost_is": 0.184, "search_rank_lost_is": 0.1,
    "top_impr_pct": 0.7, "abs_top_impr_pct": 0.3
  }]
}
```

GAQL ที่ได้ฟิลด์ครบ:

```
SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type,
       campaign_budget.amount_micros, segments.date,
       metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value,
       metrics.search_impression_share, metrics.search_budget_lost_impression_share,
       metrics.search_rank_lost_impression_share, metrics.top_impression_percentage,
       metrics.absolute_top_impression_percentage
FROM campaign WHERE segments.date DURING LAST_30_DAYS
```

POST/api/agent/ads/ingest/ad-groups

แถว: `ad_group_id, campaign_id, name, status, date, impressions, clicks, cost|cost_micros, conversions, conversions_value, top_impr_pct, abs_top_impr_pct`

POST/api/agent/ads/ingest/keywords

แถว: `criterion_id, ad_group_id, text, match_type, date, impressions, clicks, cost|cost_micros, conversions` (จาก keyword_view)

POST/api/agent/ads/ingest/search-terms

แถว: `search_term, ad_group_id, date, impressions, clicks, cost|cost_micros, conversions` (จาก search_term_view · แถวซ้ำรวมให้เอง)

POST/api/agent/ads/ingest/complete

จบรอบ · `status`: success | retried | failed (+ error) · สำเร็จแล้ว "ข้อมูลล่าสุดจาก n8n" บนทุกหน้าเปลี่ยน

```
{ "customer_id": "8969288097", "from": "2026-10-18", "to": "2026-11-16", "status": "success", "rows_upserted": 28059, "duration_ms": 16236 }
```

## 3. ข้อมูลให้ AI อ่าน

ตัวเลขทุกตัวคิดโดย Rule Engine ชุดเดียวกับแดชบอร์ด AI ไม่ต้องคิดเลขเอง ใช้ \*\_status และ rule_findings ได้เลย

GET/api/agent/ads/report

query: `customer_id, from, to` (ไม่ส่ง = 7 วันล่าสุดถึงเมื่อวาน), `compare` = previous (ค่าเริ่มต้น) | none | YYYY-MM-DD,YYYY-MM-DD

คืน: account, period, compare, goal, benchmarks, rules, totals (+% เปลี่ยน), daily, campaigns, ad_groups, keywords, wasted_search_terms, rule_findings

GET/api/agent/ads/search-terms

query: `customer_id, from, to, campaign_id, ad_group_id, min_clicks, max_conversions, contains, sort (cost|clicks|impressions|conversions), limit (≤500)`

ตัวอย่าง "ใช้เงินแต่ไม่มี conversion": `?min_clicks=10&max_conversions=0&sort=cost`

GET/api/agent/ads/settings

เกณฑ์ KPI · กฎ · เป้าหมายธุรกิจ (target CPA, บริบทธุรกิจ) · **นโยบายคำขอปรับ** (allowed_types, max_change_pct, proposal_expiry_hours, self_approve) — AI ควรอ่านก่อนเสนอทุกครั้ง

GET/api/agent/ads/proposals

query: `status` (คั่นด้วย ,), `since` (ISO), `customer_id`, `limit` (≤200)

ใช้ 2 แบบ: ประวัติให้ AI เรียนรู้ (`status=applied,rejected` มี decision_note = เหตุผลที่คนปฏิเสธ และ measurement = ผลหลังปรับ) และตามเก็บงานค้าง (`status=approved`)

negative keyword ที่มีอยู่แล้วใน Google Ads — n8n อ่านจาก Google เองได้ (มี token อยู่แล้ว) ใช้กันเสนอคำซ้ำ

## 4. บทสรุปจาก AI

POST/api/agent/ads/summaries

โชว์บนแดชบอร์ด · `notify: true` = ส่งเข้ากลุ่ม 🤖 Ads Agent ด้วย · ตอบ `{ ok, id, chat_message_id }`

```
{
  "customer_id": "8969288097", "period_from": "2026-11-10", "period_to": "2026-11-16",
  "title": "สรุป 7 วัน", "body": "ข้อความยาวได้ ขึ้นบรรทัดใหม่ได้",
  "highlights": [{ "label": "CPA", "value": "฿58", "tone": "good" }],
  "notify": true,
  "chat_text": "ข้อความสั้นที่ส่งเข้าแชท (ไม่ส่ง = ใช้ title + body)"
}
```

## 5. คำขอปรับ

```
pending ──สมาชิกกลุ่มอนุมัติ──► approved ──claim──► executing ──result──► applied | failed | stale
   ├──สมาชิกกลุ่มปฏิเสธ──► rejected                                    └─ measurement (7/14 วัน)
   └──เลยเวลา──► expired
```

| type | ต้องส่ง | proposed |
| --- | --- | --- |
| `add_negative_keywords` | ad_group_id (ระดับกลุ่ม) หรือ campaign_id (ระดับแคมเปญ) | `{ "level": "ad_group"\|"campaign", "keywords": [{ text, match_type, clicks, cost, conversions }] }` 1–200 คำ · คนติ๊กออกได้ |
| `pause_keyword` / `enable_keyword` | target_id (criterion id), ad_group_id | ไม่ต้องส่ง |
| `pause_ad_group` / `enable_ad_group` | ad_group_id | ไม่ต้องส่ง |
| `set_campaign_budget` | campaign_id, **before.amount** | `{ "amount": 1800 }` หน่วยเงิน (ไม่ใช่ micros) · คนแก้ตัวเลขได้ |
| `set_keyword_bid` | target_id, ad_group_id, **before.cpc_bid** | `{ "cpc_bid": 12.5 }` · คนแก้ตัวเลขได้ |

งบ/bid ต้องส่ง **ค่าเดิม** มาด้วยเสมอ ใช้ตรวจเพดาน % ของบริษัท (ค่าเริ่มต้น 30%) และ n8n ใช้เทียบกับค่าจริงก่อนยิง

POST/api/agent/ads/proposals

```
{
  "customer_id": "8969288097",
  "type": "set_campaign_budget",
  "campaign_id": "2214", "campaign_name": "Pattaya Pool Villa",
  "before": { "amount": 1500 },
  "proposed": { "amount": 1800 },
  "reason": "เสีย impression share เพราะงบ 18.4% เกินเกณฑ์ 10% และ CPA ฿58 ดีกว่าเป้า",
  "evidence": [{ "label": "budget lost IS", "value": "18.4%" }, { "label": "CPA 7 วัน", "value": "฿58" }],
  "risk": "medium",
  "expected_impact": "conversion เพิ่ม ~10%",
  "source": "ai"
}
```

คนพิมพ์สั่งบอท: `"source": "command", "requested_by_user_id": "<user_id จาก bot.message>"` (การ์ดแท็กคนสั่ง)

ตอบ `{ ok, id, code: "ADS-2569-0001", status: "pending", group_members }` · การ์ดใบเดียวเข้ากลุ่ม (group_members = 0 แปลว่ายังไม่มีใครในกลุ่ม)

**400** = ผิดนโยบาย (ชนิดไม่เปิด / เกินเพดาน / ข้อมูลไม่ครบ) · **409** = มีคำขอแบบเดียวกันค้างอยู่ (existing_id)

GET/api/agent/ads/proposals/:id

สถานะปัจจุบันเต็ม

POST/api/agent/ads/proposals/:id/claimต้องเรียกก่อนแตะ Google Ads ทุกครั้ง

จองสิทธิ์ยิง (approved → executing) · ตอบ `{ ok, proposal }` — ใช้ **proposal.approved** เสมอ ไม่ใช่ proposed (คนอาจแก้ตัวเลขหรือติ๊กคำออก)

**409** = ยังไม่อนุมัติ / มีรอบอื่นจองไปแล้ว / ถูกปฏิเสธ / หมดอายุ → **ห้ามยิง**

POST/api/agent/ads/proposals/:id/result

```
{ "status": "applied", "result": { "resource_names": ["customers/…/adGroupCriteria/…"] } }
{ "status": "stale",   "error": "งบรายวันใน Google ตอนนี้ ฿2,000 ไม่ใช่ ฿1,500 แบบตอนเสนอ" }
{ "status": "failed",  "error": "ข้อความ error จาก Google" }
```

stale = ค่าจริงใน Google ไม่ตรง before (มีคนแก้ในหน้า Google Ads) — ไม่ยิง · ล้มเหลว/stale บอทโพสต์ในกลุ่มและแท็กคนที่อนุมัติ

POST/api/agent/ads/proposals/:id/measurement

เฉพาะคำขอที่ applied · ขึ้นในการ์ดเดิม (ส่งซ้ำวันเดียวกันได้ ทับของเดิม)

```
{ "days": 7, "summary": "ค่าใช้จ่ายจากคำนี้เหลือ 0 · conversion ของกลุ่มไม่ลด", "metrics": { "cost_before": 1190, "cost_after": 0 } }
```

## 6. กลุ่มแชท 🤖 Ads Agent

- **กลุ่มรวมห้องเดียวต่อบริษัท** สร้างเองตอนบอทส่งข้อความแรก ใส่ผู้ดูแลโมดูล (สิทธิ์ ads.admin) เป็นแอดมินกลุ่ม แล้วแอดมินกลุ่มเพิ่ม/เอาคนออกที่เมนูสมาชิกในแชท
- **สมาชิกกลุ่ม = คนที่กดอนุมัติ/ปฏิเสธได้ทั้งหมด** ไม่ต้องมีสิทธิ์อื่น · คนนอกกลุ่มกดไม่ได้
- **การ์ดใบเดียว กดได้ครั้งเดียว คนแรกชนะ** คนที่สองได้ข้อความ "มีคนตัดสินไปแล้ว" และปุ่มหายจากทุกคนทันที
- นโยบาย "คนสั่งอนุมัติของตัวเองได้ไหม" ตั้งที่หน้าการเชื่อมต่อ n8n
- สมาชิกคนไหนพิมพ์ในกลุ่ม → Smartboss ส่ง webhook bot.message ให้ n8n

GET/api/agent/ads/group

สมาชิกตอนนี้ (= คนที่อนุมัติได้) ใช้แท็กคน หรือให้ AI รู้ว่าใครอยู่ในกลุ่ม

```
{ "channel_id": "adsbot-<org_id>", "members": [{ "user_id": "…", "name": "คุณกฤษ" }] }
```

POST/api/agent/ads/messages

โพสต์เข้ากลุ่ม · reply_to_message_id = ตอบกลับข้อความนั้น · mention_user_ids = แท็ก (เด้งหาคนนั้นแม้ปิดเสียงกลุ่ม แท็กได้เฉพาะสมาชิก) · ไม่เกิน 4,000 ตัวอักษร · ตอบ `{ ok, message_id, members }`

```
{ "text": "Bangkok Pool Villa ครับ", "reply_to_message_id": "<message_id จาก bot.message>", "mention_user_ids": ["<user_id จาก bot.message>"] }
```

POST/api/agent/ads/typing

ไม่ต้องมี body · ขึ้น "Ads Agent กำลังพิมพ์…" ในกลุ่มไม่กี่วินาที ส่งซ้ำระหว่าง AI คิดได้

## 7. Webhook (Smartboss → n8n)

```
POST <Webhook URL>
X-Smartboss-Event:     bot.message | proposal.approved | proposal.rejected | ping
X-Smartboss-Timestamp: 1763362800
X-Smartboss-Signature: sha256=<hex>

{ "event": "...", "org_id": "...", "sent_at": "ISO", "data": { ... } }
```

**ตรวจลายเซ็นก่อนทำอะไร:** hex(HMAC_SHA256(secret, "\<timestamp>.\<raw body>")) ต้องตรงกับหลัง sha256= และ timestamp ไม่เก่าเกิน 5 นาที · ใน n8n: Webhook node (เปิด raw body) → Code node ใช้ crypto.createHmac

```
// n8n Code node — ตรวจลายเซ็น
const crypto = require('crypto');
const ts = $json.headers['x-smartboss-timestamp'];
const sig = $json.headers['x-smartboss-signature'];
const raw = $binary?.data ? Buffer.from($binary.data.data, 'base64').toString('utf8') : JSON.stringify($json.body);
const expect = 'sha256=' + crypto.createHmac('sha256', $env.SMARTBOSS_WEBHOOK_SECRET).update(`${ts}.${raw}`).digest('hex');
if (sig !== expect || Math.abs(Date.now() / 1000 - Number(ts)) > 300) throw new Error('ลายเซ็นไม่ถูกต้อง');
return [{ json: JSON.parse(raw) }];
```

| event | data | n8n ควรทำ |
| --- | --- | --- |
| `bot.message` | user_id, user_name, message_id, reply_to_message_id, text, sent_at, can_approve (= true เสมอ) | ให้ AI อ่าน → ตอบด้วย /messages (reply + แท็กคนถาม) หรือสร้างคำขอด้วย source: "command" |
| `proposal.approved` | id, code, type, customer_id | claim → อ่านค่าจริงจาก Google → เทียบ before → mutate → result |
| `proposal.rejected` | id, code, type, customer_id, reason | เก็บให้ AI เรียนรู้ (ดึงทีหลังจาก GET /proposals?status=rejected ก็ได้) |
| `ping` | message | ตอบ 200 (ปุ่มทดสอบในหน้าการเชื่อมต่อ) |

Smartboss ส่งครั้งเดียว ไม่ลองซ้ำ (เครื่อง n8n อาจปิดอยู่) — ต้องมี workflow ตามเก็บ `GET /proposals?status=approved` ตอนเริ่ม + ทุก 5 นาที · ถ้าส่ง bot.message ไม่ถึง บอทตอบในกลุ่มเองว่า "ตอนนี้ติดต่อ n8n ไม่ได้"

## กฎความปลอดภัยฝั่ง n8n

1. **AI Agent node มีแต่เครื่องมืออ่าน** (report, search-terms, settings, group, proposals GET, การอ่าน Google Ads) และเครื่องมือ POST /proposals — **ห้ามมีเครื่องมือที่ mutate Google Ads**
2. workflow ที่ mutate Google Ads แยกตัว ไม่มี AI · เริ่มจาก proposal.approved (ตรวจลายเซ็นแล้ว) หรือ workflow ตามเก็บเท่านั้น · claim ก่อนทุกครั้ง
3. ใช้ approved ไม่ใช่ proposed · เทียบ before กับค่าจริงก่อนยิง ไม่ตรง = stale
4. จำกัดคนแก้ workflow ใน n8n — ใครแก้ workflow ที่ mutate ได้ = ปรับ Google Ads ได้โดยไม่ผ่านอนุมัติ
5. หน้าจัดการ n8n ห้ามเปิดสู่อินเทอร์เน็ต — Cloudflare Tunnel เปิดเฉพาะ path /webhook/

## workflow ที่ต้องมีใน n8n

| workflow | เริ่มจาก | เรียก API |
| --- | --- | --- |
| Heartbeat | Schedule ทุก 5 นาที | POST /heartbeat |
| ดึงข้อมูล | Schedule ทุกเช้า | Google Ads (GAQL) → /accounts → /ingest/\* → /ingest/complete |
| AI วิเคราะห์ | หลังดึงข้อมูลเสร็จ / รายสัปดาห์ | /settings, /report, /search-terms, /proposals GET → AI → POST /proposals · POST /summaries |
| แชทกับบอท | Webhook bot.message | /typing → AI (เครื่องมืออ่าน) → /messages หรือ POST /proposals (source: command) |
| ยิงปรับ (ไม่มี AI) | Webhook proposal.approved | /claim → Google Ads mutate → /result |
| ตามเก็บงานค้าง | ตอน n8n เริ่ม + ทุก 5 นาที | GET /proposals?status=approved → ทำแบบ "ยิงปรับ" ทีละใบ |
| วัดผล | Schedule ทุกเช้า | GET /proposals?status=applied → Google Ads → POST /measurement (วันที่ 7 และ 14) |