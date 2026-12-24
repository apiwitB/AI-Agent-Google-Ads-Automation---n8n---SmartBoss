# workflows 2.1 — หน้าเว็บ Smartboss Ads + PostgreSQL (Docker Compose)


> **ขึ้นออนไลน์:** deploy หน้าเว็บ + Postgres บน Render และต่อกับ n8n ที่ https://n8n.poolvillapattayaparty.com ดู [DEPLOY-RENDER.md](DEPLOY-RENDER.md) (`render.yaml` อยู่ที่ root ของ repo)
ชุด Docker Compose ที่รวม **หน้าเว็บ** (ภาพรวม Google + Meta / Google Ads / Meta Ads / GA4 / คำขอปรับ / แชทแจ้งเตือน) กับ **PostgreSQL** ไว้ด้วยกัน
ใช้ **n8n ตัวเดิม** (`D:\n8n`) ผ่าน network `n8n_default` · แบบรวมของ v8 ดูที่ [docs/v8-simple-redesign.md](../docs/v8-simple-redesign.md)

| service | container | ทำอะไร | เปิดที่ |
| --- | --- | --- | --- |
| `postgres` | `workflows21-postgres` | PostgreSQL 16 เก็บข้อมูลทั้งหมด (volume `workflows-2-1_pgdata`) | `127.0.0.1:5433` · db/user `smartboss` |
| `web` | `workflows21-web` | หน้าเว็บ + API แบบ Smartboss (`/api/agent/ads/*`) แยกมาจาก `smartboss-mock/` แต่เก็บลง Postgres | http://localhost:8091 |

ทั้งสองพอร์ตเปิดเฉพาะเครื่องนี้ (`127.0.0.1`) ไม่ออกอินเทอร์เน็ต

## เริ่มใช้งาน

เปิด n8n (`D:\n8n`) ก่อน แล้ว:

```powershell
.\start.ps1
```

- ครั้งแรกสร้าง `.env` พร้อม `POSTGRES_PASSWORD` แบบสุ่ม (ไฟล์นี้ไม่ถูก commit)
- อ่าน `SMARTBOSS_WEBHOOK_SECRET` จาก `D:\n8n\.env` (n8n ใส่ค่าเดียวกันใน credential ชนิด Crypto ชื่อ `Smartboss Webhook Secret`)
- หยุด: `docker compose down` · ลบข้อมูลทั้งหมด: `docker compose down -v`

## ต่อกับ n8n

| ทิศทาง | URL |
| --- | --- |
| n8n → เว็บ (API) | `http://smartboss-web:8080` (ห้ามใช้ `smartboss-mock`: ชื่อนี้เป็นของ container รุ่น SQLite ถ้าเปิดอยู่ DNS จะสุ่มส่งไปผิดตัวแล้วได้ 401 token ไม่ถูกต้อง) |
| n8n → Postgres (ถ้าจะอ่าน/เขียนตารางตรง) | host `workflows21-postgres` port `5432` db `smartboss` user `smartboss` รหัสใน `.env` |
| เว็บ → n8n (webhook) | `http://n8n:5678/webhook/smartboss-ads-2-1` (W4 Execute) แก้ได้ที่หน้าตั้งค่า |

1. credential **Header Auth** ของ Smartboss ใน n8n: `Authorization: Bearer <token>` คัด token จากหน้า **ตั้งค่า** ของเว็บ (token ใหม่ ไม่ใช่ตัวเดียวกับ smartboss-mock รุ่น SQLite)
2. `smartboss_base_url` ใน workflow ต้องเป็น `http://smartboss-web:8080` (เปิด `smartboss-mock` รุ่น SQLite พร้อมกันได้ ไม่ชนกันแล้ว)
3. ข้อมูลเก่าใน SQLite ไม่ถูกย้ายมา ให้รัน workflow sync ใหม่

## Workflow n8n (โฟลเดอร์ `workflows/`)

**ใช้จริงแค่ 2 ไฟล์:**

| ไฟล์ | คืออะไร |
| --- | --- |
| [w-all-in-one.json](workflows/w-all-in-one.json) | ไฟล์หลัก: Google + Meta + GA4 + ปุ่มอนุมัติ · ตั้งค่าที่ **Workflow Config** ที่เดียว |
| [w5-error.json](workflows/w5-error.json) | แจ้งเตือนเมื่อไฟล์หลักล้ม (ต้องแยกไฟล์ แล้วตั้งเป็น Error Workflow ของไฟล์หลัก) |

