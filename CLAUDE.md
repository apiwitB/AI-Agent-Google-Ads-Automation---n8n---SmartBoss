# CLAUDE.md — Smartboss Ads Agent

ไฟล์นี้คือกฎและบริบทของโปรเจค ให้ AI agent (Claude Code, Codex, n8n Agent ฯลฯ) อ่านก่อนเริ่มงานทุกครั้ง

## 1. โปรเจคนี้คืออะไร

**Smartboss Ads Agent** เป็นเดโมแนวคิดของระบบ AI ที่ช่วยดูแล Google Ads ผ่านแชทใน Smartboss

> AI วิเคราะห์ Google Ads → ส่ง **การ์ดขออนุมัติ** เข้าแชทส่วนตัวใน Smartboss → ผู้ใช้กด **อนุมัติ** → ระบบปรับ Google Ads ให้อัตโนมัติ → ผู้ใช้ **พิมพ์สั่งบอท** ได้ด้วยภาษาธรรมชาติ

### ความสามารถหลัก (MVP)
1. **วิเคราะห์ (Analyze)**: ดึงข้อมูล campaign / ad group / keyword / search term จาก Google Ads ตามรอบเวลา แล้วให้ LLM หาจุดที่ควรปรับ
2. **ขออนุมัติ (Approval Card)**: แปลงคำแนะนำแต่ละข้อเป็นการ์ด แล้วส่งเข้าแชทส่วนตัวของเจ้าของบัญชีใน Smartboss
3. **ลงมือ (Execute)**: เมื่อกดอนุมัติ ระบบเรียก Google Ads API ไปปรับให้ แล้วตอบผลกลับในแชท
4. **สั่งงานด้วยแชท (Chat Command)**: ผู้ใช้พิมพ์ เช่น "สรุปยอดเมื่อวาน", "หยุดแคมเปญ X", "เพิ่มงบแคมเปญ Y 20%" แล้วบอทตอบหรือสร้างการ์ดขออนุมัติ

## 2. สถาปัตยกรรม

```
 ┌──────────────┐   schedule/cron   ┌───────────────────────────┐
 │ Google Ads   │◄──── GAQL ───────│ n8n: Analyze workflow      │
 │ API          │                  │  - ดึง metrics              │
 │              │                  │  - LLM วิเคราะห์ → JSON      │
 │              │                  │  - บันทึก proposal (pending) │
 │              │                  └────────────┬──────────────┘
 │              │                               │ ส่งการ์ด
 │              │                  ┌────────────▼──────────────┐
 │              │                  │ Smartboss (แชทส่วนตัว)     │
 │              │                  │  [อนุมัติ] [ปฏิเสธ] [แก้ไข]   │
 │              │                  └────────────┬──────────────┘
 │              │                    webhook (callback / ข้อความ)
 │              │                  ┌────────────▼──────────────┐
 │              │◄── mutate ───────│ n8n: Approval / Chat flow │
 └──────────────┘                  │  - ตรวจสิทธิ์ + สถานะ        │
                                   │  - Execute + log ผล        │
                                   └───────────────────────────┘
```

| ส่วน | หน้าที่ |
|---|---|
| **n8n** | orchestrator หลัก: schedule, webhook, เรียก API, เรียก LLM |
| **Google Ads API** | REST `v26` ผ่าน **HTTP Request node** + credential `Google Ads OAuth2 API` (node Google Ads ในตัวอ่านได้แค่ campaign) อ่านด้วย GAQL (`googleAds:search`), เขียนด้วย `mutate` รายละเอียดอยู่ใน skill `google-ads-api` |
| **LLM** | วิเคราะห์ข้อมูล + ตีความคำสั่งแชท ต้องตอบเป็น JSON ตาม schema เท่านั้น |
| **Smartboss** | ช่องทางแชท: ส่งการ์ด, รับการกดปุ่ม, รับข้อความผ่าน webhook |
| **Data store** | n8n Data Table (ช่วงเดโม) เก็บ proposals, action log, mapping user ↔ ad account |

## 3. Workflow ที่ต้องมี

API ของ Smartboss อยู่ที่ [docs/smartboss-ads-api.md](docs/smartboss-ads-api.md) (Smartboss เก็บข้อมูล, คิด KPI, ถือ proposal และส่งการ์ดเข้ากลุ่ม "Ads Agent" เอง n8n ไม่ต้องมี Data Table ของตัวเอง)

