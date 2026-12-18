# Checklist ติดตั้งใช้งานจริง: n8n บนเครื่อง Windows ของบริษัท

**อัปเดต:** 20 พ.ย. 2569 · แทนที่ `cloud-migration-checklist.md` เดิม (แผน n8n Cloud ยกเลิกแล้ว)
**อ้างอิง:** เอกสาร "ยืนยันงาน Project Setup & System Architecture (ข้อ 1–5)" (T-2569-0219) ข้อ 2 และ 6–8 · `smartboss-ads-api.md` กฎความปลอดภัยข้อ 5

ข้อที่ยังไม่ได้ลองกับเครื่องจริงมีเครื่องหมาย ⚠️

## ภาพรวม

```
Smartboss ──HTTPS──► Cloudflare Tunnel (เปิดเฉพาะ /webhook/*) ──► n8n (Docker) บนเครื่อง Windows ของบริษัท
                                                                     │
                                                                     └──► Google Ads API / OpenAI / Smartboss API (ขาออก)
```

- หน้าจัดการ n8n (editor) **ไม่เปิดสู่อินเทอร์เน็ต** เข้าได้จากเครื่องนั้นหรือในวงแลนเท่านั้น
- ngrok ใช้ชั่วคราวช่วงพัฒนาเพื่อต่อ n8n MCP เท่านั้น เลิกใช้เมื่อขึ้นเครื่องจริง (ngrok เปิดทั้ง n8n ซึ่งขัดกฎข้อ 5)

## 1. เครื่องและ Docker (ข้อ 6 ของรุ่นพี่)

| รายการ | ค่าที่ต้องตั้ง | สถานะเครื่องเดโม |
|---|---|---|
| เวอร์ชัน n8n | 2.47.7 ขึ้นไป | ✅ 2.47.7 |
| Timezone | `TZ=Asia/Bangkok`, `GENERIC_TIMEZONE=Asia/Bangkok` | ✅ |
| crypto ใน Code node | `NODE_FUNCTION_ALLOW_BUILTIN=crypto` | ✅ |
| Container รีสตาร์ทเอง | `restart: unless-stopped` | ✅ |
| Webhook URL ที่ n8n แสดง | `WEBHOOK_URL=https://<โดเมน-tunnel>/` | ❌ |
| Docker เปิดเองตอนบูต | Docker Desktop → Settings → Start when you sign in (+ ตั้ง Windows auto sign-in หรือใช้ service) ⚠️ | ❌ |
| ปิด sleep / hibernate | Power settings → Sleep = Never (เสียบไฟ) | ❌ |
| สำรอง `N8N_ENCRYPTION_KEY` | คัดลอกจาก `docker-compose` / volume `~/.n8n/config` เก็บที่ปลอดภัยนอกเครื่อง ถ้าหาย credential ทุกตัวต้องสร้างใหม่ | ❌ |
| สำรองข้อมูล n8n | volume ของ n8n (SQLite + config) สำรองตามรอบ | ❌ |

- [ ] ตั้ง env ที่ยังขาดใน `docker-compose` แล้ว `docker compose up -d`
- [ ] รีบูตเครื่องหนึ่งครั้ง แล้วตรวจว่า n8n กลับมาเองและ Heartbeat ยังเข้า Smartboss
- [ ] `SMARTBOSS_WEBHOOK_SECRET` ตั้งเป็น env ใน `docker-compose` (node `Verify Signature` อ่าน `$vars` ก่อน แล้วค่อย `$env`) ห้ามฝังค่าใน workflow

## 2. Cloudflare Tunnel (เปิดเฉพาะ `/webhook/`)

- [ ] ติดตั้ง `cloudflared` บนเครื่อง ตั้งเป็น Windows service (เปิดเองตอนบูต)
- [ ] ตั้ง ingress ให้ผ่านเฉพาะ path `/webhook/` นอกนั้นตอบ 404 ⚠️

```yaml
ingress:
  - hostname: <โดเมน-tunnel>
    path: ^/webhook/
    service: http://localhost:5678
  - service: http_status:404
```

