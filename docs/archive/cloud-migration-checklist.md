# Checklist ย้ายขึ้น n8n Cloud

เอกสารนี้ใช้ตอนย้าย workflow A, B, C จากเครื่องเดโม (Docker + ngrok) ไปรันบน n8n Cloud
อัปเดตล่าสุด 18 พ.ย. 2569 ข้อที่ยังไม่ได้ตรวจกับ Cloud จริงมีเครื่องหมาย ⚠️

> **อัปเดต 20 พ.ย. 2569:** A กับ B ถูกรวมเป็นไฟล์เดียว `Smartboss Ads - Main (Jobs + AI + Execute)` (id `SbAdsMainFlow001`, export อยู่ที่ `workflows/smartboss-ads-main.json`) ทุกที่ในเอกสารนี้ที่เขียนว่า A หรือ B ให้อ่านเป็น Main · ไม่ต้องผูก ID ข้ามไฟล์ระหว่าง A↔B แล้ว แต่หลัง import ต้องแก้ 4 node ที่เรียกไฟล์ตัวเอง (`Run Execute Workflow`, `Start Analyze (after Sync)`, `propose_change`, `chat_propose_change`) ให้ชี้ ID ใหม่ของ Main · trigger `n8n Started Or Published` ทำงานเฉพาะตอน workflow publish อยู่ และ C (`source_workflow_id`) ชี้ Main · node โมเดลชื่อ `OpenAI Model (...)` แล้ว ไม่ใช่ `Claude Model (...)` · `Workflow Config` เหลือที่เดียว (ปัญหาค่าซ้ำ 2 ที่หมดไป)

## 0. ตัดสินใจก่อนย้าย

- [ ] **ผู้ให้บริการ AI:** TOR ระบุ OpenAI (GPT-6.1 Sol / GPT-6 Luna) แต่ workflow ปัจจุบันใช้ Claude (`claude-sonnet-5-5`) ตกลงกับ Project Head ว่าจะใช้ตัวไหน ถ้าเปลี่ยนต้องเปลี่ยน node `Claude Model (Analyze)`, `Claude Model (Optimize)`, `Claude Model (Chat)` และ `price_table` ในไฟล์ C
- [ ] **แผน n8n Cloud:** ตรวจว่าแผนที่ใช้รองรับสิ่งเหล่านี้ ⚠️
  - จำนวน execution ต่อเดือน (ดูข้อ 5)
  - Variables (ใช้เก็บ `SMARTBOSS_WEBHOOK_SECRET`)
  - n8n Public API (ไฟล์ C ใช้) ตอนทดลองใช้ฟรีอาจไม่เปิดให้
  - Data Table (ไฟล์ C ใช้)
- [ ] **ใครแก้ workflow B ได้:** B เป็นไฟล์เดียวที่เขียน Google Ads จำกัดสิทธิ์แก้เหลือคนที่จำเป็น (กฎความปลอดภัยข้อ 4 ใน `smartboss-ads-api.md`)

## 1. ส่งออกจากเครื่องเดโม

ID ปัจจุบัน (จะเปลี่ยนหลัง import):

| ไฟล์ | ชื่อ | ID เดิม |
|---|---|---|
| A | Smartboss Ads A - Scheduled Jobs and AI (read only) | `3Los1ms0SUcnXl4W` |
| B | Smartboss Ads B - Webhook Router + Execute Approved (no AI) | `TwIQr7Vhyc08MSuj` |
| C | Smartboss Ads C - AI Usage and Cost Log | `0DRBF5eIEEIoI342` |
| D | Smartboss Ads D - Error Notifier | `hk25fW0ksUhnQfDj` |
| Data Table | `ads_ai_usage` | `Zjx9C8dOCy9ZgA4S` |

- [ ] Export JSON ของ A, B, C เก็บไว้ใน `/workflows` (กฎเหล็กข้อ 8: ห้ามมี credential ในไฟล์ที่ commit)
- [ ] เปิดไฟล์ JSON ค้นหา `credentials`, `sbads_`, `Bearer` ต้องไม่เจอค่าจริง
- [ ] ตรวจว่า B ไม่มี node AI (ชื่อไฟล์เขียนว่า no AI) ค้นหา `langchain` ในไฟล์ B ต้องไม่เจอ

## 2. เตรียมฝั่ง Cloud

### 2.1 Variables

| ชื่อ | ค่า | ใช้ที่ |
|---|---|---|
| `SMARTBOSS_WEBHOOK_SECRET` | secret ที่ได้จากหน้าการเชื่อมต่อ n8n ใน Smartboss | node `Verify Signature` ใน B |