| ชื่อ workflow (ใน n8n) | Trigger | หน้าที่ | สถานะ |
|---|---|---|---|
| **Main** `Smartboss Ads - Main (Jobs + AI + Execute)` id `SbAdsMainFlow001` export: [workflows/smartboss-ads-main.json](workflows/smartboss-ads-main.json) | Sync 06:00 (สำเร็จแล้วเรียก Analyze ต่อ), Heartbeat 5 นาที, Measure 07:00, Backlog 5 นาที + ตอน n8n เริ่ม/publish (`n8n Started Or Published`), Webhook `smartboss-ads`, `Called By Self (Backlog / AI Tool)` (event `proposal.approved` / `proposal.validate` / `job.analyze`) · `Analyze 06:30 Trigger` ปิดไว้เป็นสำรอง | ทุก trigger → `Workflow Config` → router ต่อโซน 3 ตัว (`Route sync`, `Route AI flow`, `Route google ads` แต่ละตัว 1 output ต่อ 1 งาน ตรวจ trigger + สวิตช์ `enable_*`) แล้วแยกเป็น 7 แถวงาน 3 โซน: 🟦 ไม่มี AI อ่านอย่างเดียว (Sync, Heartbeat, Measure) · 🟪 มี AI ไม่เขียน Ads (Analyze, Chat) · 🟥 ไม่มี AI แตะ Google Ads (Backlog, Execute/Validate: `/claim` → อ่านค่าจริง → เทียบ before → mutate → `/result`) | สร้างแล้ว (demo, ยังไม่ publish) |
| **Step 1** `Smartboss Ads - Step 1 Sync + Analyze` export: [workflows/smartboss-ads-step1-sync-analyze.json](workflows/smartboss-ads-step1-sync-analyze.json) (สร้างด้วย `node scripts/build-step1-workflow.js`) | Manual, Schedule 06:00 | ทำทีละขั้น ขั้นที่ 1: ดึง Google Ads (อ่านอย่างเดียว `searchStream`) → `/ingest/*` → `/report` → วิเคราะห์ตาม skill `ad-performance-report` (rules ไม่ใช้ AI, โค้ด `workflows/code/ad-performance-analyze.js`) → **AI Recommend** เขียนคำแนะนำ + executive summary (อ่านอย่างเดียว ไม่มี tool, ตรวจตัวเลขด้วยโค้ด, ดู `docs/step1-ai-recommend.md`) → `POST /analyses` · การปรับค่า (proposal) ไม่อยู่ใน Step 1 ใช้ v6 · ทดสอบ `node tests/check_step1.js` และ `node tests/check_ai_recommend.js` · ไฟล์รวม 2 platform: `workflows/Smartboss-Ads-Step1-Sync + Analyze-2platform.json` (export จาก n8n, ใส่ AI ด้วย `node scripts/add-ai-recommend.js`) | สร้างแล้ว (ยังไม่ import) |
| **Step 1 TikTok** `Smartboss Ads - Step 1 TikTok Sync + Analyze` export: [workflows/smartboss-ads-step1-tiktok-sync-analyze.json](workflows/smartboss-ads-step1-tiktok-sync-analyze.json) (สร้างด้วย `node scripts/build-step1-tiktok-workflow.js`) | Manual, Schedule 15:00 เวลาไทย | อ่าน TikTok แบบ read-only → `/ingest/tiktok/adgroups` → `/ingest/complete` → วิเคราะห์แบบ rules จาก Basic Report สองช่วง (ช่วงละไม่เกิน 30 วัน) → AI Recommend (อ่านอย่างเดียว) → `POST /analyses` · ไม่มีการเขียน TikTok Ads · endpoint Smartboss ตามสัญญาร่าง `docs/tiktok-ads-api-contract.md` | สร้างแล้ว (ยังไม่ import; ต้องเปิด endpoint Smartboss ก่อน) |
| **v7** `Smartboss Ads Agent v7 - Google (mock)` export: [workflows/smartboss-ads-agent-v7.json](workflows/smartboss-ads-agent-v7.json) (สร้างด้วย `node scripts/build_v7.js` จาก v6 + ไฟล์ 2platform) | Manual, Daily 06:00, Heartbeat 5 นาที, Budget Guard ทุกชั่วโมง, Webhook `smartboss-ads-agent-v7` | v6 เฉพาะ Google + แถว Step 1 (sync/วิเคราะห์/AI Recommend) ต่อ smartboss-mock · ไม่มีทางปรับเองของ AI · `execute_mode = validate_only` เป็นค่าเริ่มต้น · ดู [docs/v7-google-mock.md](docs/v7-google-mock.md) · ทดสอบ `node tests/check_v7.js` | สร้างแล้ว (ยังไม่ import) |
| **workflows 2.1** (Docker Compose) [workflows-2.1/](workflows-2.1/README.md) | `.\start.ps1` | หน้าเว็บ Smartboss (ภาพรวม / ข้อมูล / แชทแจ้งเตือนเทียบ 7·14·30 วัน) + PostgreSQL 16 ใน compose เดียว ใช้ n8n เดิมผ่าน network `n8n_default` (workflow เรียกเว็บที่ `http://smartboss-web:8080` ห้ามใช้ `smartboss-mock` เพราะชนกับ container รุ่น SQLite แล้วได้ 401 สลับกัน) · เว็บ http://localhost:8091 · Postgres 127.0.0.1:5433 · ทดสอบ `node workflows-2.1/web/test.js` · workflow n8n **ใช้จริง 2 ไฟล์**ใน `workflows-2.1/workflows/`: `w-all-in-one.json` (Google + Meta + GA4 + ปุ่มอนุมัติ + W9 AI แนะนำรวมที่อ่านผลของ AI 2 ฝั่ง ไม่สร้างการ์ด ตั้งค่าที่ `Workflow Config` จุดเดียว) และ `w5-error.json` · ไฟล์แยกทีละงานอยู่ใน `workflows/separate/` ห้ามเปิดพร้อมกัน (สร้างด้วย `node workflows-2.1/build.js`, ทดสอบ `node workflows-2.1/test-workflows.js`) · W8 Meta Weekly AI ใช้วง AI เดียวกับ W3 แต่ข้อมูล/prompt/กฎแยกของ Meta (`workflows-2.1/code/w8-meta-proposals.js`) อนุมัติแล้ว W4 อ่านค่าจริงเทียบ แล้วทำตาม `meta_write_mode` (ค่าเริ่มต้น `simulate` = ไม่ส่งอะไร · `validate_only` · `live` เฉพาะบัญชีใน `meta_allowed_account_ids`) node เดียวที่เขียน Meta คือ `Write Meta Ads` · **โหมดจำลอง** `google_write_mode = simulate` (ค่าเริ่มต้น) เพราะ service account มีสิทธิ์อ่านอย่างเดียว (403 ACTION_NOT_PERMITTED แม้ validateOnly) W3/W4 ไม่เรียก Google :mutate เลย วิธีเปลี่ยนเป็น `google` อยู่ใน workflows-2.1/README.md · deploy ออนไลน์: Render Blueprint `render.yaml` **แผนฟรี** (web Node + Postgres ฟรีหมดอายุ 30 วัน ต้องสำรองแล้วสร้างใหม่ตามคู่มือข้อ 5) ต่อกับ n8n `https://n8n.poolvillapattayaparty.com` ดู [workflows-2.1/DEPLOY-RENDER.md](workflows-2.1/DEPLOY-RENDER.md) · หน้าเว็บบนโดเมนจริงต้องตั้ง `UI_PASSWORD` | compose รันแล้ว · workflow import แล้ว · Render deploy แล้ว https://smartboss-ads-web.onrender.com (ตรวจ 2026-12-24) |
| **C** `Smartboss Ads C - AI Usage and Cost Log` | Schedule 08:00 ทุกวัน | อ่าน token ของ node `OpenAI Model (...)` จาก execution ของ Main ผ่าน n8n API คิดค่าตาม `price_table` เก็บลง Data Table `ads_ai_usage` (กันซ้ำด้วย `usage_key`) แล้วโพสต์สรุป 24 ชม. ที่ `/summaries` ต้องมี credential `n8n API Key` | สร้างแล้ว (ยังไม่เปิด) |
| **D** `Smartboss Ads D - Error Notifier` | Error Trigger (เป็น error workflow ของ Main, C) | โพสต์ error เข้ากลุ่ม (ไม่เกิน 1 ครั้งต่อชั่วโมงต่อ node) และตั้ง sync failed ผ่าน `/ingest/complete` | สร้างและ publish แล้ว |