ไฟล์แยกทีละงานอยู่ใน `workflows/separate/` ไว้ลองหรือซ่อมทีละงานเท่านั้น **ห้ามเปิดพร้อมไฟล์หลัก** (งานจะรันซ้ำ และ webhook ชนกัน) · รายละเอียดแต่ละงานอยู่ในตารางนี้ สร้างด้วย `node workflows-2.1/build.js` (ห้ามแก้ JSON ตรงๆ ให้แก้ `build.js`, `code/`, `prompts/` แล้ว build ใหม่) · **ทุก node มี sticky note คำอธิบายภาษาคนวางข้างๆ บนผัง** (สีตามกุญแจ: เขียว=ตั้งค่า น้ำเงิน=ดึงข้อมูล ม่วง=AI แดง=แก้ Google ส้ม=แจ้งข้อผิดพลาด) แก้ข้อความที่ `code/node-notes.js` (เพิ่ม node ใหม่ต้องเพิ่มคำอธิบาย ไม่งั้น build ไม่ผ่าน)

| ไฟล์ | workflow | trigger | AI | เขียน Google Ads |
| --- | --- | --- | --- | --- |
| [w1-sync.json](workflows/separate/w1-sync.json) | W1 Sync | ทุกวัน 06:00 + Manual | ❌ | ❌ อ่านอย่างเดียว |
| — | W2 Compare | (เว็บทำเองตอน W1 เรียก `/ingest/complete`) | ❌ | ❌ |
| [w3-weekly-ai.json](workflows/separate/w3-weekly-ai.json) | W3 Weekly AI | จันทร์ 08:00 + Manual | ✅ 3 ตัว | ❌ `validateOnly: true` เท่านั้น |
| [w4-execute.json](workflows/separate/w4-execute.json) | W4 Execute | Webhook `smartboss-ads-2-1` (ปุ่มอนุมัติ) | ❌ | ✅ node `Mutate Google Ads` ที่เดียว |
| [w8-meta-ai.json](workflows/separate/w8-meta-ai.json) | W8 Meta Weekly AI | จันทร์ 08:30 + Manual | ✅ 3 ตัว | ❌ ไม่ต่อ Meta / Google เลย |
| [w9-advisor.json](workflows/separate/w9-advisor.json) | W9 AI แนะนำรวม | จันทร์ 09:00 + Manual | ✅ 1 ตัว | ❌ แนะนำอย่างเดียว ไม่สร้างการ์ด |
| [w5-error.json](workflows/w5-error.json) | W5 Error | Error Trigger | ❌ | ❌ |

- **W1 Sync**: ดึง campaign / ad group / keyword / search term ย้อนหลัง `sync_days` (35) → `/ingest/*` → `/ingest/complete` แล้วเว็บเปรียบเทียบ 7/14/30 วันและโพสต์เข้าแชทเอง · เก็บ resource ของงบ (`budget_resource`) ไว้ให้ W3 ด้วย
  - ท้ายแถวดึง **ประวัติการแก้ไข** (`change_event` อ่านอย่างเดียว 28 วันล่าสุด) → `POST /ingest/google-changes` → หน้า Google Ads แท็บ "ประวัติการแก้ไข" + ป้ายเตือนบอกว่าใครหยุดแคมเปญ เมื่อไหร่ · เก็บสะสมในฐานข้อมูล · ดึงไม่ได้ไม่ทำให้ sync ล้ม · มีอีเมลคนแก้ จึงไม่ส่งให้ AI และเว็บออนไลน์ต้องตั้ง `UI_PASSWORD`
  - import ไฟล์หลักไปแล้ว: copy `workflows/separate/paste-google-change-history.json` ไปวางบนผัง แล้วลากเส้นจาก `Complete Sync` มาที่ `Fetch Change History`
