# Deploy หน้าเว็บ Smartboss Ads 2.1 ขึ้น Render (ใช้ n8n ตัวที่ออกเน็ตอยู่แล้ว)

```
 เบราว์เซอร์ ──(รหัส UI_PASSWORD)──► Render: smartboss-ads-web ──► Render: PostgreSQL (ต่อจากนอกไม่ได้)
                                         ▲            │
            n8n เรียก API (Bearer token) │            │ กดอนุมัติ → webhook (ลายเซ็น HMAC)
                                         │            ▼
                         https://n8n.poolvillapattayaparty.com ──► Google Ads API
```

| ส่วน | อยู่ที่ไหน | หมายเหตุ |
|---|---|---|
| หน้าเว็บ + API (`workflows-2.1/web`) | Render Web Service **แผนฟรี** (Node 24 ไม่ใช้ Docker) | สร้างจาก `render.yaml` ที่ root ของ repo · หลับเมื่อไม่มีคนเรียก 15 นาที |
| ฐานข้อมูล | Render PostgreSQL **แผนฟรี** | ต่อได้เฉพาะ service ใน Render (`ipAllowList: []`) · **หมดอายุ 30 วัน** (ดูข้อ 5) |
| n8n | `https://n8n.poolvillapattayaparty.com` | มีอยู่แล้ว ไม่ต้อง deploy |

ค่าลับทั้งหมดใส่ใน Render Dashboard หรือ n8n เท่านั้น ห้ามใส่ใน `render.yaml` หรือไฟล์ที่ commit (กฎเหล็กข้อ 8)

---

## 1. เตรียม repo

1. commit และ push งานขึ้น GitHub (`apiwitB/AI-Agent-Google-Ads-Automation---n8n---SmartBoss`) ให้มี `render.yaml` ที่ root และโฟลเดอร์ `workflows-2.1/web`
2. ตรวจว่าไม่มีไฟล์ลับหลุดไป: `.env` ทุกโฟลเดอร์ถูก `.gitignore` กันไว้แล้ว

## 2. สร้างบน Render (ครั้งแรกครั้งเดียว)

1. Render Dashboard → **New → Blueprint** → เลือก repo นี้ → branch `main`
2. Render อ่าน `render.yaml` แล้วจะสร้าง **smartboss-ads-web** (Web Service) และ **smartboss-ads-db** (PostgreSQL) ใน region Singapore
3. กรอกค่าที่ถาม:

   | ค่า | ใส่อะไร |
   |---|---|
   | `SMARTBOSS_WEBHOOK_SECRET` | สุ่มยาวๆ (เช่น `openssl rand -hex 32`) **ต้องเป็นค่าเดียวกับ** `SMARTBOSS_WEBHOOK_SECRET` ใน n8n |
   | `UI_PASSWORD` | รหัสเข้าหน้าเว็บ (ผู้ใช้ `admin`) |

   ส่วน `SMARTBOSS_API_TOKEN` Render สุ่มให้เอง · `DATABASE_URL` Render ต่อกับฐานข้อมูลให้เอง · `N8N_WEBHOOK_URL` ตั้งไว้ใน `render.yaml` แล้ว
4. กด **Apply** แล้วรอ build (`npm ci` แล้ว `node server.js` ราว 2–3 นาที) จนสถานะ **Live** · แผนฟรีไม่ต้องใส่บัตร
5. เปิด URL ของ service (เช่น `https://smartboss-ads-web.onrender.com` ชื่อจริงดูที่หน้า service) → ใส่ `admin` / รหัส `UI_PASSWORD`
6. หน้า **ตั้งค่า** จะแสดง token สำหรับ n8n (ค่าเดียวกับ `SMARTBOSS_API_TOKEN` ใน Render → Environment) และ Webhook URL ที่ชี้ไป n8n

## 3. ตั้งค่า n8n (`https://n8n.poolvillapattayaparty.com`)

