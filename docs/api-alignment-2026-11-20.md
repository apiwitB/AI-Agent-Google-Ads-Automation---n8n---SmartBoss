# ข้อเสนอ: สิ่งที่ต้องแก้และต้องตัดสินใจ ก่อนใช้งาน Smartboss Ads Agent จริง

**วันที่:** 20 พ.ย. 2569 · 
**อ้างอิง:** เอกสาร "Smartboss Ads API สำหรับ n8n" (อัปเดต 17 พ.ย. 2569) & workflow `Smartboss Ads - Main (Jobs + AI + Execute)` (`workflows/smartboss-ads-main.json`)

## สรุป

ระบบฝั่ง n8n ทำตามเอกสาร Smartboss Ads API สำหรับ n8n เกือบครบแล้ว และทดสอบด้วยข้อมูลจำลองผ่านทุกงาน เหลือ **3 เรื่องที่ต้องตัดสินใจ** และ **7 งานที่ต้องทำก่อนใช้งานจริง**

| # | เรื่อง | ผู้ตัดสินใจ | ข้อเสนอ |
|---|---|---|---|
| A | รวมส่วนที่ยิง Google Ads ไว้ไฟล์เดียวกับ AI (ต่างจากกฎความปลอดภัยข้อ 2, 4) | Project Head | อนุมัติแบบไฟล์เดียว พร้อมมาตรการชดเชย 5 ข้อ |
| B | เพิ่มชนิดคำขอ Target CPA / Target ROAS | SmartBoss Developer | เปิดใน `allowed_types` และยืนยันชื่อฟิลด์กับหน่วย |
| C | ส่งฟิลด์หลักฐานเพิ่มใน `/result` | SmartBoss Developer | ยอมรับ `payload_hash`, `approval_code`, `executed_at` ใน `result` |

## เรื่องที่ต้องตัดสินใจ

### A. รวมส่วนที่ยิง Google Ads ไว้ไฟล์เดียวกับ AI — ขอ Project Head อนุมัติ

**ที่มา:** เอกสาร Smartboss กฎความปลอดภัยข้อ 2 ให้ "workflow ที่ mutate Google Ads แยกตัว ไม่มี AI" และข้อ 4 ให้ "จำกัดคนแก้ workflow ที่ mutate" เดิมเราทำเป็น 2 ไฟล์ (A = AI, B = ยิง Ads) วันที่ 20 พ.ย. รวมเป็นไฟล์เดียว เพราะ 2 ไฟล์ต้องผูก ID ข้ามกัน และค่าตั้ง (Config) ซ้ำ 2 ที่ ทำให้แก้ผิดง่าย

**ผลกระทบ:** n8n คุมสิทธิ์แก้และการเปิด/ปิดได้ทีละ workflow ใครแก้ไฟล์ Main ได้ ก็แก้ส่วนยิง Ads ได้ด้วย

**มาตรการชดเชยที่ทำแล้ว**
1. ผังแบ่ง 3 โซนสี โซนแดง (ยิง Google Ads) ไม่มี node AI
2. ไม่มีเส้นใดจาก node AI เข้าโซนแดง AI เข้าได้ทางเดียวคือ tool `propose_change` ซึ่งบังคับ `validateOnly: true` (ตรวจกับ Google โดยไม่เปลี่ยนค่า)
3. `kill_switch` หยุดการยิงทันทีโดยงานอื่นยังทำงาน
4. สวิตช์ `enable_*` ปิดทีละงานได้
5. ยังผ่านทุกด่านเดิม: ตรวจลายเซ็น webhook → `/claim` → เทียบค่าจริงกับ `before` → ยิง → อ่านค่ากลับยืนยัน

**ทางเลือก**

| | ก. อนุมัติแบบไฟล์เดียว (ข้อเสนอ) | ข. แยกโซนแดงกลับเป็นไฟล์ของตัวเอง |
|---|---|---|
| ตรงกฎข้อ 2, 4 | ไม่ตรง ต้องมีบันทึกอนุมัติ | ตรง |
| คนแก้ได้ | ต้องจำกัดคนแก้ Main ทั้งไฟล์ | จำกัดเฉพาะไฟล์ยิง Ads ได้ |
| ความง่ายในการดูแล | ดูทั้งระบบในหน้าเดียว Config ที่เดียว | ต้องผูก ID ข้ามไฟล์ 3 จุด Config ซ้ำ 2 ที่ |
| งานที่ต้องทำเพิ่ม | ไม่มี | ย้ายโซนแดงออก ใช้ logic เดิม ไม่ต้องเขียนใหม่ แล้วทดสอบซ้ำ |

