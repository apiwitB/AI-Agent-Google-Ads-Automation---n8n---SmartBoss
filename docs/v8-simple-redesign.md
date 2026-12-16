# v8 — ออกแบบใหม่แบบเรียบง่าย (แยกงานชัด)

> ร่าง 2026-12-15 · อิงจากผัง draw.io ที่ผู้ใช้ส่งมา (Cron เช้า → Postgres, วิเคราะห์รายวันไม่ใช้ AI, AI รายสัปดาห์ 3 ตัว + ความมั่นใจ)
> สถานะ: **ข้อเสนอ ยังไม่สร้าง workflow**

## 0. ปัญหาของของเดิม และหลักการใหม่

ของเดิม (Main / v6 / v7) รวมทุกงานไว้ไฟล์เดียว มี router 3 ตัว, 7 แถวงาน, heartbeat, backlog, AI tool เรียก workflow ตัวเอง ทำให้อ่านยากและแก้ยาก

หลักการ v8:

1. **1 workflow = 1 งาน = 1 trigger** ไม่มี router ไม่มี workflow เรียกตัวเอง
2. **Postgres เป็นศูนย์กลาง** workflow คุยกันผ่านตาราง ไม่ส่งข้อมูลหากันตรง
3. **AI อยู่ workflow เดียว (W3)** และไม่มีสิทธิ์เขียน Google Ads
4. **เขียน Google Ads ได้ที่ W4 ที่เดียว** และต้องมีการกดอนุมัติเสมอ

## 1. ภาพรวม

```mermaid
flowchart LR
  subgraph W1["W1 Sync · ทุกวัน 06:00 · ไม่มี AI"]
    A1[Cron] --> A2[ดึง Google Ads<br/>searchStream] --> A3[(upsert Postgres)]
  end
  subgraph W2["W2 Daily Compare · ทุกวัน 07:00 · ไม่มี AI"]
    B1[Cron] --> B2[อ่าน Postgres] --> B3[เทียบวันล่าสุด vs เฉลี่ย 7/14/30 วัน] --> B4[(บันทึกผลเทียบ)]
    B4 -- มีเรื่องสำคัญ --> B5[แจ้งเตือน Smartboss Messenger]
  end
  subgraph W3["W3 Weekly AI · จันทร์ 08:00 · มี AI ห้ามเขียน Ads"]
    C1[Cron] --> C2[อ่าน + จัดกลุ่ม] --> C3[AI Analyst] --> C4[AI Optimizer]
    C4 --> C5[AI Reviewer]
    C5 -- ไม่ผ่าน (สูงสุด 2 รอบ) --> C4
    C5 -- ผ่าน --> C6[Code: ตรวจ guardrail<br/>+ validateOnly] --> C7{คะแนน}
    C7 -- ">= 80" --> C8[การ์ด ⭐ แนะนำ]
    C7 -- "50–79" --> C9[การ์ดปกติ]
    C7 -- "< 50" --> C10[บันทึกเฉยๆ ไม่ส่งการ์ด]
  end
  subgraph W4["W4 Execute · Webhook · ไม่มี AI · ที่เดียวที่เขียน Ads"]
    D1[กดอนุมัติ] --> D2[ตรวจ HMAC + claim] --> D3[อ่านค่าจริง เทียบ before] --> D4[Mutate] --> D5[(log + ตอบแชท)]
  end
  A3 -.-> B2
  A3 -.-> C2
  C8 & C9 -.การ์ด.-> D1
  WEB[หน้าเว็บรายงาน] -.อ่าน.-> B4
```

| Workflow | Trigger | AI | เขียน Ads | Node โดยประมาณ |
|---|---|---|---|---|
| **W1 Sync** | Cron 06:00 | ❌ | ❌ | ~8 |
| **W2 Daily Compare** | Cron 07:00 | ❌ | ❌ | ~7 |
| **W3 Weekly AI** | Cron จันทร์ 08:00 | ✅ | ❌ (validateOnly เท่านั้น) | ~15 |
| **W4 Execute** | Webhook ปุ่มอนุมัติ/ปฏิเสธ | ❌ | ✅ | ~12 |
| **W5 Error** | Error Trigger | ❌ | ❌ | ~3 |

ตัดออกจากของเดิม: Heartbeat 5 นาที, Backlog 5 นาที, Measure, Chat command, router, `Called By Self`, kill switch แยกหลายตัว (เหลือ `enabled` ในตาราง `settings` ตัวเดียว W4 อ่านก่อน mutate) · Chat command ทำทีหลังเป็น W6 ได้

