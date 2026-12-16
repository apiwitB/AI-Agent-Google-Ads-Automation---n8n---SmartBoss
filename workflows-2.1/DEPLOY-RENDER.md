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
| หน้าเว็บ + API (`workflows-2.1/web`) | Render Web Service (Docker) | สร้างจาก `render.yaml` ที่ root ของ repo |
| ฐานข้อมูล | Render PostgreSQL | ต่อได้เฉพาะ service ใน Render (`ipAllowList: []`) |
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
4. กด **Apply** แล้วรอ build (ครั้งแรกราว 3–5 นาที) จนสถานะ **Live**
5. เปิด URL ของ service (เช่น `https://smartboss-ads-web.onrender.com` ชื่อจริงดูที่หน้า service) → ใส่ `admin` / รหัส `UI_PASSWORD`
6. หน้า **ตั้งค่า** จะแสดง token สำหรับ n8n (ค่าเดียวกับ `SMARTBOSS_API_TOKEN` ใน Render → Environment) และ Webhook URL ที่ชี้ไป n8n

## 3. ตั้งค่า n8n (`https://n8n.poolvillapattayaparty.com`)

1. Environment ของ n8n (ตั้งที่เครื่องที่รัน n8n แล้ว restart):
   - `SMARTBOSS_WEBHOOK_SECRET=<ค่าเดียวกับใน Render>`
   - `NODE_FUNCTION_ALLOW_BUILTIN=crypto` (W4 ใช้ตรวจลายเซ็น)
2. Credential **Smartboss Ads API** (Header Auth): Name `Authorization` · Value `Bearer <token จากข้อ 2.6>`
3. ใน workflow ตั้ง `smartboss_base_url` = URL ของ Render **ไม่มี / ท้าย** เช่น `https://smartboss-ads-web.onrender.com`
   - ไฟล์รวม: **Sync Config**, **AI Config**, **Execute Config** · W5: **Workflow Config**
   - หรือแก้ใน `workflows-2.1/build.js` (ค้น `smartboss-web:8080`) แล้ว `node workflows-2.1/build.js` และ import ใหม่
4. **Publish** workflow ที่มี W4 (webhook `smartboss-ads-2-1`) เพราะเว็บเรียก production URL `https://n8n.poolvillapattayaparty.com/webhook/smartboss-ads-2-1`
5. ตั้ง W5 เป็น Error Workflow ของไฟล์รวม
6. ทดสอบ: กด `Manual Run (Sync)` → หน้าเว็บบน Render ต้องมีข้อมูลและโพสต์ผลเปรียบเทียบเข้าแชท → หน้า Log ของเว็บต้องเห็น request จาก n8n ได้ 200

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
docker run --rm -v "${PWD}:/w" postgres:16-alpine psql "<External Database URL>" -f /w/smartboss.sql
```

3. ลบ IP ออกจาก Networking ตามเดิม และลบ `smartboss.sql` ทิ้ง (มีข้อมูลบัญชีโฆษณา)
4. หมายเหตุ: ตาราง `kv` มี token และ webhook URL ของเครื่อง ถ้านำเข้าด้วย หน้าเว็บจะใช้ค่าจากเครื่อง ให้ตรวจที่หน้าตั้งค่าอีกครั้ง

## 5. ค่าใช้จ่าย (ตรวจราคาล่าสุดที่ render.com/pricing ก่อนเลือก)

| แผน | Web Service | PostgreSQL | เหมาะกับ |
|---|---|---|---|
| ฟรี | free (หลับเมื่อไม่มีคนเรียก 15 นาที ปลุกราว 1 นาที) | free (ถูกลบหลัง 30 วัน) | ลองระบบเท่านั้น |
| เริ่มต้น (ใน `render.yaml`) | starter | basic-256mb | ใช้งานจริงช่วงเดโม |

ข้อมูลจริงบัญชีนี้ราว 40,000 แถวต่อรอบ sync (เขียนทับวันเดิม) ฐานข้อมูลเล็กสุดพอ

## 6. อัปเดตครั้งต่อไป

- แก้โค้ดใน `workflows-2.1/web` → commit + push → Render build และ deploy ใหม่เอง (`autoDeploy` + `buildFilter`)
- แก้ workflow → แก้ `build.js` → `node workflows-2.1/build.js` → import เข้า n8n ใหม่ (Render ไม่เกี่ยว)

## 7. ความปลอดภัย

- หน้าเว็บ: เปิดจากโดเมนจริงได้เฉพาะเมื่อตั้ง `UI_PASSWORD` (HTTP Basic Auth) · ไม่ตั้ง = ปฏิเสธทุก request ที่ไม่ใช่ localhost
- API ของ n8n: Bearer token แยกจากรหัสหน้าเว็บ
- ปุ่มอนุมัติ → n8n: ลงลายเซ็น HMAC-SHA256 ด้วย `SMARTBOSS_WEBHOOK_SECRET` และ W4 ตรวจก่อนทำงาน
- ฐานข้อมูล: ไม่เปิดให้ต่อจากนอก Render
- **ข้อควรระวัง n8n:** URL `https://n8n.poolvillapattayaparty.com/home/workflows` แปลว่าหน้า editor ของ n8n เปิดออกเน็ตด้วย ซึ่งต่างจากแผนใน CLAUDE.md (เปิดแค่ `/webhook/` ผ่าน Cloudflare Tunnel) ควรกันหน้า editor ไว้ (เช่น Cloudflare Access) และเปิด 2FA ของบัญชี n8n
- โหมดจำลอง (`google_write_mode = simulate`) ยังเป็นค่าเริ่มต้น และบัญชี 896-928-8097 เป็นบัญชีจริง (กฎเหล็กข้อ 9)

## 8. แก้ปัญหา

| อาการ | สาเหตุ / วิธีแก้ |
|---|---|
| n8n ได้ `401 token ไม่ถูกต้อง` | token ใน credential ไม่ตรงกับหน้าตั้งค่าของเว็บ Render หรือ `smartboss_base_url` ยังชี้ที่เครื่อง |
| เปิดหน้าเว็บได้ 403 "เปิดได้จาก localhost เท่านั้น" | ยังไม่ได้ตั้ง `UI_PASSWORD` ใน Render → Environment |
| กดอนุมัติแล้ว n8n ไม่ทำงาน | ดูหน้า Log → Webhook ของเว็บ: 404 = W4 ยังไม่ publish · ลายเซ็นไม่ผ่าน = secret สองฝั่งไม่ตรง · Webhook URL แก้ได้ที่หน้าตั้งค่า (ค่าที่บันทึกไว้ในฐานข้อมูลมาก่อน env) |
| ครั้งแรกเปิดช้า ~1 นาที | แผน free หลับอยู่ (แผน starter ไม่หลับ) |
| Deploy ล้มตอนเริ่ม | Render → Logs · ถ้าต่อฐานข้อมูลไม่ได้ ตรวจว่า `DATABASE_URL` มาจาก `smartboss-ads-db` (Internal URL) |