- [ ] สร้าง Variable ⚠️ node `Verify Signature` อ่าน `$vars` ก่อน แล้วค่อย `$env` ถ้า Cloud ไม่มี Variables ให้แจ้งก่อน เพราะต้องหาที่เก็บ secret อื่น ห้ามฝังค่าใน workflow
- [ ] `crypto` ใช้ได้บน Cloud โดยไม่ต้องตั้งค่า (ไม่ต้องใช้ `NODE_FUNCTION_ALLOW_BUILTIN` ที่แก้ใน docker-compose)

### 2.2 Credentials ที่ต้องสร้างใหม่

| Credential | ชนิด | ใช้ที่ |
|---|---|---|
| Smartboss Ads API | Header Auth `Authorization: Bearer sbads_…` (หรือ Templated Custom Auth ตาม warning ของ n8n) | A, B, C ทุก node ที่เรียก `/api/agent/ads/*` |
| Google Ads OAuth2 | `googleAdsOAuth2Api` (มี header `login-customer-id` ที่ node) | A: `Fetch Google Ads Data`, `Fetch Google Negatives`, `Read Campaign Metrics (Google)` · B: `Read Current Value (Google)`, `Mutate Google Ads` |
| Anthropic (หรือ OpenAI) | API key | A: `Claude Model (Analyze)`, `Claude Model (Optimize)`, `Claude Model (Chat)` |
| n8n API Key | Header `X-N8N-API-KEY` | C: `Fetch Executions (n8n API)` |

- [ ] สร้างครบทั้ง 4 อัน
- [ ] **ห้ามใช้ `n8n Academy API Key`** ที่เครื่องเดโมผูกไว้ผิดอยู่หลาย node (Claim Proposal, Post AI Summary, Send Heartbeat, Complete Run, chat_get_settings, chat_get_report, Reply In Group) หลัง import ให้ไล่ผูกใหม่ทีละ node
- [ ] Claude Pro/Max ไม่ใช้กับ n8n Anthropic node ต้องใช้ API key ของ Anthropic Console (ดู `learning-2026-11-17.md`)

### 2.3 Google Cloud / Google Ads

- [ ] เพิ่ม Redirect URL ของ Cloud (`https://<ชื่อ-instance>.app.n8n.cloud/rest/oauth2-credential/callback`) ใน OAuth client ของ Google Cloud ⚠️ ตรวจ path จากหน้า credential ของ n8n อีกครั้ง
- [ ] ยืนยัน access level ของ Cloud project (Test / Explorer / Basic) ตามข้อ Open Questions ใน `CLAUDE.md`
- [ ] ระบุ `login_customer_id` (manager account) ถ้าเข้าถึงผ่านบัญชีผู้จัดการ
- [ ] ช่วงเดโมใช้ test account หรือ test manager account เท่านั้น (กฎเหล็กข้อ 9)

## 3. Import และผูกกลับ

ลำดับ: Data Table → B → A → C เพราะ A กับ B เรียกกันและกัน

- [ ] สร้าง Data Table `ads_ai_usage` ใหม่ คอลัมน์: `usage_key` (string), `execution_id` (string), `started_at` (date), `model_node` (string), `model` (string), `prompt_tokens` (number), `completion_tokens` (number), `cost_usd` (number), `cost_thb` (number)
- [ ] Import B แล้ว A แล้ว C
- [ ] ผูก ID ใหม่ 4 จุด:

| ที่ | node | ต้องชี้ไป |
|---|---|---|
| B | `Run Chat Bot` | A |
| A | `Run Execute Workflow` | B |
| C | `Workflow Config` → `source_workflow_id` | A |
| C | `Save Usage Rows` | Data Table ใหม่ |
| A | `propose_change` และ `chat_propose_change` (Call n8n Workflow Tool) | B (ตั้ง event `proposal.validate` ไว้ตายตัว ห้ามให้ AI กรอกเอง) |

- [ ] Import D แล้ว **publish D ก่อน** จากนั้นตั้ง Settings → Error workflow ของ A, B, C ให้ชี้ D (n8n ไม่ยอมตั้งถ้า D ยังไม่ publish)
- [ ] ผูก credential ทุก node (ตามตารางข้อ 2.2) รวม D (Smartboss Ads API) และ node `Read Back (Google)`, `Re-propose To Smartboss` ใน B
- [ ] ตรวจ node `Fetch Google Ads Data` ใน A ว่ายังตั้ง pagination (ตัวเลือก Pagination ในตัว node) หลัง import ไล่ดู node สีเหลืองที่ n8n เตือนว่ายังไม่มี credential
- [ ] เช็กว่า node group ยังอยู่ครบหลัง import (ไม่จำเป็นต่อการทำงาน แต่ช่วยอ่าน)

## 4. ค่าใน Workflow Config

Workflow A, B, C แต่ละไฟล์มี node `Workflow Config` ของตัวเอง ต้องแก้ให้ตรงกัน (ปัญหาเดิม: ค่าซ้ำ 2 ที่)