## 2. ⚠️ จุดที่ต้องแก้จากผังเดิม: "ความมั่นใจ ≥ 80 → ปรับค่า google เอง"

ผังเดิมให้ AI ปรับ Google Ads เองเมื่อมั่นใจ ≥ 80 ซึ่ง **ขัดกฎเหล็กข้อ 1** ใน CLAUDE.md (ทุก mutate ต้องมี proposal ที่ approved) และมีปัญหาจริง:

- คะแนนความมั่นใจที่ LLM ให้ตัวเองไม่ได้ calibrate ตัวเลข 80 ไม่ได้แปลว่าถูก 80%
- AI Reviewer เป็นโมเดลเดียวกับ Optimizer มักเห็นด้วยกันเอง

**ข้อเสนอ:** ทุกช่องยังต้องกดอนุมัติ คะแนนใช้จัดลำดับ/ติดป้าย ไม่ใช่ข้ามการอนุมัติ

| คะแนน | ทำอะไร |
|---|---|
| ≥ 80 และ risk = low | การ์ด "⭐ แนะนำ" ขึ้นก่อน กดอนุมัติปุ่มเดียว |
| 50–79 | การ์ดปกติ |
| < 50 | ไม่ส่งการ์ด บันทึกลง `proposals` สถานะ `discarded` ให้ดูในเว็บ |

คะแนนไม่มาจาก AI อย่างเดียว ให้ Code node คิดปิดท้าย:

```
score = reviewer_score (0–100)
  − 30 ถ้าข้อมูลน้อย (clicks < 30 ใน 7 วัน)
  − 20 ถ้าเปลี่ยนเกิน ±20%
  → ถ้าเปลี่ยนเกิน ±30% หรือเป็นชนิดที่ไม่อนุญาต: ทิ้ง (ไม่ใช่แค่ลดคะแนน)
```

ถ้าอนาคตอยากให้ปรับเองจริง ให้ทำเป็น allowlist แคบๆ (เช่น เพิ่ม negative keyword ที่ cost > ฿500 และ 0 conversion) ที่ **เขียนเป็น rule ในโค้ด ไม่ใช่ให้ AI ตัดสิน** และต้องแก้กฎเหล็กข้อ 1 อย่างเป็นทางการก่อน

## 3. Postgres schema (ขั้นต่ำ)

```sql
create table ads_daily_metrics (
  date date, customer_id text, level text,          -- campaign | ad_group | keyword | search_term
  entity_id text, campaign_id text, ad_group_id text, name text,
  impressions int, clicks int, cost_micros bigint,
  conversions numeric, conversion_value numeric,
  primary key (date, customer_id, level, entity_id)
);
create table sync_runs  (id serial primary key, started_at timestamptz, finished_at timestamptz, status text, rows int, error text);
create table analyses   (id serial primary key, created_at timestamptz default now(), kind text, -- daily | weekly
                         customer_id text, period text, findings jsonb, summary_th text);
create table proposals  (id uuid primary key, created_at timestamptz default now(), expires_at timestamptz,
                         customer_id text, type text, target jsonb, change_from jsonb, change_to jsonb,
                         reason_th text, evidence jsonb, risk text, score int,
                         status text,  -- pending | approved | executing | applied | failed | stale | rejected | expired | discarded
                         mutate_body jsonb, decided_by text, executed_at timestamptz, result jsonb);
create table action_log (id serial primary key, at timestamptz default now(), proposal_id uuid, event text, payload jsonb);
create table settings   (key text primary key, value jsonb);   -- enabled, allowed_customer_ids, notify_chat_id
```

- W1 ใช้ `insert ... on conflict do update` รันซ้ำได้ไม่ซ้ำ
- W4 claim ด้วย `update proposals set status='executing' where id=$1 and status='approved' and expires_at > now() returning *` ถ้าไม่ได้แถวกลับมา = หยุด (กันกดซ้ำ/หมดอายุ)
- ถ้ายังใช้ Smartboss ถือ proposal อยู่ ให้ `proposals` เป็นแค่สำเนา/log และใช้ `/claim` ของ Smartboss แทน

## 4. รายละเอียดแต่ละ workflow

**W1 Sync** — Cron → `Load Settings` → `Fetch Campaign Metrics` / `Fetch Keyword Metrics` / `Fetch Search Terms` (HTTP Request `googleAds:searchStream`, ย้อน 3 วันเพื่อเก็บ conversion ที่มาช้า) → `Normalize Rows` (Code: micros, ชื่อ field) → `Upsert Metrics` (Postgres) → `Log Sync Run`

