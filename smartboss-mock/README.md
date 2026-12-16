# Smartboss mock (ตัวแทน Smartboss สำหรับเดโม)

server ตัวเล็กที่ทำตัวเป็น Smartboss ตาม [docs/smartboss-ads-api.md](../docs/smartboss-ads-api.md) ใช้รับข้อมูลจาก workflow n8n แล้วแสดงผลบนหน้าเว็บ รวมถึงกดอนุมัติ/ปฏิเสธการ์ดและแชทกับบอทได้เหมือนของจริง

- ไม่มี dependency ใช้ Node.js ล้วน (`server.js`) หน้าเว็บอยู่ใน `public/`
- เก็บทุกอย่างที่ n8n ส่งมาลงฐานข้อมูล **SQLite** `/data/smartboss.db` (ใช้ `node:sqlite` ที่มากับ Node 24) อยู่ใน Docker volume `smartboss-mock-data` รีสตาร์ทแล้วไม่หาย
- ไม่มีข้อมูลหลอก เริ่มต้นว่าง ทุกตัวเลขบนหน้าเว็บมาจาก workflow จริง
- **ไม่ใช่ Smartboss จริง** ไม่มีระบบผู้ใช้ หน้าเว็บเปิดเฉพาะ `127.0.0.1:8090`
- หน้าเว็บและ `/ui/*` รับเฉพาะคำขอที่ `Host` เป็น `localhost` / `127.0.0.1` และ `Origin` ตรงกับหน้าเว็บ POST ต้องเป็น `application/json` ดังนั้น n8n หรือ container อื่นที่เรียก `smartboss-mock:8080/ui/...` และเว็บอื่นในเบราว์เซอร์จะกดอนุมัติแทนคนไม่ได้ (ได้ 403) · n8n ใช้ได้เฉพาะ `/api/agent/ads/*` ที่ต้องมี token
- ตอนอนุมัติ แก้ได้แค่สิ่งที่หน้าการ์ดให้ทำ: ติ๊กคำเชิงลบออก (เพิ่มคำใหม่ไม่ได้) และแก้ตัวเลขงบ/bid ค่าอื่นต้องเท่ากับคำขอเดิม ไม่งั้นได้ 400 · กดอนุมัติ/ปฏิเสธอ้างด้วย `id` เท่านั้น ไม่รับ `code`

## ตัวแทน Smartboss ในโปรเจกต์นี้มี 3 ชุด ใช้ชุดไหน

**ชุดหลักคือ `smartboss-mock/` (โฟลเดอร์นี้)** ใช้กับงานใหม่ทั้งหมด (Main, Step 1, v6 และเดโม) endpoint หรือกติกาใหม่ของ Smartboss ให้เพิ่มที่นี่ที่เดียว

| ชุด | คืออะไร | ใช้เมื่อไร |
| --- | --- | --- |
| `smartboss-mock/` | server จำลอง Smartboss ทั้งตัว เก็บข้อมูลจริงลง SQLite มีหน้าเว็บกดอนุมัติ ตรวจกติกาตามเอกสาร | **ใช้ตัวนี้** สำหรับเดโมและทดสอบ workflow ปัจจุบัน |
| workflow n8n `Smartboss Ads - Mock API (debug)` ([workflows/smartboss-ads-mock-api.json](../workflows/smartboss-ads-mock-api.json)) + โค้ดใน [tests/mock/](../tests/mock/) | ตอบตาม `mock_scenario` ที่ตั้งไว้ (auto, human, stale, …) ไม่เก็บสถานะ จำลอง Google Ads และ OpenAI ไปด้วย | **ชุดเก่า** ใช้รัน auto test ของ v2/v3 ตาม [tests/AUTO-TEST.md](../tests/AUTO-TEST.md) เท่านั้น ไม่ต้องเพิ่ม endpoint ใหม่ |
| Postman collection ใน [postman/](../postman/) | ยิง webhook `proposal.approved` / `rejected` ที่เซ็น HMAC เข้า n8n แทนการกดปุ่ม | **ชุดเก่า** ทดสอบ webhook ของ v2 ทีละ request ถ้าใช้ `smartboss-mock/` ให้กดปุ่มในหน้าเว็บแทน |

ชุดเก่าทั้งสองไม่ได้ลบ เพราะผลทดสอบใน `tests/results/` อ้างถึง ถ้าจะเลิกใช้ v2/v3 แล้ว ค่อยย้ายไป `backups/`

