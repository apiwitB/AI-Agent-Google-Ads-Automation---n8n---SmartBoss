# v7: ทำความเข้าใจ flow ใหม่ + แผนปรับ

เทียบความเข้าใจของผู้ใช้กับ workflow จริง (`workflows/smartboss-ads-agent-v7.json`) ไล่จากเส้นเชื่อมใน JSON ณ 2026-12-14
ยังไม่ได้แก้ workflow ตามแผนในไฟล์นี้

---

## 1. ภาพรวมทั้ง workflow

ทุก trigger เข้า `Workflow Config` → `Route Trigger` แล้วแยกเป็น 6 ทาง

```mermaid
flowchart TD
  T1[Daily 06:00 / Manual Run] --> RT{Route Trigger}
  T2[Webhook จาก Smartboss<br/>ตรวจ HMAC] --> RT
  T3[Budget Guard ทุกชั่วโมง] --> RT
  T4[Heartbeat ทุก 5 นาที] --> RT

  RT -->|daily| S0[0️⃣ Sync + วิเคราะห์ ทุกวัน]
  RT -->|daily, analysis.force| C7[1️⃣–3️⃣ รอบเสนอปรับ ทุก 7 วัน]
  RT -->|proposal.approved| EX[4️⃣ ยิงคำขอที่อนุมัติ]
  RT -->|proposal.rejected| RJ[บันทึกการปฏิเสธ]
  RT -->|budget_guard| BG[Budget Guard]
  RT -->|heartbeat| HB[POST /heartbeat]
```

`daily` ส่งเข้า 2 แถวพร้อมกัน (execution order v1: แถว Sync อยู่สูงกว่าบนผัง จึงทำก่อน แล้วค่อยเป็นรอบ 7 วัน)

---

## 2. เทียบความเข้าใจ

| # | ความเข้าใจของผู้ใช้ | ระบบจริง | ตรงไหม |
|---|---|---|---|
| 1 | สองแถวที่ออกจาก daily เหมือนกัน ต่างแค่ daily กับ 7 วัน | **ข้อมูลต้นทางซ้ำกันจริง** แต่ **ผลลัพธ์คนละอย่าง**: แถว 0️⃣ ได้ **รายงาน** (`/analyses` ให้คนอ่าน ไม่มีการ์ด) · แถว 7 วันได้ **การ์ดขออนุมัติ** (`/proposals`) · ช่วงเวลาก็ต่าง: แถว 0️⃣ ดู 30 วัน (sync 60 วัน) · แถว 7 วันดู 7 วันที่จบเมื่อ 3 วันก่อน (เผื่อ conversion มาช้า) และทำงานจริงเฉพาะวันที่ครบรอบ (`Cycle Due?`) | ตรงบางส่วน |
| 2 | แถว sync ละเอียดกว่า + มี AI Recommend | ใช่ ดึง 4 ระดับ (แคมเปญ / กลุ่มโฆษณา / คีย์เวิร์ด / คำค้น) เก็บใน Smartboss แล้วให้ `/report` คิด KPI · กฎ `ad-performance-analyze` ใช้ได้ทั้ง CPA และ ROAS (`primary_kpi = auto`) ส่วนกฎของแถว 7 วันยึด ROAS ซึ่งบัญชีนี้เป็น 0 จึงคัดคีย์เวิร์ดไม่ออก | ตรง |
| 3 | สเปคต้องการ loop 3 ตัว: Analysis → Optimization → Manager | มีครบในแถว 7 วัน ดูข้อ 3 | ตรง |
| 4 | AI Recommend คล้าย Analysis Agent | ใช่ หน้าที่เดียวกัน (หาปัญหา/โอกาสพร้อมตัวเลข) ต่างที่ขอบเขตและคนอ่าน: Recommend = ทั้งบัญชี เขียนให้คนอ่าน · Analysis Agent = ทีละแคมเปญ เขียน JSON ให้ Optimization อ่าน | ตรง |
| 5 | Manager ผ่านแล้วเอาค่าไป apply กับ Google | **ไม่ตรง** Manager ผ่าน = **สร้างการ์ด** เท่านั้น ต้องมี **คนกดอนุมัติ** ก่อนถึงจะไปทาง apply (กฎเหล็กข้อ 1) · v6 เคยให้ confidence ≥ 80% ปรับเองได้ แต่ v7 ปิดถาวร (`Confidence ≥ 80%?` มีเงื่อนไข `false` ทุกข้อเสนอไปทางการ์ด) | **ต่าง** |
| 6 | ไม่ได้เขียนค่าจริง เพราะมีสิทธิ์แค่อ่าน | ถูก แต่มีกันไว้ 3 ชั้น: (1) `execute_mode = validate_only` (2) `allowed_customer_ids` ว่าง (3) Service Account มีสิทธิ์แค่อ่าน · ข้อ 1–2 ทำให้ `Apply Change` ส่ง `validateOnly: true` เสมอ | ตรง (มีข้อควรระวังข้อ 4.2) |