**W2 Daily Compare** (เปลี่ยนจาก "วิเคราะห์" เป็น "เปรียบเทียบ" 2026-12-15) — Cron → `Check Sync Today` (ถ้า sync วันนี้ล้มเหลวให้แจ้งแล้วหยุด) → `Read Metrics 31d` (SQL) → `Compare Today vs 7/14/30d` (Code: ค่าเฉลี่ยต่อวัน = ผลรวม ÷ วันที่มีข้อมูล, CTR/CPA/ROAS จากผลรวม) → `Find Alerts` (หยุดใช้เงิน, ใช้เงินพุ่ง, conversion ลด, CPA เพิ่ม, CTR ลด มีขั้นต่ำกันตัวเลขเล็ก) → `Save Compare` → `IF Has Alerts` → `Notify Smartboss Messenger`
  - หน้าเว็บแสดงผลเทียบทุกวัน ส่วนแชทแจ้ง **เฉพาะเรื่องสำคัญ** · ใน smartboss-mock ตั้ง `compare.notify = every` ให้แจ้งทุกครั้งที่มีข้อมูลใหม่เพื่อดูง่าย
  - ต้นแบบสูตรอยู่ใน `smartboss-mock/server.js` (`buildCompare`, `cmpAlerts`) และ API `GET /compare`

**W3 Weekly AI** — Cron → `Read Metrics 28d` → `Group Data` (Code: top spend, 0-conv keywords, search terms ไม่ตรง, ตัดให้ไม่เกิน ~200 แถว) → `AI Analyst` (หาปัญหา ตอบ JSON) → `AI Optimizer` (เสนอการเปลี่ยน ตอบ JSON) → `AI Reviewer` (ให้ pass/fail + score + เหตุผล) → loop กลับไม่เกิน 2 รอบ → `Validate Schema & Guardrails` (Code) → `Validate With Google` (HTTP mutate `validateOnly: true`) → `Score & Route` → `Save Proposal` → `Send Card`
  - AI ทุกตัว **ไม่มี tool** อ่านแค่ข้อมูลที่ส่งให้ ตอบ JSON ตาม schema (`schemas/`) parse ไม่ผ่าน = ทิ้ง + log
  - ตัวเลขใน `reason_th` ต้องตรวจกับ `evidence` ด้วยโค้ด (กฎข้อ 6) ใช้แนวเดียวกับ `docs/step1-ai-recommend.md`

**W4 Execute** — Webhook → `Verify HMAC` → `Reject?` (ปฏิเสธ → update status, ตอบแชท, จบ) → `Check Enabled` (settings.enabled) → `Claim Proposal` (SQL ด้านบน) → `Read Current Value` (GAQL) → `Compare With Before` (ไม่ตรง → `stale`) → `Mutate Google Ads` → `Save Result` → `Reply Chat`
  - expire การ์ดเก่า: ใส่ใน W2 (`update proposals set status='expired' where status='pending' and expires_at < now()`) ไม่ต้องมี Cron แยก

**W5 Error** — Error Trigger → `Format Error` → `Notify Chat` (เป็น error workflow ของ W1–W4)

## 5. หน้าเว็บรายงาน

ต้นแบบอยู่ใน **smartboss-mock** แล้ว (2026-12-15): แท็บ **ข้อมูลโฆษณา**, **เปรียบเทียบ** (วันล่าสุด vs เฉลี่ย 7/14/30 วัน) และ **แชท** ที่บอทโพสต์ผลเทียบทุกครั้งที่ `/ingest/complete` ดู `smartboss-mock/README.md`

| ทางเลือก | ค่าใช้จ่าย | หมายเหตุ |
|---|---|---|
| **n8n Webhook คืน HTML** (แนะนำเริ่ม) | 0 | W7 เล็กๆ: GET → SQL → HTML table/Chart.js · ใส่ basic auth |
| Smartboss แสดงเอง | 0 | ถ้า Smartboss มีหน้า dashboard อยู่แล้ว ให้มันอ่าน API/DB |
| Metabase / Grafana บน Postgres | 0 (OSS) แต่กิน RAM 1–2 GB | สวยสุด แต่ต้องเครื่องใหญ่ขึ้น |

## 6. Deploy ออกอินเทอร์เน็ต และค่าใช้จ่าย

สิ่งที่ต้องเปิดออกนอกมีแค่ **webhook ของ W4** (ปุ่มอนุมัติ) และหน้าเว็บรายงาน · editor n8n และ Postgres **ไม่เปิดออก**