- [ ] ทดสอบจากนอกเครื่อง: `https://<โดเมน-tunnel>/webhook/smartboss-ads` ต้องถึง n8n ส่วน `https://<โดเมน-tunnel>/` และ `/rest/...` ต้องได้ 404
- [ ] `/webhook-test/` ไม่เปิดออกนอก (ทดสอบ webhook ด้วย payload ใน `/postman` จากในเครื่องแทน)

## 3. Credentials (สร้างใหม่บนเครื่องจริง)

| Credential | ชนิด | ใช้ที่ |
|---|---|---|
| Smartboss Ads API | Header Auth `Authorization: Bearer sbads_…` | ทุก node ที่เรียก `/api/agent/ads/*` ใน Main, C, D |
| Google Ads OAuth2 | `googleAdsOAuth2Api` | `Fetch Google Ads Data`, `Fetch Google Negatives`, `Read Campaign Metrics (Google)`, `Read Current Value (Google)`, `Mutate Google Ads`, `Read Back (Google)` |
| OpenAI | API key | `OpenAI Model (Analyze)`, `OpenAI Model (Optimize)`, `OpenAI Model (Chat)` |
| n8n API Key | Header `X-N8N-API-KEY` | C: `Fetch Executions (n8n API)` |

- [ ] **ห้ามใช้ `n8n Academy API Key`** ที่ผูกผิดอยู่ 7 node (Claim Proposal, Complete Run, Post AI Summary, Send Heartbeat, Reply In Group, chat_get_settings, chat_get_report) ไล่ผูกใหม่ทีละ node
- [ ] OAuth redirect URL: เพราะ editor ไม่เปิดออกนอก ให้ทำ OAuth จากเบราว์เซอร์บนเครื่องนั้น แล้วลงทะเบียน `http://localhost:5678/rest/oauth2-credential/callback` ใน OAuth client ของ Google Cloud ⚠️ ตรวจ URL จากหน้า credential ของ n8n อีกครั้ง
- [ ] OAuth app ของ Google Cloud ตั้งเป็น **Production** (ถ้าเป็น Testing refresh token หมดอายุใน 7 วัน) และยืนยัน access level ของ Google Ads API (ข้อ 7 ของรุ่นพี่)

## 4. Import workflow

| ไฟล์ | ชื่อ | ID บนเครื่องเดโม |
|---|---|---|
| Main | Smartboss Ads - Main (Jobs + AI + Execute) | `SbAdsMainFlow001` |
| C | Smartboss Ads C - AI Usage and Cost Log | `0DRBF5eIEEIoI342` |
| D | Smartboss Ads D - Error Notifier | `hk25fW0ksUhnQfDj` |
| Data Table | `ads_ai_usage` | `Zjx9C8dOCy9ZgA4S` |

- [ ] สร้าง Data Table `ads_ai_usage`: `usage_key`, `execution_id` (string), `started_at` (date), `model_node`, `model` (string), `prompt_tokens`, `completion_tokens`, `cost_usd`, `cost_thb` (number)
- [ ] Import D แล้ว **publish D ก่อน** จากนั้น import Main และ C แล้วตั้ง Settings → Error workflow ให้ชี้ D
- [ ] ถ้า ID เปลี่ยนหลัง import ให้แก้ 4 node ที่เรียก Main เอง: `Run Execute Workflow`, `Start Analyze (after Sync)`, `propose_change`, `chat_propose_change` และ C: `source_workflow_id`, `Save Usage Rows`
- [ ] ไฟล์ใน `/workflows` ต้องไม่มี `sbads_`, `Bearer`, API key จริง (กฎเหล็กข้อ 8)

## 5. ค่าใน `Workflow Config` (Main)

| ฟิลด์ | ค่าที่ควรตั้ง |
|---|---|
| `smartboss_base_url` | URL จริงของ Smartboss (ตอนนี้เป็น placeholder) |
| `customer_id` | **ตอนนี้เว้นว่าง** ใส่เลขบัญชีทดสอบตอนเทส |
| `allowed_customer_ids` | **ตอนนี้เว้นว่าง** (ว่าง = ไม่ยิงใบไหนเลย) ใส่เลขเดียวกับ `customer_id` ตอนเทส |
| `login_customer_id` | manager account id หรือเว้นว่าง |
| `api_version` | `v26` |
| `demo_mode` | เริ่ม `true` |
| `kill_switch` | **เริ่ม `true`** ปิดเป็น `false` ตอนพร้อมยิงจริง |
| `enable_*` | เปิดเฉพาะงานที่ทดสอบอยู่ |