1. Credential **Smartboss Webhook Secret** (ชนิด **Crypto**): ช่อง **Hmac Secret** ใส่ค่าเดียวกับ `SMARTBOSS_WEBHOOK_SECRET` ใน Render · เลือกที่ node `Compute Signature` (ไม่ต้องตั้ง environment หรือ restart n8n แล้ว)
2. Credential **Smartboss Ads API** (Header Auth): Name `Authorization` · Value `Bearer <token จากข้อ 2.6>`
   - **Google** (ต้องสร้างใหม่ใน n8n ตัวนี้ credential ไม่ย้ายตามไฟล์ workflow): ชนิด **Google Service Account API** ตั้งชื่อ `Google Service Account account` → ใส่ Service Account Email + Private Key ของ service account ที่ได้รับสิทธิ์ในบัญชี Google Ads → **เปิด "Set up for use in HTTP Request node"** และใส่ Scope `https://www.googleapis.com/auth/adwords`
   - **OpenAI** ตั้งชื่อ `OpenAI account`
   - **GA4**: Google Service Account API อีกตัว ตั้งชื่อ `Google Service Account account 2 GA4` · scope `https://www.googleapis.com/auth/analytics.readonly https://www.googleapis.com/auth/tagmanager.readonly`
   - **Meta**: ชนิด Facebook Graph API ตั้งชื่อ `Facebook Graph account` · token สิทธิ์ `ads_read` อย่างเดียว
   - ตั้งชื่อตามนี้แล้ว import ไฟล์จะผูกให้เอง ถ้าชื่อไม่ตรงต้องเลือก credential เองที่ทุก node ของ Google (10 node: `Fetch *`, `Validate With Google`, `Read Current Value`, `Mutate Google Ads`, `Read Back Value`) · ถ้าไม่ผูกจะได้ error `Request is missing required authentication credential`
3. Import `w5-error.json` และ `w-all-in-one.json` (แค่ 2 ไฟล์นี้) แล้วตั้ง `smartboss_base_url` = URL ของ Render **ไม่มี / ท้าย** เช่น `https://smartboss-ads-web.onrender.com`
   - ตั้งที่ node **Workflow Config** ไฟล์ละ 1 จุด · ไฟล์หลักใส่เลขบัญชี Google, Meta และ GA4 ที่จุดเดียวกันนี้
   - หรือสร้างไฟล์ใหม่ที่ใส่ URL ไว้แล้ว แล้ว import ทับ: `$env:SMARTBOSS_BASE_URL = "https://smartboss-ads-web.onrender.com"; node workflows-2.1/build.js` (ไม่ตั้ง = `http://smartboss-web:8080` ใช้ได้เฉพาะ n8n ในเครื่องเดียวกับ Docker ของเว็บ)
   - ถ้าได้ error `getaddrinfo ENOTFOUND smartboss-web` แปลว่ายังใช้ค่าเริ่มต้นอยู่
4. **Publish** workflow ที่มี W4 (webhook `smartboss-ads-2-1`) เพราะเว็บเรียก production URL `https://n8n.poolvillapattayaparty.com/webhook/smartboss-ads-2-1`
5. เมนู ⋯ → Settings ของไฟล์รวม: **Timezone = Asia/Bangkok** และ **Error Workflow = W5** (import ลง workflow เดิมแล้วค่านี้ไม่ตามมา ถ้าไม่ตั้ง งานรันตามเวลาของเครื่อง n8n)
6. ทดสอบ: กด Execute ที่ node `Daily 06:00` → หน้าเว็บบน Render ต้องมีข้อมูลและโพสต์ผลเปรียบเทียบเข้าแชท → หน้า Log ของเว็บต้องเห็น request จาก n8n ได้ 200

## 4. ย้ายข้อมูลจากเครื่อง (ไม่บังคับ)

ถ้าอยากเอาข้อมูล/การ์ดที่มีในเครื่อง (Postgres ใน Docker ที่ 127.0.0.1:5433) ขึ้นไปด้วย ไม่งั้นรัน Sync ใหม่ก็ได้ข้อมูล 35 วันกลับมาเอง:

1. Render → smartboss-ads-db → **Networking**: เพิ่ม IP เครื่องเราชั่วคราว แล้วคัด **External Database URL**
2. ส่งออกจากเครื่องแล้วนำเข้า:

```powershell
docker exec workflows21-postgres pg_dump -U smartboss -d smartboss --no-owner --data-only -f /tmp/smartboss.sql
```

```powershell
docker cp workflows21-postgres:/tmp/smartboss.sql .\smartboss.sql
```

```powershell
docker run --rm -v "${PWD}:/w" postgres:17-alpine psql "<External Database URL>" -f /w/smartboss.sql
```

3. ลบ IP ออกจาก Networking ตามเดิม และลบ `smartboss.sql` ทิ้ง (มีข้อมูลบัญชีโฆษณา)
4. หมายเหตุ: เปิดเว็บบน Render ให้ Live ก่อน (เว็บสร้างตารางเอง) แล้วค่อยนำเข้า · แถวของตาราง `kv` (token, webhook URL, ตั้งค่า) จะขึ้น error ซ้ำ ไม่เป็นไร เว็บใช้ค่าของ Render ต่อ ส่วนข้อมูลอื่นเข้าครบ

## 5. แผนฟรี: สิ่งที่ต้องรู้และต้องทำ

| เรื่อง | ผลกับระบบนี้ | ทำอย่างไร |
|---|---|---|
| เว็บหลับเมื่อไม่มีคนเรียก 15 นาที | ครั้งแรกที่ n8n หรือคนเปิดหน้าเว็บจะรอราว 1 นาที แล้วใช้ได้ปกติ · ปุ่มอนุมัติไม่กระทบ (ส่งจากเว็บไป n8n ที่เปิดตลอด) | ไม่ต้องทำอะไร · ถ้า n8n ล้มเพราะรอนาน ตั้ง Timeout ของ node เรียกเว็บแรกเป็น 120 วินาที |
| ชั่วโมงใช้งานฟรีต่อเดือนมีจำกัด | เว็บเดียวที่หลับเกือบทั้งวันใช้ไม่หมด | ไม่ต้องทำอะไร |
| **ฐานข้อมูลฟรีหมดอายุ 30 วันหลังสร้าง** | ข้อมูลโฆษณา การ์ด แชท และประวัติหายทั้งหมด | สำรองก่อนครบกำหนด แล้วสร้างใหม่ (ด้านล่าง) · หรือรัน Sync ใหม่ได้ข้อมูลโฆษณา 35 วันคืนมา แต่การ์ดและแชทเก่าจะไม่กลับมา |
| ฐานข้อมูลฟรีมีได้ 1 ตัวต่อ workspace | ต้องลบตัวเก่าก่อนสร้างตัวใหม่ | สำรองก่อนลบเสมอ |

เงื่อนไขแผนฟรีของ Render เปลี่ยนได้ ตรวจที่ render.com/pricing และ render.com/docs/free ก่อนใช้

### ก่อนครบ 30 วัน: สำรองแล้วสร้างฐานข้อมูลใหม่

1. Render → smartboss-ads-db → ดูวันหมดอายุที่หน้า Info (Render ส่งอีเมลเตือนด้วย)
2. **Networking**: เพิ่ม IP เครื่องเราชั่วคราว แล้วคัด **External Database URL**
3. สำรอง (ได้ไฟล์ `smartboss-backup.sql` ในโฟลเดอร์ปัจจุบัน):

```powershell
docker run --rm -v "${PWD}:/w" postgres:17-alpine pg_dump "<External Database URL>" --no-owner --clean --if-exists -f /w/smartboss-backup.sql
```

4. ลบ smartboss-ads-db เดิม → Render → Blueprint ของ repo นี้ → **Manual Sync** (Render สร้างฐานข้อมูลฟรีตัวใหม่ชื่อเดิมและผูก `DATABASE_URL` ให้เว็บเอง)
5. ฐานข้อมูลใหม่: เพิ่ม IP ใน Networking แล้วนำข้อมูลกลับ (ใช้ External URL ของตัวใหม่):

```powershell
docker run --rm -v "${PWD}:/w" postgres:17-alpine psql "<External Database URL ตัวใหม่>" -f /w/smartboss-backup.sql
```

   ถ้าขึ้น `ERROR: unrecognized configuration parameter "transaction_timeout"` ข้ามได้ (เกิดเมื่อฐานข้อมูลเป็น Postgres 16 แต่ไฟล์สำรองทำด้วย 17 ข้อมูลเข้าครบ)