---

## 3. loop 3 AI ในแถว 7 วัน (ของจริง)

```mermaid
flowchart LR
  D[ดึง Google 7 วัน<br/>+ ประวัติการแก้] --> K[KPI + คัดคีย์เวิร์ดด้วยกฎ]
  K --> G{Enough Data?<br/>ช่วงพัก + มีของให้ปรับ}
  G -->|ไม่ผ่าน| SUM[/summaries<br/>บอกเหตุผล/]
  G -->|ผ่าน| A[Analysis Agent]
  A --> O[Optimization Agent<br/>ร่าง ค่าเดิม → ค่าใหม่]
  O --> V{Proposal Valid?<br/>schema}
  V --> M[Manager Agent<br/>ให้คะแนน + get_past_proposals]
  M -->|revise งบ 1 รอบ| O
  M --> BR{Pass Business Rules?<br/>±30%, แบรนด์, conversion = 0}
  BR -->|ผ่าน| VG[Validate With Google<br/>validateOnly]
  VG -->|ผ่าน| CS[Chat Summary] --> CARD[/POST /proposals<br/>การ์ดเข้ากลุ่ม/]
  BR -->|ไม่ผ่าน / reject| LOG[Log]
  VG -->|Google ไม่รับ| LOG
```

ต่อจากการ์ด (คนกด ✅ ใน Smartboss → webhook `proposal.approved`):

```mermaid
flowchart LR
  W[webhook approved] --> CL[/POST /claim/]
  CL --> KS{Kill Switch Off?}
  KS -->|ปิดอยู่| KB[/result: blocked/]
  KS --> RC[อ่านค่าปัจจุบันจาก Google]
  RC --> MT{ยังตรงกับ before?}
  MT -->|ไม่ตรง| ST[stale]
  MT -->|ตรง| AP[Apply Change<br/>v7 = validateOnly]
  AP --> RB[อ่านยืนยัน] --> RS[/POST /result/]
  ST --> RS
```

AI ใช้ 5 จุด: Analysis, Optimization, Manager, Chat Summary (เขียนเหตุผลบนการ์ด) และ AI Recommend (แถว 0️⃣)
ต่อ 1 แคมเปญใช้ LLM 4 ครั้ง (+ JSON Fixer ถ้าตอบผิด schema)

---

## 4. ปัญหาที่เจอจากการเทส