ชุดที่รัน: `docker compose` = n8n + Postgres 16 (+ cloudflared) · ใช้ Postgres ตัวเดียวทั้งเป็น DB ของ n8n และเก็บข้อมูลโฆษณา (คนละ database)

> ราคาด้านล่างเป็นราคาโดยประมาณจากข้อมูลที่ผมรู้ถึงกลางปี 2026 คิด 1 USD ≈ 35 บาท **ต้องเช็คหน้าราคาจริงอีกครั้งก่อนตัดสินใจ**

| ทางเลือก | สเปก | ค่าเครื่อง/เดือน | ข้อดี | ข้อเสีย |
|---|---|---|---|---|
| **A. เครื่อง Windows บริษัท** + Docker + Cloudflare Tunnel (แผนปัจจุบัน) | ที่มีอยู่ | ~0 (ค่าไฟ ~฿100–300) | ไม่มีค่าใช้จ่ายเพิ่ม, ตรงเอกสาร T-2569-0219 | เครื่องดับ/รีสตาร์ท/Windows update = cron พลาด, backup ต้องทำเอง |
| **B. VPS เล็ก** (Hetzner CX22 / DigitalOcean / Vultr Singapore) + Cloudflare Tunnel | 2 vCPU, 4 GB RAM, 40–80 GB | ~$5–24 (฿180–850) | เปิด 24 ชม., snapshot ง่าย, ย้ายง่าย | ต้องดูแล OS/อัปเดตเอง |
| **C. n8n Cloud** + Postgres ฟรี (Supabase/Neon free tier) | Starter | ~€24 (฿900+) | ไม่ต้องดูแลเครื่อง | เคยตัดสินใจยกเลิกแล้ว (2026-11-20), ข้อมูลอยู่ต่างประเทศ, จำกัดจำนวน execution |

ค่าใช้จ่ายอื่น (ทุกทางเลือก):

| รายการ | ค่าใช้จ่าย |
|---|---|
| Google Ads API | ฟรี |
| Cloudflare Tunnel + Access (≤50 users) | ฟรี |
| โดเมน (ถ้ายังไม่มี) | ~฿400–600/ปี |
| LLM (W3 สัปดาห์ละครั้ง, 3 agent, ~30–60k tokens/รอบ/บัญชี) | ~$0.5–5/เดือน/บัญชี ขึ้นกับรุ่นโมเดล |
| Backup (pg_dump ไป Cloudflare R2 / Google Drive) | ฟรีถึงไม่กี่บาท |

**รวมโดยประมาณ (1–5 บัญชีโฆษณา)**

- A: **~฿100–500/เดือน** (ค่าไฟ + LLM)
- B: **~฿250–1,100/เดือน** ← แนะนำเมื่อเริ่มใช้จริงกับลูกค้า
- C: **~฿1,000–2,500/เดือน**

ข้อแนะนำ: เดโม/ช่วงทดสอบใช้ **A** ต่อ (มีอยู่แล้ว) พอใช้จริงย้ายไป **B** ด้วย compose ไฟล์เดียวกัน เพราะ cron รายวันพลาดไม่ได้ ภาระ execution ของ v8 ต่ำมาก (ประมาณ 70–150 ครั้ง/เดือน/บัญชี เทียบกับของเดิมที่มี heartbeat+backlog ทุก 5 นาที ≈ 17,000 ครั้ง/เดือน) เครื่อง 4 GB เหลือเฟือ

## 7. ลำดับการสร้าง

1. `docker-compose.yml` (n8n + postgres + cloudflared) + `sql/001_init.sql`
2. W1 Sync → ตรวจว่ามีแถวใน `ads_daily_metrics`
3. W2 Daily Report (ใช้โค้ด rules เดิม) + W5 Error
4. W4 Execute (ทดสอบด้วย proposal ที่ insert มือ + test account)
5. W3 Weekly AI
6. หน้าเว็บรายงาน

## 8. ต้องตัดสินใจ

- [ ] ยอมรับว่า "≥80" = การ์ดแนะนำ ไม่ใช่ปรับเอง (ข้อ 2)
- [ ] proposal เก็บที่ Postgres ของเรา หรือยังให้ Smartboss ถือ
- [ ] การแจ้งเตือนส่งไปไหน (Smartboss กลุ่ม Ads Agent / LINE / อีเมล)
- [ ] เริ่มที่ทางเลือก A หรือ B