6. ไฟล์สำรองสร้างตารางใหม่ทับ (`--clean`) จึงได้ token และตั้งค่าเดิมกลับมาด้วย · ลบ IP ออกจาก Networking · Restart เว็บ (Manual Deploy → Restart) · ลบไฟล์ `smartboss-backup.sql` (มีข้อมูลบัญชีโฆษณา)
7. ถ้าไม่อยากทำทุก 30 วัน: เปลี่ยน `plan: free` ของ databases ใน `render.yaml` เป็นแผนจ่ายเงิน หรือใช้ Postgres ฟรีที่ไม่หมดอายุภายนอก (เช่น Neon) แล้วใส่ `DATABASE_URL` เอง + `DATABASE_SSL=true`

## 6. อัปเดตครั้งต่อไป

- แก้โค้ดใน `workflows-2.1/web` → commit + push → Render build และ deploy ใหม่เอง (`autoDeploy` + `rootDir`)
- แก้ workflow → แก้ `build.js` → `node workflows-2.1/build.js` → import เข้า n8n ใหม่ (Render ไม่เกี่ยว)

## 7. ความปลอดภัย

- หน้าเว็บ: เปิดจากโดเมนจริงได้เฉพาะเมื่อตั้ง `UI_PASSWORD` (HTTP Basic Auth) · ไม่ตั้ง = ปฏิเสธทุก request ที่ไม่ใช่ localhost
- API ของ n8n: Bearer token แยกจากรหัสหน้าเว็บ
- ปุ่มอนุมัติ → n8n: ลงลายเซ็น HMAC-SHA256 ด้วย `SMARTBOSS_WEBHOOK_SECRET` และ W4 ตรวจก่อนทำงาน
- ฐานข้อมูล: ไม่เปิดให้ต่อจากนอก Render
- **ข้อควรระวัง n8n:** URL `https://n8n.poolvillapattayaparty.com/home/workflows` แปลว่าหน้า editor ของ n8n เปิดออกเน็ตด้วย ซึ่งต่างจากแผนใน CLAUDE.md (เปิดแค่ `/webhook/` ผ่าน Cloudflare Tunnel) ควรกันหน้า editor ไว้ (เช่น Cloudflare Access) และเปิด 2FA ของบัญชี n8n
- โหมดจำลอง (`google_write_mode = simulate`) ยังเป็นค่าเริ่มต้น และบัญชีที่ใช้เป็นบัญชีจริง (กฎเหล็กข้อ 9)

## 8. แก้ปัญหา

| อาการ | สาเหตุ / วิธีแก้ |
|---|---|
| n8n ได้ `401 token ไม่ถูกต้อง` | token ใน credential ไม่ตรงกับหน้าตั้งค่าของเว็บ Render หรือ `smartboss_base_url` ยังชี้ที่เครื่อง |
| เปิดหน้าเว็บได้ 403 "เปิดได้จาก localhost เท่านั้น" | ยังไม่ได้ตั้ง `UI_PASSWORD` ใน Render → Environment |
| กดอนุมัติแล้ว n8n ไม่ทำงาน | ดูหน้า Log → Webhook ของเว็บ: 404 = W4 ยังไม่ publish · ลายเซ็นไม่ผ่าน = secret สองฝั่งไม่ตรง · Webhook URL แก้ได้ที่หน้าตั้งค่า (ค่าที่บันทึกไว้ในฐานข้อมูลมาก่อน env) |
| ครั้งแรกเปิดช้า ~1 นาที | แผนฟรีหลับอยู่ ปกติ · รอแล้วรีเฟรช |
| Deploy ล้มตอนเริ่ม | Render → Logs · ถ้าต่อฐานข้อมูลไม่ได้ ตรวจว่า `DATABASE_URL` มาจาก `smartboss-ads-db` (Internal URL) และฐานข้อมูลยังไม่หมดอายุ |
| หน้าเว็บว่างทั้งหมดหลังใช้มาราวเดือน | ฐานข้อมูลฟรีหมดอายุ → ทำตามข้อ 5 |