**ขอตัดสิน:** ก หรือ ข · ถ้าเลือก ก ขอระบุชื่อคนที่มีสิทธิ์แก้ workflow Main บน n8n เครื่องบริษัท

### B. เพิ่มชนิดคำขอ Target CPA / Target ROAS — ถาม SmartBoss Developer

**ที่มา:** TOR ต้องการปรับ Target CPA / ROAS ได้ แต่ตารางชนิดคำขอในเอกสาร Smartboss มี 7 ชนิด ไม่มีสองชนิดนี้ ฝั่ง n8n รองรับ `set_campaign_target_cpa` และ `set_campaign_target_roas` แล้ว (ยิงได้เฉพาะแคมเปญที่ใช้กลยุทธ์ TARGET_CPA, MAXIMIZE_CONVERSIONS, TARGET_ROAS, MAXIMIZE_CONVERSION_VALUE แบบไม่ใช่ portfolio) ถ้า Smartboss ไม่เปิด AI จะเสนอแล้วโดน 400 ทุกครั้ง

**คำถาม**
- [ ] Smartboss จะเปิดสองชนิดนี้ใน `allowed_types` ไหม
- [ ] ชื่อฟิลด์ใน `before` / `proposed`: เราใช้ `amount` (บาท) สำหรับ Target CPA และ `roas` สำหรับ Target ROAS ตรงกับที่ Smartboss จะใช้ไหม
- [ ] หน่วยของ ROAS: เศษส่วน (เช่น 4.0 = 400%) หรือเปอร์เซ็นต์

**ถ้าไม่เปิด:** เราจะตัดสองชนิดนี้ออกจาก prompt ของ AI และแจ้ง Project Head ว่าข้อนี้ใน TOR ทำไม่ได้ในรอบนี้

### C. ฟิลด์หลักฐานเพิ่มใน `/result` — ถาม SmartBoss Developer

**ที่มา:** TOR ต้องการหลักฐานว่ายิงอะไรไปและใครอนุมัติ เอกสาร Smartboss กำหนด `result.resource_names` อย่างเดียว เราส่งเพิ่ม 3 ฟิลด์

```json
{ "status": "applied", "result": { "resource_names": ["…"], "payload_hash": "sha256…", "approval_code": "ADS-2569-0001", "executed_at": "2026-11-20T06:05:00+07:00" } }
```

ตอน `stale` / `failed` ต่อท้าย `error` ด้วย `[hash …]`

**คำถาม**
- [ ] `/result` รับฟิลด์เกินใน `result` ได้ไหม หรือจะตอบ 400
- [ ] Smartboss จะแสดงหรือเก็บ `payload_hash` ไว้ไหม · ถ้าไม่รับ เราจะเก็บไว้ใน log ของ n8n อย่างเดียว

## งานที่ต้องทำก่อนใช้งานจริง

| # | งาน | ใครทำ | ต้องการอะไร |
|---|---|---|---|
| 1 | สร้าง credential Google Ads OAuth2 และยืนยัน access level ของ Google Cloud project | เรา + เจ้าของบัญชี Google | สิทธิ์ใน Google Cloud project และ test account |
| 2 | ออก token `sbads_…`, Base URL และ webhook secret | SmartBoss | หน้า "การเชื่อมต่อ n8n" |
| 3 | สร้าง API key ของ OpenAI | Project Head | บัญชีที่มีเครดิต |
| 4 | ผูก credential ใหม่ทุก node (ตอนนี้ 7 node ผูก `n8n Academy API Key` ผิดอยู่) | เรา | ข้อ 1–3 |
| 5 | สร้าง Google Ads test account แล้วใส่เลขใน `customer_id` / `allowed_customer_ids` (ตอนนี้เว้นว่างไว้) | เรา + เจ้าของบัญชี Google | ข้อ 8 ของเอกสาร T-2569-0219 |
| 6 | ทดสอบ end-to-end กับ test account: ดึงข้อมูล → AI เสนอ → กดอนุมัติในกลุ่ม → ค่าใน Google เปลี่ยน → บอทตอบผล | เรา + SmartBoss | ข้อ 1–5 |
| 7 | ติดตั้ง n8n บนเครื่อง Windows ของบริษัท + Cloudflare Tunnel เฉพาะ `/webhook/` แล้วเลิกใช้ ngrok และเครื่องเดโม (ngrok ใช้ชั่วคราวช่วงพัฒนาเพื่อต่อ n8n MCP เท่านั้น) | เรา | เครื่อง + โดเมน Cloudflare · ขั้นตอนใน `docs/production-setup-checklist.md` |