- **W3 Weekly AI**: อ่าน `/report` 30 วันเต็มถึงเมื่อวาน (ไม่นับวันนี้) + `/compare` → **AI Analyst** → **AI Optimizer** → **AI Reviewer** (ไม่ผ่านส่งกลับแก้ ≤ `max_revisions` รอบ) → **Check Proposals** (โค้ด ไม่ใช้ AI: ค่าเดิมมาจากข้อมูลจริง, งบ ±30%, คำเชิงลบต้องเป็นคำค้นจริง, ตัวเลขในเหตุผลต้องอยู่ในข้อมูล, คะแนน) → **Validate With Google** (`validateOnly: true` ตายตัว) → การ์ด `/proposals` → บทสรุป `/summaries`
  - คะแนน = คะแนน Reviewer − 30 (คลิก < `min_clicks`) − 20 (เปลี่ยน > 20%) → **≥ 80 การ์ด ⭐ แนะนำ** · 50–79 การ์ดปกติ · < 50 ไม่ส่ง (อยู่ในบทสรุป) · **ทุกการ์ดต้องกดอนุมัติ** ไม่มีการปรับเอง
  - ข้อมูลที่ AI ได้: ยอดรวม 30 วันต่อแคมเปญ/คีย์เวิร์ด/คำค้น + ค่าเฉลี่ยต่อวัน 7 วันล่าสุดต่อแคมเปญ (`last_7d_avg_per_day`) + ทั้งบัญชีเทียบ 30 วันก่อนหน้า + วันล่าสุดเทียบค่าเฉลี่ย 7/14/30 วัน
  - ข้อเสนอแต่ละข้อมี **แผน** (`plan_th`), **เหตุผล** (`reason_th`), **อ้างอิง** (`references`: AI เลือกแค่แหล่ง เช่น `campaign.cpa`, `account.cpa` แล้วโค้ดเติมค่าจริงจากข้อมูล รายการแหล่งอยู่ที่ `REF_SOURCES` ใน `code/w3-proposals.js`) และ **สิ่งที่ต้องติดตาม** (`follow_up_th`) · การ์ดในเว็บ/แชทแสดงครบทั้ง 4 ส่วน · ตัวเลขในข้อความต้องอยู่ในข้อมูลของแคมเปญนั้น ทั้งบัญชี หรือแนวโน้ม
  - ชนิดที่ AI เสนอได้: แคมเปญ `set_campaign_budget` · กลุ่มโฆษณา `pause_ad_group` · คีย์เวิร์ด `pause_keyword`, `add_negative_keywords`, **`add_keywords`** (คำค้นที่ได้ลูกค้าดี → คีย์เวิร์ด PHRASE), **`set_keyword_bid`** (เฉพาะ Manual CPC) · โฆษณา `pause_ad` · `pause_campaign` ปิดไว้ (ตกลง 2026-12-18) · โค้ดกันหยุดจนไม่เหลือ · W1 ดึงข้อมูลโฆษณาและ bid คีย์เวิร์ดด้วย · โมเดล `gpt-6.1-sol` · prompt ใน `prompts/`
- **W4 Execute**: ตรวจลายเซ็น HMAC → `kill_switch` → `/claim` → อ่านค่าจริง → เทียบ before (ไม่ตรง = stale) → **Mutate Google Ads** → อ่านกลับ → `/result` (เก็บคำสั่งที่ยิงไว้ด้วย) · โค้ดส่วนนี้คัดจาก v7 ที่ทดสอบแล้ว
  - `execute_mode = validate_only` (ค่าเริ่มต้น) Google แค่ตรวจ ไม่แก้จริง · `live` แก้จริงเฉพาะบัญชีใน `allowed_customer_ids`
- **W9 AI แนะนำรวม**: อ่านบทสรุปของ W3 และ W8 การ์ดที่รออนุมัติ ยอดรวม และยอดกด LINE จาก `GET /weekly-review` → AI 1 ตัว → โค้ดตรวจตัวเลขและการ์ดที่อ้าง → ส่งคำแนะนำ 1 ข้อความเข้าแชท · ไม่เทียบความคุ้มหรือย้ายงบข้ามฝั่ง (นับผลคนละแบบ และลิงก์ Meta ยังไม่มี UTM) · ผลเก่าเกิน 6 วันไม่นับ · ปิดด้วย `enable_advisor`
- **W5 Error**: W1 ล้ม → `/ingest/complete` status failed (เว็บโพสต์ ⚠️ เอง) · W3/W4 ล้ม → โพสต์ข้อความเข้าแชท

### 🧪 โหมดจำลอง (`google_write_mode`) — ตอนนี้เปิดอยู่