| ฟิลด์ | A | B | C | ค่าที่ควรตั้ง |
|---|---|---|---|---|
| `smartboss_base_url` | ✓ | ✓ | ✓ | URL จริงของ Smartboss (ตอนนี้เป็น `https://YOUR-SMARTBOSS-DOMAIN`) |
| `customer_id` | ✓ | | ✓ | บัญชี test ก่อน |
| `login_customer_id` | ✓ | ✓ | | manager account id หรือเว้นว่าง |
| `api_version` | ✓ | ✓ | | `v26` (ตรวจว่ายังรองรับ) |
| `demo_mode` | ✓ | ✓ | | เริ่ม `true` ทั้งคู่ แล้วเปลี่ยนเป็น `false` พร้อมกันเมื่อทดสอบกับ test account |
| `kill_switch` | | ✓ | | **เริ่ม `true`** เปิดเป็น `false` ตอนพร้อมจริง |
| `allowed_customer_ids` | | ✓ | | บัญชี test ที่ยอมให้ยิง ตอนนี้ตั้ง `1234567890` ถ้าไม่ตรงกับบัญชีจริงที่ใช้ ทุกใบจะถูกรายงาน failed |
| `customer_id` | | | D | บัญชีเดียวกับ A (ใช้ตอนรายงาน sync ล้มเหลว) |
| `n8n_base_url` | | | ✓ | URL ของ Cloud (ตอนนี้เป็น `http://localhost:5678`) |
| `price_table`, `usd_thb` | | | ✓ | ราคาตามโมเดลที่ใช้จริง ตรวจจากหน้าราคาล่าสุดของผู้ให้บริการ |

## 5. ลดจำนวน execution

A มี trigger ทุก 5 นาทีสองตัว (`Heartbeat Every 5 Min`, `Backlog Every 5 Min`) ประมาณ 576 รอบต่อวัน หรือ 17,280 รอบต่อเดือน ยังไม่รวม Sync, Analyze, Measure และ webhook

- [ ] เทียบตัวเลขนี้กับโควตา execution ของแผน ⚠️
- [ ] ถ้าเกิน: รวม Heartbeat กับ Backlog เป็น trigger เดียว (ลดเหลือครึ่ง) หรือเพิ่มช่วงเวลาของ Backlog (เอกสาร Smartboss กำหนด "ทุก 5 นาที" ต้องถามว่ายืดได้ไหม)
- [ ] ตรวจว่า webhook (`proposal.approved`, `bot.message`) นับรวมในโควตาด้วยหรือไม่ ⚠️

## 6. ฝั่ง Smartboss (ประสานกับ SmartBoss Developer)

- [ ] ตั้ง Webhook URL เป็น production URL ของ B บน Cloud (`https://<instance>.app.n8n.cloud/webhook/smartboss-ads`) แทนลิงก์ ngrok
- [ ] ตั้ง webhook secret ให้ตรงกับ Variable ใน 2.1
- [ ] กดปุ่ม ping ในหน้าการเชื่อมต่อ ต้องได้ 200 (event `ping` ตกท้าย `Is Bot Message?` แล้วเงียบ ซึ่งไม่ทำให้พัง แต่ไม่มีการตอบกลับ)
- [ ] ขอเปิดชนิด `set_campaign_target_cpa` และ `set_campaign_target_roas` ใน `allowed_types` (ถ้าไม่เปิดจะได้ 400 และบอทข้ามเอง)
- [ ] ยืนยันว่า `POST /proposals/:id/result` รับฟิลด์เพิ่มใน `result` ได้ (`payload_hash`, `approval_code`, `executed_at`) ⚠️ ถ้าไม่รับ ใบที่ยิงสำเร็จอาจค้างสถานะ executing
- [ ] ขอให้ Smartboss เก็บ payload hash ตอนกดอนุมัติ เพื่อให้เทียบกับตอนยิงได้จริง (ตอนนี้ n8n แค่คำนวณและรายงาน)
- [ ] ออก token `sbads_…` สำหรับ Cloud แยกจากเครื่องเดโม

## 7. ทดสอบก่อนเปิดจริง

ทำตามลำดับ ทุกข้อใช้ test account