## เริ่มใช้งาน

```powershell
.\start-mock.ps1
```

เปิด http://localhost:8090

สคริปต์นี้รัน `docker compose up -d --build` โดยอ่าน `SMARTBOSS_WEBHOOK_SECRET` จาก `D:\n8n\.env` (secret ตัวเดียวกับที่ n8n ใช้ตรวจลายเซ็น และไม่พิมพ์ค่าออกมา) แล้วต่อ container เข้า network `n8n_default` เพื่อให้ทั้งสองฝั่งเรียกกันด้วยชื่อ container ได้

| ทิศทาง | URL |
| --- | --- |
| เบราว์เซอร์ → mock | `http://localhost:8090` |
| n8n → mock | `http://smartboss-mock:8080` |
| mock → n8n (webhook) | `http://n8n:5678/webhook/smartboss-ads` แก้ได้ที่หน้าตั้งค่า |

หยุด: `docker compose down` · ลบฐานข้อมูลทั้ง volume: `docker compose down -v` (ต้องตั้ง token ใน n8n ใหม่)

## ก่อนใช้ครั้งแรก

ที่แท็บ **ตั้งค่า**:
1. เพิ่ม **สมาชิกกลุ่ม** (บรรทัดละคน `user_id, ชื่อ`) ถ้ายังไม่มีสมาชิก จะกดอนุมัติ/ปฏิเสธหรือพิมพ์แชทไม่ได้
2. ตั้ง `goal.target_cpa` (และ `target_roas` ถ้าใช้) ใน settings เริ่มต้นเป็น 0 = ยังไม่ตั้ง ระหว่างนี้ rule `cpa_over_target` จะไม่ทำงาน และสถานะ CPA จะเป็น "-"

## ตารางในฐานข้อมูล

| ตาราง | เก็บอะไร | คีย์ |
| --- | --- | --- |
| `campaign_daily` | `/ingest/campaigns` | customer_id, campaign_id, date |
| `ad_group_daily` | `/ingest/ad-groups` | customer_id, ad_group_id, date |
| `keyword_daily` | `/ingest/keywords` | customer_id, criterion_id, ad_group_id, date |
| `search_term_daily` | `/ingest/search-terms` (แถวซ้ำในคำขอเดียวรวมกัน) | customer_id, search_term, ad_group_id, date |
| `social_daily` | `/ingest/meta/adsets`, `/ingest/tiktok/adgroups` | platform, customer_id (= account_id), entity_id, date |
| `accounts`, `ingest_runs` | `/accounts`, `/ingest/complete` | |
| `analyses` | ผลวิเคราะห์จาก `POST /analyses` (JSON ทั้งก้อนในคอลัมน์ `data`) | id |
| `proposals` | คำขอปรับทั้งใบ (คอลัมน์ `data` เป็น JSON + ประวัติ) | id |
| `summaries`, `messages` | `/summaries`, แชทกลุ่ม | |
| `api_log`, `webhooks` | ทุกคำขอที่ n8n เรียก (เก็บล่าสุด 5,000) และ webhook ที่ส่งไป n8n | |
| `kv` | token, webhook URL, สมาชิกกลุ่ม, settings | |

ingest แบบ upsert: ส่งวันเดิมซ้ำจะทับแถวเดิม ไม่เพิ่มแถว · เงินเก็บเป็นบาท (`cost_micros` หารล้านให้) · ฟิลด์ที่ไม่มีคอลัมน์ไว้รับจะเก็บใน `extra` (JSON)

เปิดดูฐานข้อมูลโดยไม่ต้องหยุด container:

```powershell
docker cp smartboss-mock:/data/smartboss.db $env:TEMP\smartboss.db
```

แล้วเปิดด้วย DB Browser for SQLite หรือ `node -e` + `node:sqlite` (ถ้า WAL ยังไม่ checkpoint ให้คัด `smartboss.db-wal` มาด้วย)

## ต่อ workflow n8n เข้า mock

1. `Workflow Config` → `smartboss_base_url` = `http://smartboss-mock:8080`
2. credential **Header Auth** ของ Smartboss: Name `Authorization` · Value `Bearer <token>` (คัด token จากหน้า **ตั้งค่า** ของ mock) token เป็นค่าสุ่มของ mock เครื่องนี้ ไม่ใช่ token จริงของ Smartboss
3. หน้า **ตั้งค่า** ของ mock → Webhook URL ให้ตรงกับ path ของ workflow ที่ใช้
   - Main: `http://n8n:5678/webhook/smartboss-ads`
   - v6: `http://n8n:5678/webhook/smartboss-ads-agent-v6`
   - v7: `http://n8n:5678/webhook/smartboss-ads-agent-v7`
   - ถ้า workflow ยังไม่ publish ให้ใช้ `/webhook-test/...` แล้วกด "Listen for test event" ใน n8n ก่อน