หมายเหตุ: ใน Main แยก Analysis Agent (อ่านอย่างเดียว ตอบ JSON) กับ Optimization Agent (ตัวเดียวที่มี `propose_change`) tool `propose_change` / `chat_propose_change` เรียก Main เอง (event `proposal.validate` ตั้งตายตัว) เพื่อตรวจ `validateOnly: true` กับ Google ก่อนสร้างการ์ด ไม่มีเส้นจาก node AI เข้าโซนแดง Backlog เรียก Main เองทีละใบ (`mode: each`) มี Kill Switch (`kill_switch` ใน `Workflow Config`) ก่อน claim ส่ง `payload_hash` กลับใน `/result` และรองรับ `set_campaign_target_cpa` / `set_campaign_target_roas` (ต้องให้ Smartboss เปิดชนิดนี้ใน allowed_types ก่อน)

หมายเหตุ (ตัดสินใจ 2026-11-20): รวม A กับ B เป็นไฟล์ Main ไฟล์เดียวเพื่อให้ซ่อม/แก้ง่าย **ยอมเสียการแยกสิทธิ์แก้และการเปิด/ปิดระดับ workflow** ซึ่งต่างจากกฎความปลอดภัยข้อ 2 และ 4 ใน `smartboss-ads-api.md` (เอกสารของ Smartboss ไม่ได้แก้) ชดเชยด้วย: แยกโซนบนผัง, ห้ามมีเส้นจาก AI เข้าโซนแดง, `kill_switch`, สวิตช์ `enable_*` ต่องาน และจำกัดคนแก้ workflow Main ใน n8n