1. [ ] `kill_switch = true`, `demo_mode = true` เปิด B และ A (activate)
2. [ ] ping จาก Smartboss ผ่าน
3. [ ] รัน Sync (`Sync 06:00 Trigger`) แล้วดูข้อมูลขึ้น Dashboard + Last Sync
4. [ ] รัน Analyze แล้วได้ proposal ≥ 1 ใบ และการ์ดเด้งในกลุ่ม "Ads Agent" (DoD ข้อ 1–2)
5. [ ] กดอนุมัติโดย `kill_switch = true` ต้องไม่มีอะไรเกิดกับ Google Ads และใบยังเป็น approved
6. [ ] `kill_switch = false`, `demo_mode = true` กดอนุมัติ ต้องได้ผล applied แบบจำลอง
7. [ ] `demo_mode = false` (ทั้ง A และ B) กับ test account กดอนุมัติ ค่าใน Google Ads ต้องเปลี่ยนจริง และบอทตอบผล (DoD ข้อ 3)
8. [ ] ทดสอบ stale: แก้ค่าใน Google Ads เองก่อนกดอนุมัติ ต้องได้สถานะ stale และไม่ยิง
9. [ ] ทดสอบ ปฏิเสธ / หมดอายุ / กดซ้ำสองคน ต้องไม่เกิดการเปลี่ยนแปลง (DoD ข้อ 4)
10. [ ] พิมพ์ "สรุปยอดเมื่อวาน" ต้องได้ตัวเลขจริง (DoD ข้อ 5)
11. [ ] ปิดโมเดล/ใช้ข้อมูลน้อยเกินไป ต้องได้สถานะ `insufficient_data` และไม่มีการ์ดเด้ง
12. [ ] ไฟล์ C: รันด้วยมือหลังมี execution ของ A ตรวจว่ามีแถวใน `ads_ai_usage` และตัวเลข token ไม่เป็นศูนย์ ⚠️ รูปแบบ `tokenUsage` ยังไม่เคยตรวจกับ execution จริง ถ้า error "อ่าน token ไม่ได้" ให้เปิด execution ของ A ดูโครงสร้างจริงแล้วปรับ node `Compute Usage Rows`
13. [ ] ตรวจ payload hash ใน `result` ว่าไม่ใช่ `unavailable`

## 8. เปิดใช้งานจริง

- [ ] เปลี่ยนไปใช้บัญชีจริงต่อเมื่อได้รับอนุญาตเท่านั้น (กฎเหล็กข้อ 9)
- [ ] เปิด B ก่อน แล้วค่อยเปิด A (A เรียก B)
- [ ] เปิด C เมื่อมี execution ของ A แล้วและ credential n8n API ใช้งานได้
- [ ] คง `kill_switch = true` จนกว่า Project Head อนุมัติขึ้น Production แล้วค่อยปิด
- [ ] ปิด Cron เดิมของระบบเก่าหลังทดสอบ End-to-End, Failure, Rollback ผ่านเท่านั้น (TOR ข้อ 8)
- [ ] หยุดใช้ ngrok และ container เดโม (`Stop-Process -Name ngrok`, `docker compose down`)
- [ ] ถ้า secret เคยอยู่ในที่อื่นระหว่างทดสอบ ให้ออกใหม่

## 9. สถานะรายการค้างจาก TOR (อัปเดต 18 พ.ย. 2569)

ทำแล้ว (ทดสอบแบบ pin data เท่านั้น ยังไม่มี credential จริง ดู [test-report.md](test-report.md)):

- ยืนยันค่าหลังแก้ไข: อ่านค่ากลับหลัง mutate ทุกชนิดยกเว้น negative keyword
- ค่าเปลี่ยนก่อนยิง: ตีเป็น stale แล้วสร้างคำขอใหม่จากค่าปัจจุบัน (ต้องมีคนอนุมัติอีกครั้ง)
- Pagination ของ GAQL: ตั้งไว้ที่ node HTTP แต่ยังไม่เคยลองกับ Google จริง
- Retry 3 ครั้งในงาน Sync และ workflow D แจ้ง error เข้ากลุ่ม พร้อมตั้ง sync failed ผ่าน `/ingest/complete`
- Chat Summary ด้วย Claude Haiku 5.5 (TOR ระบุ Luna ถ้าเปลี่ยนไป OpenAI ต้องเปลี่ยนโมเดลและราคา)
- กันบัญชี: B ยิงเฉพาะ `allowed_customer_ids`
- `validateOnly` ก่อนส่งการ์ด: ทั้งบอทวิเคราะห์และบอทแชทส่งคำขอผ่านไฟล์ B ซึ่งยิง `:mutate` ด้วย `validateOnly: true` และสร้างการ์ดเฉพาะใบที่ Google รับ (ทุกครั้งที่ AI เสนอ 1 ใบ นับเป็น 1 execution ของ B ดูข้อ 5) ยังไม่เคยลองกับ Google จริง
- เอกสาร: [rollback-runbook.md](rollback-runbook.md), [test-report.md](test-report.md), [user-manual.md](user-manual.md), [uat-signoff.md](uat-signoff.md)

ยังไม่ได้ทำ:

- ชุด credential แยก Test / Production ที่ระดับ credential จริง (ตอนนี้มีแค่ `demo_mode` กับ `allowed_customer_ids`)
- ตรวจ negative keyword หลัง mutate
- `payload_hash` ที่ Smartboss เก็บตอนกดอนุมัติ (ต้องให้ SmartBoss Developer ทำ)