### 4.1 รอบ 7 วันไปจบที่ "Show Not Enough Data" ทั้ง 3 แคมเปญ
- ข้อมูล **พอ** (`budget_eligible: true`, conversion 36–100) แต่ติด **ช่วงพัก** (`stop_kind: cooldown`)
- กฎ: มีการแก้ในบัญชีตั้งแต่ต้นช่วงวิเคราะห์จนถึงพรุ่งนี้ → ข้ามแคมเปญนั้น · บัญชีนี้มีคนแก้ 11, 12, 13 ธ.ค. ทั้งที่ช่วงวิเคราะห์คือ 5–11 ธ.ค.
- ถึงผ่านช่วงพัก การ์ดคีย์เวิร์ดก็ยังไม่ออก: กฎแบ่งกลุ่มยึด ROAS (บัญชีนี้ = 0) และเกณฑ์ ฿1,000 สูงเกิน เหลือแค่ทางเสนองบ
- ชื่อ node ทำให้เข้าใจผิด (ไม่ใช่ข้อมูลไม่พอ)

### 4.2 Google อาจไม่ให้ `validateOnly` กับสิทธิ์อ่านอย่างเดียว (ต้องลอง)
การ์ดทุกใบต้องผ่าน `Validate With Google` ก่อน ถ้า Google ตอบ permission error กับสิทธิ์ Read-only การ์ดจะไปจบที่ `Log Google Rejected` และ **จะไม่มีการ์ดออกเลย** · ต้องลองยิงจริง 1 ครั้งดูก่อน ถ้าไม่ได้ ต้องมีโหมดเทสที่ข้ามขั้นนี้ (การ์ดติดป้าย "ยังไม่ผ่าน Google ตรวจ")

### 4.3 ซ้ำกัน
| ซ้ำ | รายละเอียด |
|---|---|
| ดึง Google | `Fetch Campaign Metrics`, `Fetch Keywords 7 Days`, `Fetch Search Terms 7 Days`, `Fetch Month Spend` ซ้ำกับแถว 0️⃣ เกือบหมด ที่แถว 0️⃣ ไม่มีคือ **ค่าปัจจุบัน** (resource name ของงบ, bid, สถานะ, คำค้นเป็นคำเชิงลบแล้วหรือยัง) และ **ประวัติการแก้** |
| AI | Analysis Agent ≈ AI Recommend |
| กฎ | แถว 0️⃣ มีกฎ `ad-performance-analyze` (รองรับ CPA) · แถว 7 วันมีกฎของ v6 (ROAS) แยกกันคนละชุด |

---

## 5. ระบบอื่นใน v7

| ระบบ | ทำอะไร | สถานะ |
|---|---|---|
| Heartbeat | ทุก 5 นาที `POST /heartbeat` | ใช้ได้ |
| ปฏิเสธการ์ด | webhook `proposal.rejected` → Data Table `ads_agent_audit_log` (Manager อ่านเหตุผลทีหลังผ่าน `get_past_proposals`) | ใช้ได้ |
| Budget Guard | ทุกชั่วโมง ดูยอดเดือนเทียบ `monthly_budget` **ลดงบได้อย่างเดียว** → การ์ดลดงบ หรือข้อความเตือน · `monthly_budget = 0` = ปิด · `guard_auto_apply = false` = ไม่ลดเอง | ปิดอยู่ ยังไม่ได้เทส |
| ทาง `auto` ใน `Route Outcome` (Post Auto…, Offer Undo, Ask Human With New Value) | ใช้เฉพาะ Budget Guard ตอนเปิด `guard_auto_apply` | ไม่ถูกใช้ |
| Kill switch | `kill_switch = true` → claim แล้วรายงาน blocked ไม่แตะ Google | ใช้ได้ |
| Audit log | ทุกผลจาก Google เขียนลง Data Table | ใช้ได้ |
| GA4 / Search Console / GTM (ตรวจข้ามแหล่ง) | `enable_* = false` ยังไม่มี property | ปิด |

### ยังไม่มีใน v7 (Main มี หรือเอกสาร Smartboss กำหนด)
- **แชทสั่งบอท** (`bot.message`) พิมพ์ในกลุ่มแล้วไม่มีใครตอบ
- **Backlog** `GET /proposals?status=approved` ทุก 5 นาที: Smartboss ส่ง webhook ครั้งเดียว ถ้า n8n ปิดตอนกดอนุมัติ การ์ดจะค้าง
- **Measure** วัดผลหลังปรับ (`/measurement`) ทำให้ `get_past_proposals` ไม่มีผลหลังปรับให้ Manager ดู
- **Error workflow** (D - Error Notifier) ยังไม่ได้ผูกใน settings ของ v7