**ทำไม:** service account ที่ n8n ใช้มีสิทธิ์ **อ่านอย่างเดียว** ในบัญชี Google Ads เรียกอะไรที่เป็นการเขียนไม่ได้เลย แม้แค่ `validateOnly: true` ก็ได้ `403 authorizationError: ACTION_NOT_PERMITTED` (ทดสอบ 2026-12-15) จึงจำลองส่วนที่เขียนไว้ก่อน ส่วนที่อ่านยังใช้ข้อมูลจริง

| ค่า `google_write_mode` (ใน `Workflow Config` ของ W3 และ W4) | W3 ก่อนสร้างการ์ด | W4 หลังกดอนุมัติ |
| --- | --- | --- |
| `simulate` **(ค่าเริ่มต้น)** | `Simulate Validate` ไม่ส่งอะไรไป Google · การ์ดมี `simulated: true` + ป้าย 🧪 ในเว็บ/แชท · บทสรุปบอกจำนวนข้อที่ยังไม่ได้ตรวจ | claim → **อ่านค่าจริง** → เทียบ before (stale ยังทำงาน) → `Result: Simulated` → `/result` status `simulated` เก็บคำสั่งที่จะยิงไว้ใน `result.request` · **ไม่เรียก Mutate Google Ads** |
| `google` | `Validate With Google` (`validateOnly: true`) เหมือนเดิม | ใช้ `execute_mode` (`validate_only` / `live`) เหมือนเดิม |

เว็บ 2.1 รับสถานะใหม่ `simulated` (แสดง "จำลองสำเร็จ" และโพสต์ 🧪 ในแชท) · ปุ่มกรอง "สำเร็จ/จำลอง" ในหน้าคำขอปรับ

**ต่อยอดเมื่อได้สิทธิ์เขียน:**
1. ให้เจ้าของบัญชีเพิ่มสิทธิ์ service account เป็น **Standard** ขึ้นไป (Google Ads → Admin → Access and security) · ช่วงเดโมควรเป็น **test account** ไม่ใช่บัญชีจริง (กฎเหล็กข้อ 9)
2. เปลี่ยน `google_write_mode` เป็น `google` ใน `build.js` (2 จุด: config ของ W3 และ W4) แล้ว `node workflows-2.1/build.js` และ import ใหม่ (หรือแก้ใน `Workflow Config` ใน n8n ตรงๆ)
3. รัน W3 ดูว่า `Validate With Google` ผ่าน → อนุมัติการ์ด → W4 ยังอยู่ `execute_mode = validate_only` (Google ตรวจแต่ไม่แก้) → พอมั่นใจค่อยตั้ง `live` + `allowed_customer_ids`
4. ถ้าจะเลิกโหมดจำลองถาวร ลบ node `Simulate Google Write?`, `Simulate Validate`, `Result: Simulated`, `Report Simulated` และ sticky 🧪 ใน `build.js` (ค้นคำว่า `google_write_mode`) แล้วตัดสถานะ `simulated` ในเว็บได้

### Import เข้า n8n

1. n8n → Workflows → Import from File: `w5-error.json` แล้วตามด้วย `w-all-in-one.json` · ถ้ามี workflow 2.1 ตัวเก่าเปิดอยู่ ให้ปิดก่อน
2. ผูก credential:
   - **Smartboss Ads API** (Header Auth: `Authorization` = `Bearer <token จากหน้าตั้งค่าเว็บ 2.1>`) ทุก node ที่เรียกเว็บ
   - **Google**: ชนิด Google Service Account API ชื่อ `Google Service Account account` (เปิด "Set up for use in HTTP Request node" + scope `https://www.googleapis.com/auth/adwords`) · ชื่อตรงแล้ว import จะผูกให้ทั้ง 10 node เอง ไม่ตรงต้องเลือกเองที่ `Fetch *`, `Validate With Google`, `Read Current Value`, `Mutate Google Ads`, `Read Back Value`
   - **OpenAI** ชื่อ `OpenAI account` ที่ `OpenAI Model (Analyst / Optimizer / Reviewer)`