> ⚠️ **123-456-7890 (baanpoolvilla.com) เป็นบัญชีจริง** ห้ามใส่ใน `customer_id` / `allowed_customer_ids` จนกว่าจะได้รับอนุญาต (กฎเหล็กข้อ 9) ช่วงทดสอบให้สร้าง test account ตามข้อ 8 ของรุ่นพี่

## 6. ฝั่ง Smartboss

- [ ] ตั้ง Webhook URL เป็น `https://<โดเมน-tunnel>/webhook/smartboss-ads` แทนลิงก์ ngrok
- [ ] ตั้ง webhook secret ให้ตรงกับ env ในข้อ 1 แล้วกด ping ต้องได้ 200
- [ ] ออก token `sbads_…` สำหรับเครื่องจริง แยกจากเครื่องเดโม
- [ ] เพิ่มสมาชิกกลุ่ม "Ads Agent" (คนที่กดอนุมัติได้)
- [ ] เรื่องที่ถามค้าง: Target CPA/ROAS ใน `allowed_types` และฟิลด์เพิ่มใน `/result` (ดู `api-alignment-2026-11-20.md` ข้อ B, C)

## 7. ทดสอบก่อนเปิดจริง (ใช้ test account ทุกข้อ)

1. [ ] `kill_switch = true`, `demo_mode = true` แล้ว publish Main
2. [ ] ping จาก Smartboss ผ่าน และ Heartbeat ขึ้น "เชื่อมต่อแล้ว"
3. [ ] รัน Sync แล้วข้อมูลขึ้น Dashboard + Last Sync และ Analyze เริ่มต่อเอง
4. [ ] ได้ proposal ≥ 1 ใบ การ์ดเด้งในกลุ่ม "Ads Agent" (DoD ข้อ 1–2)
5. [ ] กดอนุมัติตอน `kill_switch = true` ต้องไม่มีอะไรเกิดกับ Google Ads และใบยัง approved
6. [ ] `kill_switch = false`, `demo_mode = true` กดอนุมัติ ได้ applied แบบจำลอง
7. [ ] `demo_mode = false` กับ test account กดอนุมัติ ค่าใน Google Ads เปลี่ยนจริง บอทตอบผล (DoD ข้อ 3)
8. [ ] stale: แก้ค่าใน Google Ads เองก่อนกดอนุมัติ ต้องได้ stale และไม่ยิง
9. [ ] ปฏิเสธ / หมดอายุ / กดซ้ำสองคน ต้องไม่เกิดการเปลี่ยนแปลง (DoD ข้อ 4)
10. [ ] พิมพ์ "สรุปยอดเมื่อวาน" ได้ตัวเลขจริง (DoD ข้อ 5)
11. [ ] ปิดเครื่อง n8n ไว้ แล้วกดอนุมัติ → เปิดเครื่อง → Backlog ต้องตามเก็บใบนั้นเอง
12. [ ] ไฟล์ C: มีแถวใน `ads_ai_usage` และ token ไม่เป็นศูนย์ ⚠️
13. [ ] `payload_hash` ใน `result` ไม่ใช่ `unavailable`

## 8. เปิดใช้งานจริง

- [ ] เปลี่ยนไปบัญชีจริงต่อเมื่อได้รับอนุญาตเท่านั้น (กฎเหล็กข้อ 9)
- [ ] คง `kill_switch = true` จนกว่า Project Head อนุมัติ
- [ ] ปิด Cron ระบบเก่าหลังทดสอบ End-to-End, Failure, Rollback ผ่าน (TOR ข้อ 8)
- [ ] หยุดใช้ ngrok และเครื่องเดโม ถ้า secret เคยอยู่ที่อื่นระหว่างทดสอบ ให้ออกใหม่
