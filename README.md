# Smartboss Ads Agent

เอกสารเริ่มต้นสำหรับคนที่มารับช่วงพัฒนาโปรเจกต์ระบบช่วยดูแลโฆษณา Google Ads และ Meta Ads ผ่าน Smartboss, n8n และ AI

> ก่อนแก้โค้ดหรือ workflow ให้อ่าน [AGENTS.md](AGENTS.md) และ [CLAUDE.md](CLAUDE.md) ก่อนเสมอ เอกสารสองไฟล์นี้เป็นแหล่งกฎและบริบทหลักของโปรเจกต์

## โปรเจกต์นี้ทำอะไร

ระบบดึงข้อมูลโฆษณาไปเก็บและสรุปผล จากนั้น AI ช่วยวิเคราะห์หรือร่างคำแนะนำ ผู้ใช้รับรายงานและการ์ดขออนุมัติใน Smartboss เมื่อต้องเปลี่ยนค่าโฆษณา ระบบต้องตรวจการอนุมัติและค่าปัจจุบันก่อนดำเนินการ

```mermaid
flowchart LR
  A[Google Ads / Meta Ads / GA4] -->|อ่านข้อมูล| N[n8n workflows]
  N -->|sync และรายงาน| S[Smartboss web + API]
  N -->|วิเคราะห์| AI[AI / rules]
  AI -->|ข้อเสนอ| S
  U[ผู้ใช้] -->|อนุมัติการ์ด| S
  S -->|callback| N
  N -->|หลังตรวจอนุมัติและค่าปัจจุบัน| G[Google Ads]
```

## สถานะและจุดเริ่มต้นที่ควรรู้

โปรเจกต์มีหลายรุ่นและไฟล์สำรองจำนวนมาก อย่าถือว่าไฟล์ที่ใหม่กว่าในชื่อเป็น workflow ที่ใช้อยู่โดยอัตโนมัติ

- ชุด **workflows 2.1** เป็นชุดเว็บ/API และ workflow หลักที่อธิบายการใช้งานปัจจุบันใน [workflows-2.1/README.md](workflows-2.1/README.md) มีเว็บและ PostgreSQL; workflow รวมอยู่ที่ `workflows-2.1/workflows/w-all-in-one.json` และ workflow แจ้ง error คือ `w5-error.json`.
- เอกสารสถานะและการตัดสินใจที่ขยายภาพรวมไว้ใน [CLAUDE.md](CLAUDE.md); เอกสารการวางระบบแบบอื่น เช่น v7/v8 ใช้เป็นข้อมูลประกอบ ไม่ใช่สิ่งยืนยันว่า deploy หรือเปิดใช้งานแล้ว
- สถานะตามเอกสารที่ตรวจเมื่อ 2026-12-24: เว็บ 2.1 และ workflow ระบุว่าถูก deploy/import แล้ว แต่ credential, timezone, publish state และสิทธิ์ API ต้องตรวจใน n8n ปัจจุบันก่อนถือว่า end-to-end ใช้งานได้
- W4 รับ webhook พร้อม HMAC; ใช้ node `Compute Signature` กับ n8n Crypto credential `Smartboss Webhook Secret` และปฏิเสธลายเซ็นที่เกิน 5 นาที ส่วน `Wake Web` ช่วยปลุกเว็บ Render ก่อน route งานเมื่อ service หลับ ดูรายละเอียดใน README ของ 2.1
- `workflows/` ที่ root มี workflow รุ่นก่อนและงานทดลอง ส่วน `backups/` เป็นไฟล์เก็บย้อนหลัง ห้ามนำไปเปิดพร้อม workflow หลักโดยไม่ตรวจ trigger, webhook และสถานะใน n8n ก่อน

## โครงสร้างโฟลเดอร์