4. กด **ส่ง ping** ที่หน้าตั้งค่า ถ้าได้ HTTP 200 แปลว่าต่อกันได้

## หน้าเว็บมีอะไร

| แท็บ | แสดง |
| --- | --- |
| ภาพรวม | n8n ออนไลน์ไหม (เงียบเกิน 15 นาที = ออฟไลน์), heartbeat ล่าสุด, บัญชี, รอบดึงข้อมูล |
| ข้อมูลโฆษณา | KPI 7/30/90 วันเทียบช่วงก่อนหน้า, กราฟรายวัน, rule_findings, แคมเปญ/กลุ่ม/คีย์เวิร์ด/คำค้นที่เสียเงิน · Meta / TikTok · **ตัวกรอง:** แคมเปญ, กลุ่มโฆษณา (เปลี่ยนยอดรวม กราฟ และทุกตาราง) · สถานะ, มี/ไม่มี conversion, match type, ค้นหาชื่อ/id (กรองแถวในตาราง) · คลิกชื่อแคมเปญ/กลุ่มในตารางเพื่อกรองได้ |
| เปรียบเทียบ | ยอดของวันล่าสุด เทียบค่าเฉลี่ยต่อวันของช่วงที่เลือก (ปุ่ม 7 / 14 / 30 วัน, `GET /ui/compare?window=N`): การ์ด KPI, กราฟค่าใช้จ่ายพร้อมเส้นค่าเฉลี่ย, "เรื่องที่ควรดู", ตารางตัวชี้วัด และรายแคมเปญ · Google / Meta / TikTok (แทนแท็บผลวิเคราะห์เดิม) |
| คำขอปรับ | การ์ดทุกใบตามสถานะ กด ✅ อนุมัติ / ✏️ แก้ไขแล้วอนุมัติ / ❌ ปฏิเสธ → ส่ง webhook `proposal.approved` / `proposal.rejected` ที่เซ็น HMAC แล้ว |
| แชท 🤖 Ads Agent | ข้อความจากบอท (`/messages`, การ์ด, บทสรุป) และพิมพ์ในนามสมาชิกได้ → ส่ง webhook `bot.message` |
| บทสรุปจาก AI | ทุกอย่างที่ n8n ส่งมาที่ `/summaries` |
| Log API / Webhook | คำขอที่ n8n เรียก (request/response) และ webhook ที่ส่งไป n8n อ่านจากฐานข้อมูล |
| ตั้งค่า | token, webhook URL, สมาชิกกลุ่ม, settings ที่ `GET /settings` คืน, ปุ่มลบข้อมูลแต่ละชนิดในฐานข้อมูล |

## เปรียบเทียบ (`/compare`) และแจ้งเตือนเข้าแชท

endpoint นี้ **ไม่มีในเอกสาร Smartboss** เป็นข้อเสนอเพิ่มตามแบบ v8 ([docs/v8-simple-redesign.md](../docs/v8-simple-redesign.md)) ไม่ใช้ AI

| method | path | ทำอะไร |
| --- | --- | --- |
| GET | `/api/agent/ads/compare` | query: `platform` (google / meta / tiktok), `customer_id`, `date` (ไม่ส่ง = วันล่าสุดที่มีข้อมูล) ตอบ `totals` ของวันนั้น, `windows[]` (avg ต่อวัน + change_pct ของ 7/14/30 วัน), `campaigns[]`, `alerts[]`, `daily[]` |