3. ใส่ค่าใน `Workflow Config` ของไฟล์หลัก: `smartboss_base_url`, `customer_id` (+ `login_customer_id` ถ้าผ่าน MCC), `meta_ad_account_ids`, `ga4_property_id` · ช่วงเดโมใช้ **test account** เท่านั้น
4. ตั้ง **W5** เป็น Error Workflow ใน Settings ของ W1, W3, W4
5. เว็บ 2.1 ตั้ง Webhook URL เป็น `http://n8n:5678/webhook/smartboss-ads-2-1` แล้ว (ถ้า W4 ยังไม่ publish ให้ใช้ `/webhook-test/...` ชั่วคราว)
6. publish W4 ก่อน แล้วรันแถว Google (กด Execute ที่ node `Daily 06:00`) → ดูหน้าภาพรวม / แชท → รันแถว AI (`Weekly Monday 08:00`) → ดูการ์ด → กดอนุมัติ → W4 ทำงาน (validate_only)

### ทดสอบ workflow

```powershell
node workflows-2.1/build.js; node workflows-2.1/test-workflows.js
```

เปิดเว็บ 2.1 ในโปรเซสกับฐานข้อมูลชั่วคราว ใส่ข้อมูลตัวอย่าง แล้วรันโค้ดใน Code node ของ W3 / W4 / W5 จริงโดยจำลองคำตอบของ AI และ Google (16 ข้อ) · ยังไม่ได้ลองใน n8n จริง

## ข้อมูลใน Postgres

ตารางเหมือนรุ่น SQLite ทุกตัว (ดู `smartboss-mock/README.md` → ตารางในฐานข้อมูล): `campaign_daily`, `ad_group_daily`, `keyword_daily`, `search_term_daily`, `social_daily`, `accounts`, `ingest_runs`, `analyses`, `proposals`, `messages`, `summaries`, `webhooks`, `api_log`, `kv`

- เว็บสร้างตารางเองตอนเริ่ม (`CREATE TABLE IF NOT EXISTS`) ไม่ต้องรัน SQL เอง
- `date` เก็บเป็นข้อความ `YYYY-MM-DD` · เงินเป็นบาท · ตัวเลขเป็น `DOUBLE PRECISION` / `BIGINT`
- ค่าใน `kv` (token, settings, สมาชิกกลุ่ม) web อ่านเข้าหน่วยความจำตอนเริ่ม ถ้าแก้ตาราง `kv` ตรงๆ ต้อง restart `web` · และรัน `web` ได้ตัวเดียว

```powershell
docker exec -it workflows21-postgres psql -U smartboss -d smartboss
```

## หน้าเว็บ

**ภาพรวม** (Google Ads กับ Meta Ads วางคู่กัน + รออนุมัติ + เรื่องที่ควรดู + คำแนะนำจาก AI), **Google Ads** `#data/google`, **Meta Ads** `#data/meta` · ช่วงวัน 7/14/30/90 เลือกครั้งเดียวใช้ทุกหน้า นับถึงเมื่อวาน วันที่ดึงข้อมูลแล้วแต่ไม่มีโฆษณาวิ่งนับเป็น ฿0 · GA4, คำขอปรับ (กดการ์ดเปิด **หน้ารายละเอียด** `#proposal/<id>` แบบรายงาน: สรุปภาษาคน (โค้ดเขียนจากตัวเลขจริง) → ตัวชี้วัดสี 🟢🟡🔴 เทียบแคมเปญ/ทั้งบัญชี → แผนปฏิบัติ → กราฟรายวัน → 🔍 ตรวจสอบความถูกต้อง (คิดตัวเลขอ้างอิงใหม่พร้อมสูตร, ตัวเลขดิบ, คำสั่ง Google, ประวัติ) → คำอธิบายตัวชี้วัด · ข้อมูลจาก `GET /ui/proposals/<id>/context`), **แชท** (บอทโพสต์ผลเทียบทุกครั้งที่ n8n เรียก `/ingest/complete` ตั้งเป็นแจ้งเฉพาะเรื่องสำคัญได้ที่ ตั้งค่า → `compare.notify`), บทสรุปจาก AI, Log, ตั้งค่า

## ทดสอบ

ต้องเปิด compose ไว้ (ใช้ Postgres ที่ `127.0.0.1:5433`) เทสต์จะสร้างฐานข้อมูลชั่วคราว `sbtest_<เวลา>` แล้วลบทิ้ง ไม่แตะข้อมูลจริง

```powershell
cd web; npm install; node test.js
```