---

## 6. แผน: ใช้แถว Sync เป็น Analysis แล้วต่อ Optimization + Manager

แนวคิด: ตรงกับสเปค (loop 3 ตัว) และใช้ส่วนที่ละเอียดกว่า

```mermaid
flowchart LR
  S[Sync 4 ระดับ → Smartboss] --> R[/report + กฎ ad-performance-analyze/]
  R --> A[AI Recommend<br/>= Analysis ของสเปค]
  A --> SAVE[/POST /analyses/]
  A --> CUR[อ่านค่าปัจจุบันจาก Google<br/>งบ, bid, สถานะ, ประวัติการแก้]
  CUR --> O[Optimization Agent]
  O --> M[Manager Agent]
  M --> RULE[กฎ + validateOnly] --> CARD[/การ์ด/]
```

| ขั้น | งาน | ผลที่ได้ |
|---|---|---|
| 1 | แก้ช่วงพัก: นับเฉพาะการแก้ในช่วงวิเคราะห์ เฉพาะชนิดที่กระทบผล (งบ, bidding, สถานะ) · เพิ่มสวิตช์ `enable_cooldown` · เปลี่ยนชื่อ node เป็น `Post Skip Reason To Dashboard` | รอบ 7 วันวิ่งถึง AI ได้ ใช้เทส loop เดิมได้ทันที |
| 2 | ลองยิง `validateOnly` ด้วยสิทธิ์อ่าน · ถ้าไม่ผ่าน เพิ่มโหมด `validate_mode = skip` สำหรับเทส (การ์ดติดป้าย) | รู้ว่าการ์ดออกได้ไหมกับสิทธิ์ปัจจุบัน |
| 3 | ให้ Optimization Agent อ่านผล AI Recommend + `rule_findings` จาก `/report` แทน Analysis Agent แล้วตัด Analysis Agent | AI เหลือ loop 3 ตัวตามสเปค (Recommend → Optimization → Manager) ลด LLM 1 ครั้งต่อแคมเปญ |
| 4 | ตัดการดึงตัวเลขซ้ำของรอบ 7 วัน เหลือแค่อ่านค่าปัจจุบัน + ประวัติการแก้จาก Google · คัดคีย์เวิร์ด/คำค้นจากข้อมูลใน Smartboss ด้วยเกณฑ์ CPA | อ่าน Google น้อยลง กฎชุดเดียว |
| 5 | เพิ่ม Backlog (approved ค้าง) และผูก Error workflow | ไม่มีการ์ดค้างเงียบ |
| 6 | (ทีหลัง) แชทสั่งบอท, Measure | ครบตาม Definition of Done ข้อ 5 |

### ต้องตัดสินใจ
1. **รอบเสนอปรับ** ทุกวันต่อจาก Sync เลย หรือคงทุก 7 วัน (ทุกวันได้การ์ดถี่ แต่ข้อมูล 1 วันไม่พอตัดสินงบ · ข้อเสนอ: วิเคราะห์ทุกวัน เสนอปรับทุก 7 วัน)
2. **ขั้น 3–4 ต้องรู้ว่า `/report` ส่ง field อะไรบ้าง** ถ้าไม่มี bid / สถานะคำค้น ต้องอ่านจาก Google เอง (ขั้น 4 เผื่อไว้แล้ว)
3. Smartboss จริงต้องรับ `/analyses` ด้วย (ตอนนี้มีแค่ใน mock ไม่อยู่ในเอกสาร Smartboss)

ทุกขั้นแก้ที่ `scripts/build_v7.js` แล้ว build ใหม่ + `node tests/check_v7.js`