กติกาการจัดผัง n8n: 1 แถวต่อ 1 งาน, 1 node รับเส้นเข้าไม่เกิน 3 เส้น (ยกเว้น `Workflow Config`), เส้นห้ามข้ามกัน, ค่าที่หลายงานใช้อยู่ใน `Workflow Config` ค่าที่ใช้งานเดียวอยู่ใน Settings ของงานนั้น (เช่น `Sync Settings`), sticky note ภาษาไทยใช้สี n8n 2–6 เท่านั้น (เขียว 4 = ตั้งค่า, น้ำเงิน 5, ม่วง 6, แดง 3, ส้ม 2 = คำเตือน) ห้ามใช้ปิด node แทน kill switch เพราะ node ที่ปิดจะส่งข้อมูลผ่านไปต่อ

workflow เดิมที่ถูกแทนที่ (archive แล้ว ไม่ได้ลบ): "Smartboss Ads - Daily Analyze" (ใช้ Data Table เอง), workflow แยก 1, 2, 4, 5, 6, 7 ก่อนรวมเป็น A และ A (`3Los1ms0SUcnXl4W`) / B (`TwIQr7Vhyc08MSuj`) ก่อนรวมเป็น Main

## 4. Data model (proposal)

> ตอนนี้ proposal ถูกเก็บและจัดการที่ Smartboss (`POST /proposals`) ชนิดที่ใช้จริงคือ `add_negative_keywords`, `pause_keyword`/`enable_keyword`, `pause_ad_group`/`enable_ad_group`, `set_campaign_budget`, `set_keyword_bid` และสถานะคือ `pending → approved → executing → applied | failed | stale` (+ `rejected`, `expired`) ดู [docs/smartboss-ads-api.md](docs/smartboss-ads-api.md) โครงด้านล่างเป็นแนวคิดเดิม

```json
{
  "proposal_id": "uuid",
  "customer_id": "123-456-7890",
  "owner_user_id": "smartboss-user-id",
  "type": "pause_keyword | add_negative_keyword | adjust_budget | adjust_bid | pause_ad | enable_campaign",
  "target": { "campaign_id": "", "ad_group_id": "", "criterion_id": "" },
  "change": { "from": "฿500/วัน", "to": "฿600/วัน" },
  "reason": "เหตุผลสั้นๆ เป็นภาษาไทย อ้างอิงตัวเลขจริง",
  "evidence": { "cost": 0, "conversions": 0, "ctr": 0, "period": "LAST_7_DAYS" },
  "risk": "low | medium | high",
  "status": "pending | approved | rejected | executed | failed | expired",
  "created_at": "ISO-8601",
  "expires_at": "ISO-8601",
  "executed_at": null,
  "result": null
}
```

## 5. กฎเหล็ก (Hard Rules) — ห้ามละเมิด