| โฟลเดอร์/ไฟล์ | ใช้ทำอะไร |
|---|---|
| `workflows-2.1/` | เว็บ, PostgreSQL, workflow และ source สำหรับ build ชุด 2.1 |
| `workflows-2.1/build.js` | สร้าง workflow JSON จาก source ของชุด 2.1 |
| `workflows-2.1/code/`, `prompts/` | logic Code node และ prompt AI |
| `workflows/` | workflow exports รุ่นเก่า/ทดลอง และ workflow Step 1 |
| `scripts/` | สร้างหรือปรับ exports ของ workflow รุ่นอื่น |
| `docs/` | สัญญา API, คู่มือ, การออกแบบ, สถานะและแผนงาน |
| `tests/` | สคริปต์ตรวจโครงสร้างและผลทดสอบเดิม |
| `postman/` | Postman collection/environment และตัวอย่างทดสอบ webhook |
| `smartboss-mock/` | Smartboss mock รุ่นเก่า ใช้ทดสอบเฉพาะเมื่อคู่มือระบุ |
| `backups/` | snapshot ก่อนหน้า เก็บไว้ใช้อ้างอิง/กู้คืน |

## วิธีเริ่มพัฒนาชุด 2.1

สิ่งที่ต้องมี: Docker Desktop, Node.js และ n8n ตามการตั้งค่าเครื่อง/instance ในคู่มือชุด 2.1

1. อ่าน [คู่มือ workflows 2.1](workflows-2.1/README.md) และ [สัญญา API ของ Smartboss](docs/smartboss-ads-api.md) ก่อนแก้ flow หรือ API
2. เข้าโฟลเดอร์ `workflows-2.1/` และเริ่มระบบใน PowerShell:

   ```powershell
   .\start.ps1
   ```

3. เปิดหน้าเว็บที่ `http://localhost:8091` ตาม README ชุด 2.1
4. หากแก้ workflow ให้แก้ source (`build.js`, `code/`, `prompts/` หรือ `code/node-notes.js`) แล้วสร้าง export ใหม่:

   ```powershell
   node build.js
   ```

5. ทำตามขั้นตอน import และผูก credentials ใน [workflows-2.1/README.md](workflows-2.1/README.md) ก่อนใช้งาน n8n

คำสั่งตรวจ workflow ที่คู่มือชุด 2.1 ระบุไว้:

รันจากโฟลเดอร์ `workflows-2.1/`:

```powershell
node test-workflows.js
```

การตรวจนี้ครอบคลุม checks ใน repo; ไม่ได้ยืนยันการทำงาน end-to-end บน n8n จริงหรือสิทธิ์ API ภายนอก

## แผนที่การไหลของข้อมูลใน 2.1

- **W1 Sync** อ่าน metrics จาก Google Ads แล้วส่งข้อมูลเข้าเว็บ/API Smartboss; มี workflow แยกสำหรับ Meta/GA4 ตามชุดหลัก
- **W3 Weekly AI** อ่านรายงานและข้อมูลเปรียบเทียบ ให้ Analyst, Optimizer และ Reviewer สร้าง/ตรวจข้อเสนอ ก่อนสร้างการ์ด
- **W4 Execute** รับ callback จากการ์ด, คำนวณ/ตรวจ HMAC ผ่าน n8n Crypto credential, ตรวจอายุลายเซ็น 5 นาทีและ kill switch, claim ข้อเสนอ, อ่านค่า Ads ปัจจุบัน, เทียบค่าก่อนแก้ แล้วจึงทำตามโหมดที่ตั้งไว้
- **W5 Error** แจ้งเหตุเมื่อ workflow ล้ม
- **W9 Advisor** สรุปคำแนะนำจากผลของ AI เป็นข้อความ ไม่สร้างการ์ดและไม่เขียน Ads

รายละเอียด trigger, fields, โหมดจำลอง และ import อยู่ใน README ของชุด 2.1 อย่าอนุมานค่า runtime จากไฟล์ export อย่างเดียว: credentials และค่าบางอย่างอยู่ใน n8n หรือ environment ของเครื่อง