ผ่านครบทุกข้อเมื่อขึ้น "ผ่าน N ข้อ" · ใช้ Postgres ตัวอื่นได้ด้วย `$env:TEST_ADMIN_URL = "postgres://user:pass@host:port/db"`

## โครงไฟล์

```
workflows-2.1/
  build.js             สร้าง workflows/*.json (W1 W3 W4 W5)
  test-workflows.js    เทสต์ Code node ของ workflow (13 ข้อ)
  workflows/           ไฟล์ JSON สำหรับ import เข้า n8n
  code/w3-proposals.js โค้ดตรวจข้อเสนอของ W3 (ไม่ใช้ AI)
  prompts/             prompt ของ AI Analyst / Optimizer / Reviewer
  docker-compose.yml   postgres + web
  start.ps1            สร้าง .env แล้ว docker compose up -d --build
  .env.example         ตัวอย่างค่า (.env จริงไม่ commit)
  web/
    server.js          API + หน้าเว็บ (Postgres ผ่าน pg)
    public/            HTML / JS / CSS
    test.js            เทสต์ 45 ข้อ
    Dockerfile, package.json
```

## GA4 (W6) · แยกจากข้อมูลโฆษณา

`workflows/separate/w6-ga4.json` ดึง GA4 ทุกวัน 07:00 (ย้อนหลัง `ga4_days` = 30 · เก็บ แหล่งที่มา/แคมเปญ/หน้าแรก, key event ตามชื่อ, อุปกรณ์, คนใหม่/เก่า, จังหวัด/เมือง, เวลาบนเว็บ) → `POST /ingest/ga4` → ตาราง `ga4_daily` → หน้าเว็บ "พฤติกรรมบนเว็บ (GA4)" · ไม่มี AI ไม่รวมกับยอด Google Ads

ตั้งค่าก่อนรันครั้งแรก:
1. import `w6-ga4.json` แล้วใส่ `ga4_property_id` (ตัวเลข) ใน Workflow Config · ห้ามเขียนเลขลงไฟล์ใน repo
2. GA4 → Admin → Property access management: เพิ่มอีเมล service account ของ GA4 เป็น Viewer
3. Cloud project: เปิด Google Analytics Data API
4. n8n สร้าง credential แยกชื่อ `Google Service Account account 2 GA4` ชนิด Google Service Account API (คนละตัวกับของ Google Ads): ใส่ email + private key · เปิด Set up for use in HTTP Request node · scope `https://www.googleapis.com/auth/analytics.readonly` · ลองสิทธิ์ก่อนได้ด้วย `node test/ga4.mjs`
5. ตั้ง Error Workflow เป็น W5

**กด LINE:** W6 ดึงยอดกดลิงก์ `lin.ee/` แยกตามลิงก์จาก GA4 → `POST /ingest/ga4-line` · นับเป็นลูกค้าเฉพาะลิงก์ใน `line_customer_links` (key event `Add LINE` ใน GA4 นับแค่ลิงก์เดียว จึงไม่ครบ) · มีลิงก์ LINE ใหม่บนเว็บต้องเพิ่มใน Workflow Config

**Tag บนเว็บ:** ใส่ `gtm_container_id` (GTM-XXXX) ใน Workflow Config และเพิ่ม scope `https://www.googleapis.com/auth/tagmanager.readonly` ใน credential เดิม → `POST /ingest/gtm` → ตาราง "Tag ที่ติดบนเว็บ" พร้อมเตือน tag ที่อาจนับซ้ำ, ส่งเข้า GA4 หลายตัว, หรือ event ที่หยุดนับ

ถ้าโดเมนใน GA4 ไม่ตรงกับโดเมนที่โฆษณาพาคนไป (เกินครึ่งของ session) หน้าเว็บจะติดป้าย "ข้อมูลทดสอบ"

## AI ของ Meta (W8 + แถว Meta ใน W4)

ใช้วง AI เดียวกับ Google (Analyst → Optimizer → Reviewer → โค้ดตรวจกฎ + คะแนน) แต่ **รันแยกกัน** เพราะผลลัพธ์คนละแบบ: Google นับ conversion ส่วน Meta นับคนเริ่มแชท ต้นทุนต่อหน่วยจึงเอามาเทียบกันไม่ได้