1. **ไม่มีการแก้ไข Google Ads ใดๆ โดยไม่ผ่านการอนุมัติ** ทุก `mutate` ต้องมี `proposal_id` ที่สถานะ `approved` เท่านั้น
2. **มีจุดเดียวที่เขียนได้** คือ node `Mutate Google Ads` ในโซนแดงของ workflow Main ห้ามมี node อื่นหรือ workflow อื่นเรียก `:mutate` และห้ามมีเส้นจาก node AI เข้าโซนแดง (AI เข้าได้ทาง tool `propose_change` ซึ่งบังคับ `validateOnly: true` เท่านั้น)
3. **ตรวจซ้ำก่อน execute** ต้องตรวจว่า proposal ยังไม่หมดอายุ, ผู้กดเป็นสมาชิกกลุ่ม Ads Agent (Smartboss ตรวจให้ คนแรกชนะ) และ `POST /claim` ต้องสำเร็จก่อนแตะ Google Ads, ยังไม่เคย execute (idempotent), และค่าปัจจุบันใน Ads ยังตรงกับ `change.from`
4. **ขีดจำกัดความปลอดภัย (guardrails)**
   - ปรับงบ/บิดได้ไม่เกิน ±30% ต่อครั้ง (ถ้าเกินต้องติด `risk: high`)
   - ห้ามลบ (remove) entity ให้ใช้ pause แทน
   - ห้ามแก้ billing, conversion settings, account access
5. **LLM ต้องตอบเป็น JSON ตาม schema** ต้อง validate ก่อนใช้ ถ้า parse ไม่ผ่านให้ทิ้งและ log ไว้ ห้ามเดา
6. **ห้ามแต่งตัวเลข** ทุกเหตุผลในการ์ดต้องอ้างอิง metrics ที่ดึงมาจริง
7. **Log ทุก action** ทั้ง proposal, การกดปุ่ม, request/response ของ mutate
8. **Secrets** (OAuth client secret, refresh token, Smartboss API key, LLM key) เก็บใน n8n Credentials เท่านั้น ห้าม hard-code ในโค้ด, workflow JSON หรือไฟล์ที่ commit
9. **ช่วงเดโมใช้ Google Ads test account / test manager account** ก่อนเสมอ ห้ามชี้ไปบัญชีจริงจนกว่าจะได้รับอนุญาต

## 6. รูปแบบการ์ดขออนุมัติ (ตัวอย่าง)

```
🔔 คำแนะนำปรับ Google Ads
แคมเปญ: Pool Villa Pattaya
การกระทำ: เพิ่ม negative keyword "ฟรี"
เหตุผล: 7 วันที่ผ่านมา ใช้ไป ฿1,240 ได้ 0 conversion จาก 86 คลิก
ความเสี่ยง: ต่ำ
[✅ อนุมัติ]  [❌ ปฏิเสธ]  [✏️ แก้ไข]
หมดอายุ: 24 ชม.
```

หลัง execute ให้แก้ไขการ์ดเดิมหรือตอบกลับด้วยผล: ✅ สำเร็จ / ⚠️ ล้มเหลว + สาเหตุ

## 7. ภาษาและสไตล์

- ข้อความที่ส่งถึงผู้ใช้ใน Smartboss: **ภาษาไทย** สั้น กระชับ มีตัวเลข
- โค้ด, ชื่อ node, ชื่อตัวแปร, ชื่อ field: **ภาษาอังกฤษ** (`snake_case` สำหรับ field ข้อมูล)
- ชื่อ n8n node ให้สื่อความหมาย เช่น `Fetch Campaign Metrics`, `Validate LLM Output` ไม่ใช้ชื่อ default อย่าง `HTTP Request1`
- เงินแสดงเป็น ฿ (micros จาก API ต้องหาร 1,000,000)

## 8. โครงสร้างโฟลเดอร์ (แนะนำ)

```
/docs            เอกสารแนวคิด, flow diagram, API notes
/workflows       export JSON ของ n8n workflows (ลบ credentials ออกก่อน)
/prompts         system prompt ของ LLM (analyze, chat-intent)
/schemas         JSON schema ของ proposal, LLM output
/postman         Postman collection สำหรับทดสอบ Google Ads / Smartboss API
CLAUDE.md        ไฟล์นี้
AGENTS.md        ชี้มาที่ CLAUDE.md
```

## 9. เครื่องมือ