## กฎความปลอดภัยที่ต้องรักษา

- **ห้ามแก้ Google Ads หากไม่มี proposal ที่สถานะ `approved`** และมี `proposal_id` ที่ตรวจสอบได้
- ทางเขียน Ads มีจุดเดียว คือ node `Mutate Google Ads` ใน W4; ห้ามเพิ่ม `mutate` ไว้ใน workflow อื่นหรือให้ AI ต่อเข้า node นี้โดยตรง
- ก่อนเขียนต้อง claim สำเร็จ ตรวจสิทธิ์/สถานะ/อายุ และอ่านค่าปัจจุบันมาเทียบกับค่าก่อนแก้ เพื่อกันข้อเสนอ stale หรือการ execute ซ้ำ
- ใช้ **Google Ads test account** ในการเดโมและทดสอบ ห้ามนำเลขบัญชีลูกค้าหรือ credentials ลง repo
- secrets ต้องเก็บใน n8n Credentials หรือ secret store ที่คู่มือกำหนดเท่านั้น ห้าม commit token, key, webhook secret หรือ `.env` จริง
- โหมดที่เขียนต้องเริ่มแบบปลอดภัยตามคู่มือ (2.1 ใช้ `google_write_mode = simulate` เป็นค่าเริ่มต้น); อย่าเปิด `live` หรือเพิ่มบัญชีใน allowlist โดยไม่มีการอนุมัติและ test account
- ห้ามลบ entity หรือแก้ billing, conversion settings และ account access; ตรวจ guardrails และ audit log ตาม [CLAUDE.md](CLAUDE.md)

## แนวทางรับงานต่อ

1. ตรวจ `git status` ก่อนแก้ เพื่อรักษางานที่มีอยู่
2. ระบุให้ได้ก่อนว่าจะแก้ชุดใด: 2.1, v7, Main รุ่นเดิม หรือเอกสาร อย่าแก้ export คนละรุ่นโดยคิดว่าเป็น source เดียวกัน
3. อ่านเอกสารเฉพาะส่วนนั้นและ API contract ที่เกี่ยวข้อง จากนั้นแก้ source of truth แล้ว build หากจำเป็น
4. เพิ่ม/ปรับคำอธิบาย node และเอกสารประกอบเมื่อเพิ่ม flow ใหม่
5. รันทดสอบที่คู่มือของชุดนั้นระบุ และบอกขอบเขตการทดสอบให้ชัด; อย่าทดสอบด้วยการยิงไปบัญชีจริง
6. ก่อน import/publish ตรวจ workflow ซ้ำ, kill switch, allowlist, credentials และไม่มี workflow ซ้ำที่เปิดอยู่

## เอกสารสำคัญ

- [กฎและภาพรวมโปรเจกต์ — CLAUDE.md](CLAUDE.md)
- [คู่มือใช้งานและพัฒนา workflows 2.1](workflows-2.1/README.md)
- [สัญญา Smartboss Ads API](docs/smartboss-ads-api.md)
- [เช็กลิสต์การตั้งค่าระบบจริง](docs/production-setup-checklist.md)
- [คู่มือ rollback](docs/rollback-runbook.md)
- [คู่มือผู้ใช้](docs/user-manual.md)
- [Postman collection guide](postman/README.md)

## สิ่งที่ควรตรวจสอบก่อนปิดงาน

สถานะ credential, URL, workflow ที่ publish อยู่, test account และสิทธิ์ Google Ads เปลี่ยนได้ตาม instance จึงควรตรวจใน n8n/Smartboss ปัจจุบันก่อนสรุปว่าใช้งานได้จริง เอกสารที่ค้างอยู่หรือมีเครื่องหมาย TODO ให้ถือเป็นงานที่ยังต้องยืนยัน ไม่ใช่การตั้งค่าที่เสร็จแล้ว