- **ใช้ร่วม**: `aiLoop()` ใน `build.js`, `prompts/reviewer.md`, และ `finishCard` / `rankCards` ใน `code/w3-proposals.js`
- **แยก**: `prompts/meta-analyst.md`, `prompts/meta-optimizer.md`, `code/w8-meta-proposals.js`
- W8 อ่านข้อมูลที่ W7 ดึงไว้บนเว็บ (`GET /report?platform=meta`) ไม่ต้องใส่เลขบัญชีหรือ token · ข้อมูลเก่าเกิน 3 วัน หรือ W7 รอบล่าสุดล้ม = ไม่เรียก AI
- เสนอได้ 4 แบบ เฉพาะรายการที่เปิดอยู่: ปรับงบแคมเปญ / ปรับงบชุดโฆษณา (±30%) / หยุดชุดโฆษณา / หยุดโฆษณา · ไม่เสนอหยุดตัวสุดท้ายที่เปิดอยู่
- กดอนุมัติแล้ว W4 อ่านค่าจริงจาก Meta (GET) เทียบกับตอนเสนอ แล้วทำตาม `meta_write_mode` (แยกจาก `google_write_mode`)
  - `simulate` (ค่าเริ่มต้น) ไม่ส่งอะไรไป Meta · `validate_only` ให้ Meta ตรวจคำสั่งโดยไม่แก้ · `live` แก้จริง · ค่าอื่น = จำลอง
  - สองแบบหลังทำเฉพาะบัญชีใน `meta_allowed_account_ids` (ใส่ใน n8n เท่านั้น) · node เดียวที่เขียนคือ **Write Meta Ads** แล้วอ่านกลับมายืนยัน ถ้าค่าไม่เปลี่ยน = ไม่สำเร็จ
  - **ก่อนเปิด:** token ปัจจุบันเป็น `ads_read` ต้องออก token ที่มี `ads_management` และให้ system user จัดการแคมเปญในบัญชีนั้นได้ · ลองทีละบัญชี `validate_only` → `live` กับงบเล็กๆ ก่อน · **ยังไม่เคยส่งจริง** ทดสอบด้วยคำตอบจำลองเท่านั้น
- อยู่ในไฟล์หลักแล้ว ต้องผูก credential **OpenAI** และ **Facebook Graph account** ก่อน n8n ถึงจะยอมให้เปิดใช้

## Meta (W7) · Facebook / Instagram อ่านอย่างเดียว

`workflows/separate/w7-meta.json` ดึงทุกบัญชีใน `meta_ad_account_ids` ทุกวัน 07:30 (ย้อนหลัง `meta_days` = 30) → `POST /ingest/meta/adsets` → หน้าเว็บ เมนู Meta Ads (แยกตามบัญชี)

- **บัญชีจริง:** ทุกคำขอไป Meta เป็น GET · `build.js` ไม่ผ่านถ้ามี node อื่นนอกจาก Write Meta Ads (แถวอนุมัติ) เรียก graph.facebook.com ด้วย method อื่น · token ใช้สิทธิ์ `ads_read` อย่างเดียว
- credential ชื่อ `Facebook Graph account` ชนิด Facebook Graph API · เลขบัญชีใส่ใน n8n เท่านั้น
- `meta_result_action_types` = action ที่นับเป็น Results ดูชื่อจริงได้จากตาราง "คนทำอะไรหลังเห็นโฆษณา"
- แท็บ "ข้อมูลที่ได้" ในหน้า Meta บอกว่าข้อมูลไหน Meta ให้จริง / ว่าง / ปฏิเสธ จากคำตอบรอบล่าสุด · ช่วงยาวแบ่งถามทีละ 30 วัน (`meta_days` สูงสุด 90)
- `enable_meta_details` ดึงเพิ่ม: เป้าหมายแคมเปญ วิธีประมูล สิ่งที่ให้ Meta หา สถานะเรียนรู้ กลุ่มเป้าหมาย คนที่เห็น/ความถี่, โฆษณาแต่ละชิ้น (ข้อความ รูป คุณภาพ วิดีโอ), อายุ/เพศ, ตำแหน่ง, จังหวัด, ช่วงเวลา → `POST /ingest/meta/details`
- บัญชีที่ดึงไม่ได้ไม่ทำให้บัญชีอื่นล้ม แต่รอบนั้นขึ้น failed พร้อมเลขบัญชี