- **n8n**: เชื่อมผ่าน n8n MCP ได้ ก่อนสร้าง/แก้ workflow ให้เรียก `get_user_preferences` และอ่าน instance context ก่อน
- **Skill `google-ads-api`** (`.claude/skills/google-ads-api/`): วิธีตั้ง credential, ค่าที่ต้องใช้, ตัวอย่าง GAQL/mutate, ตาราง error ให้อ่านก่อนแตะ Google Ads ทุกครั้ง
- ก่อนส่งการ์ด ให้ยิง mutate ด้วย `validateOnly: true` ก่อน แล้วเก็บ body เดิมไว้ใช้ตอน execute
- **Postman CLI**: ใช้ทดสอบ Google Ads API / Smartboss webhook ก่อนต่อเข้า n8n
- ทดสอบ webhook ด้วย payload ตัวอย่างใน `/postman` ก่อนเปิดใช้จริง

## 10. สิ่งที่ยังไม่รู้ / ต้องยืนยัน (Open Questions)

- [x] Smartboss API การ์ด/ปุ่ม/callback: ตอบแล้วใน docs/smartboss-ads-api.md
- [x] ยืนยันตัวตน: Bearer `sbads_…` (n8n → Smartboss) และ HMAC-SHA256 บน webhook (Smartboss → n8n) · workflows 2.1 เก็บ secret ใน credential ชนิด Crypto ไม่ต้องตั้ง env · Main และรุ่นเก่าต้องตั้ง `NODE_FUNCTION_ALLOW_BUILTIN=crypto` และให้ Code node อ่าน `$env.SMARTBOSS_WEBHOOK_SECRET`
- [ ] ยังไม่มี token `sbads_…`, Base URL ของ Smartboss และ webhook secret (ใส่เป็น credential ใน n8n เอง)
- [x] n8n เปิดสู่อินเทอร์เน็ต: ใช้จริงบน **เครื่อง Windows ของบริษัท** (Docker) เปิดขาเข้าด้วย Cloudflare Tunnel เฉพาะ `/webhook/` ตามเอกสารรุ่นพี่ T-2569-0219 ข้อ 2, 6 (ยกเลิกแผน n8n Cloud 2026-11-20) · ngrok ใช้ชั่วคราวช่วงพัฒนาเพื่อต่อ n8n MCP เท่านั้น (ดู `docs/production-setup-checklist.md`)
- [ ] ใช้ LLM ตัวไหน: ตอนนี้ workflow ใช้ OpenAI (`gpt-6.1-sol` / `gpt-6-luna`) ยังต้องยืนยันก่อนใช้งานจริง
- [ ] รอบการวิเคราะห์ และจำนวนการ์ดสูงสุดต่อวัน (กันสแปม)
- [ ] Google Cloud project ได้ access level ระดับไหน (Test / Explorer / Basic) — developer token ถูกยกเลิกตั้งแต่ 2026-09-09 สิทธิ์ผูกกับ Cloud project แทน
- [x] n8n เป็น self-hosted บนเครื่อง Windows ของบริษัท · OAuth redirect ใช้ `http://localhost:5678/rest/oauth2-credential/callback` เพราะ editor ไม่เปิดออกนอก (ยังไม่ได้ลอง)
- [ ] `customer_id` / `allowed_customer_ids` ใน `Workflow Config` เว้นว่างไว้ในไฟล์ (บัญชีที่ใช้ตอนนี้เป็นบัญชีจริงของลูกค้า เลขอยู่ใน Workflow Config ของ n8n เท่านั้น ห้ามเขียนเลขบัญชีลงไฟล์ใน repo เพราะ repo เป็น public) ต้องสร้าง test account แล้วใส่เลขตอนเทส
- [ ] จะเดโมรายงานยังไง เพราะ test account ไม่มีตัวเลข metrics (mock data หรือขอ Explorer อ่านบัญชีจริง)

## 11. Definition of Done ของเดโม

1. `ads-analyze` รันกับ test account แล้วได้ proposal อย่างน้อย 1 รายการ
2. การ์ดเด้งเข้าแชทส่วนตัวใน Smartboss
3. กดอนุมัติ → ค่าใน Google Ads test account เปลี่ยนจริง → บอทตอบผลกลับ
4. กดปฏิเสธ / การ์ดหมดอายุ → ไม่มีอะไรเปลี่ยน
5. พิมพ์ "สรุปยอดเมื่อวาน" → บอทตอบเป็นตัวเลขจริง