- ค่าเฉลี่ย = ผลรวมของช่วง ÷ **จำนวนวันที่มีข้อมูลจริง** (วันที่ยังไม่ได้ดึงไม่ทำให้ค่าเฉลี่ยต่ำลง) · CTR / CPC / CPA / ROAS คิดจากผลรวมของช่วง · ช่วง baseline ไม่รวมวันที่เลือก
- `alerts` ตัดสินจากค่าเฉลี่ย `compare.alert_window` วัน (เริ่มต้น 7): หยุดใช้เงิน, ใช้เงินพุ่ง/ลด, conversion ลด, CPA เพิ่ม, CTR ลด · มีขั้นต่ำ `min_cost` / `min_impressions` กันเตือนจากตัวเลขเล็ก · `bad` = สำคัญ, `warn` = เฝ้าดู
- **แจ้งเตือนเข้าแชท:** ทุกครั้งที่ n8n เรียก `POST /ingest/complete` mock จะคำนวณเปรียบเทียบของแพลตฟอร์ม/บัญชีนั้นแล้วโพสต์ข้อความ (`kind: compare`) เข้ากลุ่ม · ถ้า `status: failed` โพสต์ `kind: alert` · response มี `chat_message_id`
- ตั้งค่าที่หน้า **ตั้งค่า** → settings `compare`: `notify` = `every` (mock: แจ้งทุกครั้งที่มีค่าใหม่) / `important` (Smartboss จริง: แจ้งเฉพาะเมื่อมี alerts) / `off` และเกณฑ์ `cost_up_pct`, `conv_drop_pct`, `cpa_up_pct`, `ctr_down_pct` ฯลฯ

## ผลวิเคราะห์ (`/analyses`)

endpoint นี้ **ไม่มีในเอกสาร Smartboss** เป็นข้อเสนอเพิ่มสำหรับเก็บผลวิเคราะห์จาก workflow ขั้นที่ 1 (`workflows/smartboss-ads-step1-sync-analyze.json`)

| method | path | ทำอะไร |
| --- | --- | --- |
| POST | `/api/agent/ads/analyses` | เก็บผลวิเคราะห์ ต้องมี `skill`, `customer_id`, `period.from/to`, `platforms[]` ตอบ `{ ok, id }` |
| GET | `/api/agent/ads/analyses` | รายการล่าสุด query: `customer_id`, `skill`, `limit` (≤100), `full=1` ให้คืนข้อมูลเต็ม |
| GET | `/api/agent/ads/analyses/:id` | ผลวิเคราะห์เต็ม |

API ยังรับและเก็บได้เหมือนเดิม (workflow Step 1 ใช้อยู่) แต่หน้าเว็บไม่มีแท็บผลวิเคราะห์แล้ว ถูกแทนด้วยแท็บ **เปรียบเทียบ** · ดูข้อมูลได้ทาง `GET /analyses`

## API ที่รองรับ

ทุก endpoint ใน `docs/smartboss-ads-api.md`: heartbeat, accounts, ingest (campaigns / ad-groups / keywords / search-terms / complete), report, search-terms, settings, summaries, proposals (สร้าง / list / get / claim / result / measurement), group, messages, typing และเพิ่ม `/ingest/meta/adsets`, `/ingest/tiktok/adgroups` ตาม `docs/meta-ads-api-contract.md` / `docs/tiktok-ads-api-contract.md`

กฎที่ mock ตรวจเหมือนของจริง:

- token ผิด → 401
- คำขอปรับผิดนโยบาย (ชนิดไม่เปิด, เกินเพดาน `max_change_pct`, ข้อมูลไม่ครบ) → 400 · ชนิด `meta_*` / `tiktok_*` ต้องมี `target_level`, `target_id`, `campaign_id` และ `before` / `proposed` ตรงตามข้อ 3 ของสัญญา Meta / TikTok · มีคำขอเป้าเดียวกันค้าง → 409 + `existing_id`
- claim ได้เฉพาะ `approved` (ไม่งั้น 409) · result ได้เฉพาะ `executing` · measurement ได้เฉพาะ `applied`
- คำขอเลย `proposal_expiry_hours` → `expired`
- กดได้ครั้งเดียว คนแรกชนะ · คนนอกกลุ่มกดไม่ได้

`/report` คิดตัวเลขเองจากข้อมูลที่ ingest เข้ามา (totals, เทียบช่วงก่อน, daily, campaigns, ad_groups, keywords, wasted_search_terms, rule_findings) เป็น rule engine อย่างง่าย ไม่ใช่สูตรเดียวกับ Smartboss จริง

## ทดสอบ

```powershell
node test.js
```

เปิด mock (ฐานข้อมูลชั่วคราว) กับตัวรับ webhook ปลอมในเครื่อง แล้วไล่ flow ทั้งหมด 45 ข้อ รวมถึงเปิดไฟล์ SQLite ตรวจว่าข้อมูลลงจริง (ไม่ต้องมี n8n หรือ Docker · ต้องใช้ Node 22.13 ขึ้นไป)