**ข้อควรรู้:** บัญชี 896-928-8097 (baanpoolvilla.com) เป็นบัญชีจริง เดิมเราตั้งเลขนี้ไว้ใน `Workflow Config` โดยเข้าใจว่าเป็น test account วันที่ 20 พ.ย. ลบออกแล้ว ตอนนี้ `allowed_customer_ids` ว่าง = node `Account Allowed?` บล็อกทุกใบ ไม่ยิง Google Ads

## แก้แล้วตามเอกสาร (20 พ.ย. 2569)

| เรื่อง | เอกสารกำหนด | แก้เป็น | ทดสอบ |
|---|---|---|---|
| งานตามเก็บใบที่อนุมัติ | ตอน n8n เริ่ม + ทุก 5 นาที | ทุก 5 นาที + ตอน n8n เริ่ม / workflow ถูก publish | ผ่าน (exec 185) |
| เวลาเริ่ม AI วิเคราะห์ | หลังดึงข้อมูลเสร็จ | เริ่มต่อจาก Sync ที่สำเร็จ · Sync ล้มจะไม่วิเคราะห์วันนั้น (แจ้งกลุ่มแทน) | ผ่าน (exec 183, 184) |
| ที่ตั้ง n8n | เครื่อง Windows ของบริษัท + Cloudflare Tunnel เฉพาะ `/webhook/` (T-2569-0219 ข้อ 2, 6) | ยกเลิกแผน n8n Cloud · เขียน checklist ใหม่ `production-setup-checklist.md` | ยังไม่ได้ติดตั้ง |
| บัญชีที่ยอมให้ยิง | ใช้ test account ก่อน (ข้อ 8) | ลบเลขบัญชีจริงออกจาก `customer_id` / `allowed_customer_ids` เว้นว่างไว้ | ตรวจค่าใน n8n แล้ว |

## ส่วนที่ตรงกับเอกสารแล้ว

- Heartbeat ทุก 5 นาที body `{ "version": "1.0", "workflow": "ads-daily" }`
- ส่งข้อมูลตามลำดับ accounts → campaigns → ad-groups → keywords → search-terms → complete · ย้อนหลัง 30 วัน · รอบล้มตั้งสถานะ `failed`
- AI มีแต่เครื่องมืออ่าน (`/settings`, `/report`, `/search-terms`, `/proposals`, `/group`, negative จาก Google) และ `POST /proposals`
- แชท: `/typing` → AI → `/messages` (ตอบกลับ + แท็กคนถาม) · คำสั่งปรับสร้างการ์ดด้วย `source: "command"` + `requested_by_user_id`
- ตรวจลายเซ็น HMAC-SHA256 และ timestamp ไม่เกิน 5 นาที ก่อนทำอะไร
- `/claim` ก่อนแตะ Google ทุกครั้ง · ใช้ค่า `approved` ไม่ใช่ `proposed` · ค่าจริงไม่ตรง `before` = `stale` ไม่ยิง
- วัดผลวันที่ 7 และ 14 ผ่าน `/measurement` · สรุปผลผ่าน `/summaries` พร้อม `notify`
- `ping` ได้ 200 ทันที · เหตุผลที่ถูกปฏิเสธ AI ดึงผ่าน `GET /proposals?status=rejected`

## ขั้นต่อไป

1. Project Head ตัดสินเรื่อง A
2. SmartBoss Developer ตอบเรื่อง B และ C พร้อมออก token, Base URL และ webhook secret
3. สร้าง test account แล้วผูก credential ทดสอบ end-to-end และอัปเดต `docs/test-report.md`
4. ติดตั้งบนเครื่อง Windows ของบริษัทตาม `docs/production-setup-checklist.md`
