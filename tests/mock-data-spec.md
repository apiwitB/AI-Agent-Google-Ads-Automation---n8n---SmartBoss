# Mock data v2 — ข้อมูลจำลองที่หลากหลาย

เป้าหมาย: ข้อมูลจำลองต้องดูเหมือนบัญชีจริง (หลายแคมเปญ ตัวเลขรายวันไม่เท่ากัน มีวันพีค วันตก) แต่ **ผลรวมของแคมเปญหลักยังตรงกับ HTML** เพื่อให้ผลทดสอบเดิมยังเทียบได้

## หลักการ

- ตัวเลขรายวันสุ่มแบบกำหนดผลได้ (seeded PRNG เช่น mulberry32) โดยใช้ seed จาก `campaign_id + วันที่ของวันนั้น` วันเดียวกันได้ค่าเดิมเสมอ คนละวันได้ค่าต่าง
- น้ำหนักรายวัน = รูปแบบวันในสัปดาห์ของแคมเปญ × สัญญาณรบกวน ±15% และมีวันตก 1 วันต่อแคมเปญ (น้ำหนัก ×0.55)
- แจกผลรวมตามน้ำหนักด้วยวิธี largest remainder ให้ผลรวมของทุก field ตรงเป๊ะ (impressions, clicks, cost_micros, conversions, conversions_value)
- `searchBudgetLostImpressionShare` รายวันแกว่ง ±0.08 รอบค่าเฉลี่ย ปรับวันสุดท้ายให้ค่าเฉลี่ยตรงเป๊ะ จำกัดอยู่ในช่วง 0–1 (แคมเปญที่ค่าเฉลี่ยเป็น 0 ให้เป็น 0 ทุกวัน)
- ทุกชื่อแคมเปญขึ้นต้นด้วย `[MOCK]` ทุกคำตอบมี `_mock: true`

## แคมเปญ (ทุกสถานการณ์ ยกเว้น `nodata`)

ลำดับใน results ต้องเป็นตามตารางนี้ (แบรนด์มาก่อน เพื่อให้ item แรกของ Compute KPI เป็นแคมเปญหลัก)

| id | ชื่อ | ประเภท | งบ/วัน | วัน | impressions | clicks | cost (฿) | conv | conv value (฿) | ROAS | lost IS เฉลี่ย | IS | รูปแบบวัน | AI ทำอะไร |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 900001 | [MOCK] ค้นหา — แบรนด์ | SEARCH | 1,500 | 30 | 120,000 | 4,820 | 44,900 | 144 | 278,400 | 6.2 | 0.38 | 0.60 | จ–ศ สูงกว่า ส–อา (×1.15 / ×0.8) | เสนอปรับตามสถานการณ์ (เหมือนเดิม) |
| 900003 | [MOCK] ค้นหา — พูลวิลล่า พัทยา | SEARCH | 2,000 | 30 | 210,000 | 6,300 | 58,000 | 96 | 179,800 | 3.1 | 0.04 | 0.72 | ศ–อา พีค (×1.4) | ไม่ปรับ: คุ้มแต่งบยังไม่ตัน |
| 900004 | [MOCK] Performance Max — ทั้งเว็บ | PERFORMANCE_MAX | 3,000 | 30 | 540,000 | 9,800 | 88,500 | 61 | 123,900 | 1.4 | 0 | 0 | เรียบ | ไม่ปรับ: ผลตอบแทนต่ำ แจ้งเป็นปัญหา |
| 900005 | [MOCK] Display — รีมาร์เก็ตติ้ง | DISPLAY | 800 | 30 | 380,000 | 2,100 | 23,400 | 18 | 21,060 | 0.9 | 0 | 0 | เรียบ | ไม่ปรับ: ใช้เงินมากกว่ายอดขาย แจ้งเป็นปัญหา |
| 900002 | [MOCK] โปรโมชันปลายปี | SEARCH | 1,000 | 6 | 9,000 | 300 | 6,000 | 4 | 8,000 | 1.33 | 0.05 | 0.70 | เรียบ | ข้อมูลไม่พอ: ไม่ถึง AI |

สถานการณ์ `nodata`: ส่งเฉพาะ 900002 (เหมือนเดิม)

## ผลที่ workflow ควรได้ (ยกเว้น nodata)

- `Split Daily Rows` 126 แถว · `Total Per Campaign` 5 item · `Enough Data?` True 4 / False 1
- `Show Not Enough Data On Dashboard` ทำงานทุกรอบ (โปรโมชัน)
- `Analysis Agent` และ `Optimization Agent` 4 item ต่อรอบ · `Has Proposal?` เหลือ 1 (แบรนด์)
- ทุกอย่างหลัง `Has Proposal?` เหมือนเดิม (มีข้อเสนอเดียวของแบรนด์)

## AI จำลอง (OpenAI mock)

- **Analysis:** อ่าน KPI JSON จากข้อความ แล้วสร้าง summary และ findings จากตัวเลขจริงของแคมเปญนั้น เช่น ROAS ≥ 3 และ lost IS ≥ 10% → โอกาส · ROAS < 1 → ปัญหา "ใช้เงินมากกว่ายอดขาย" · 1 ≤ ROAS < 2 → ปัญหา "ผลตอบแทนต่ำ" · `budget_limited` = lost IS ≥ 10
- **Optimization:** แคมเปญ 900001 → ข้อเสนอตามสถานการณ์ (เหมือนเดิม) · แคมเปญอื่น → `action: none` เหตุผลอ้างตัวเลขของแคมเปญนั้น
- **Manager / Chat Summary:** เหมือนเดิม แต่ข้อความอ้างตัวเลขจากข้อเสนอ

## Google Ads mock อื่นๆ

- อ่านค่าปัจจุบันและอ่านยืนยันตาม `campaign.id` ในคำสั่ง (ไม่ใช่แบรนด์อย่างเดียว) · stale ยังเป็น ฿1,650 เฉพาะ 900001
- ค่าที่ mutate จำแยกตาม budget resource

## SmartBoss mock

- `GET /proposals` (ประวัติให้ Manager) มี 5 รายการหลากหลาย: applied 2 (ผลดี 1 ผลกลางๆ 1), rejected 2 (เหตุผลต่างกัน), failed 1


## v3 — ad group / keyword / search term (เพิ่มเมื่อ 2026-11-25)

สัญญาอยู่ที่ `docs/ads-agent-v3-keyword-spec.md` ข้อ 5 · พฤติกรรม v2 ทุกอย่างไม่เปลี่ยน (ทดสอบ golden เทียบ backup: gads / smartboss / openai ทุก scenario ทุกรูปแบบ request ต้องเหมือนเดิมทุกตัวอักษร)

### สถานการณ์ใหม่
`kw_auto` (Manager 92) · `kw_human` (Manager 67 → การ์ดให้คนอนุมัติ) · `kw_stale` (92, คีย์เวิร์ด 80022 ถูกหยุดไปแล้ว + คำเชิงลบ 2 คำมีอยู่แล้ว) · `kw_undo` (คีย์เวิร์ด 80022 PAUSED พร้อมให้ undo) · ทุก `kw_*` งบ (Optimization) ตอบ `none` ทุกแคมเปญ ส่วน 6 สถานการณ์เดิม `keyword_view` / `search_term_view` ตอบ `{results: []}`

### คีย์เวิร์ด (รวม 30 วัน, impressions ≈ 25 × clicks)
| แคมเปญ | กลุ่ม | criterion | คำ | match | สถานะ | คลิก | ค่าใช้จ่าย ฿ | conv | ผล |
|---|---|---|---|---|---|---|---|---|---|
| 900001 | 7001 | 80011 | ซีบรีซ พัทยา | EXACT | ENABLED | 2600 | 18,000 | 110 | คงไว้ |
| 900001 | 7001 | 80012 | seabreeze pattaya | PHRASE | ENABLED | 1400 | 12,500 | 30 | คงไว้ |
| 900001 | 7001 | 80013 | ซีบรีซ รีวิว | BROAD | ENABLED | 60 | 2,400 | 0 | แบรนด์ (ป้องกัน) |
| 900001 | 7002 | 80021 | โปรโมชั่น โรงแรม พัทยา | PHRASE | ENABLED | 420 | 6,800 | 4 | คงไว้ |
| 900001 | 7002 | 80022 | ห้องพัก ราคาถูก ที่สุด | BROAD | ENABLED | 340 | 5,200 | 0 | **หยุด** |
| 900003 | 7031 | 80311 | พูลวิลล่า พัทยา | PHRASE | ENABLED | 3900 | 33,000 | 80 | คงไว้ |
| 900003 | 7031 | 80312 | พูลวิลล่า พัทยา ราคาถูก | BROAD | ENABLED | 1500 | 14,000 | 16 | คงไว้ |
| 900003 | 7032 | 80321 | วิลล่า จัดปาร์ตี้ พัทยา | PHRASE | ENABLED | 900 | 11,000 | 0 | ห้ามหยุด (เหลือคำเดียว) |
| 900003 | 7032 | 80322 | บ้านพัก ปาร์ตี้ | PHRASE | PAUSED | 0 | 0 | 0 | — |
| 900002 | 7021 | 80201 | โปรปลายปี โรงแรม พัทยา | PHRASE | ENABLED | 300 | 6,000 | 4 | คงไว้ |

ผลรวมต่อแคมเปญตรงกับยอดแคมเปญ: 900001 = 4,820 คลิก / ฿44,900 / 144 conv · 900003 = 6,300 / ฿58,000 / 96 · 900002 = 300 / ฿6,000 / 4 · PMax / Display ไม่มีแถว

### คำค้นหา (status NONE, เรียงตามค่าใช้จ่ายมาก→น้อย)
- 900003: พูลวิลล่า พัทยา 2100/17500/52 · พูลวิลล่า พัทยา ราคาถูก 600/5200/9 · **พูลวิลล่า พัทยา ฟรี 85/760/0 (ควรกัน)** · **งานพาร์ทไทม์ พูลวิลล่า 40/420/0 (ควรกัน)** · พูลวิลล่า พัทยา รีวิว pantip 25/310/1 (มี conv) · ซีบรีซ พูลวิลล่า 30/350/0 (แบรนด์) · วิลล่า เชียงใหม่ 12/140/0 (ต่ำกว่าเกณฑ์)
- 900001: ซีบรีซ พัทยา 2300/15800/98 · ซีบรีซ สมัครงาน 22/330/0 (แบรนด์)
- คำเชิงลบที่มีอยู่แล้ว: 900003 `สมัครงาน` EXACT (criterion 990001) · ใน `kw_stale` มีคำที่ควรกันทั้ง 2 คำอยู่แล้ว (EXACT)
- ผลที่คาดจาก `Build Keyword Candidates`: 900001 หยุด [80022] ไม่มีคำเชิงลบ · 900003 ไม่มีหยุด, blocked ['80321'], คำเชิงลบ [ฟรี, พาร์ทไทม์] → Keyword Agent 2 item, 2 proposal

### Google Ads mock (เพิ่ม)
ตรวจก่อนกิ่งเดิมของ v2 ตามลำดับ: `FROM keyword_view` → `FROM search_term_view` → `FROM ad_group_criterion` → `FROM campaign_criterion` → (เดิม) `segments.date` / `campaign.campaign_budget` / อ่านยืนยัน
- `ad_group_criterion`: มี `criterion_id = N` = อ่านยืนยัน (ใช้ state `crit_status:<resourceName>` ถ้ามี ไม่งั้นใช้ค่าตั้งต้น) · ไม่มี = อ่านค่าปัจจุบัน (ทุกคีย์เวิร์ดในกลุ่ม ใช้ค่าตั้งต้นเท่านั้น ไม่อ่าน state เพื่อให้รันซ้ำได้ผลเดิม; `kw_stale` / `kw_undo` → 80022 เป็น PAUSED)
- `campaign_criterion`: มี `keyword.text IN (...)` = อ่านยืนยัน (ค่าตั้งต้น + state `neg:<campaign>:<text>`) · ไม่มี = ค่าตั้งต้นอย่างเดียว
- mutate พารามิเตอร์ `collection`: `adGroupCriteria` เก็บ `crit_status:<rn>` · `campaignCriteria` เก็บ `neg:<campaign>:<text>=<matchType>` และตอบ `customers/0000000000/campaignCriteria/<campaign>~99<n>` · ไม่ส่ง `collection` หรือ `campaignBudgets` → เส้นทางงบเดิม

### SmartBoss mock (เพิ่ม)
`POST /proposals/{id}/claim` ตรวจก่อน `EDIT`: id มี `KWUNDO` → enable_keyword 80022 (AG 7002, แคมเปญ 900001, before PAUSED) · `KW-` → pause_keyword 80022 (ชื่อ ห้องพัก ราคาถูก ที่สุด, before ENABLED) · `NEG-` → add_negative_keywords 900003 (proposed 2 คำ, approved เหลือ `พูลวิลล่า พัทยา ฟรี`) · evidence `ความมั่นใจ Manager` ตามสถานการณ์ · `GET /proposals` มีประวัติคีย์เวิร์ดเพิ่ม 2 รายการเฉพาะ `kw_*`

### AI จำลอง (เพิ่ม)
- system มี `AI Keyword Manager` → เรียก `get_past_proposals` ก่อน แล้วตอบ approve ด้วยคะแนนตามสถานการณ์ เหตุผลอ้างตัวเลขจากข้อเสนอ
- system มี `ผู้เชี่ยวชาญคีย์เวิร์ด` → อ่าน object ที่มี `pause_candidates` เสนอหยุดทุกคำ + 1 ข้อเสนอคำเชิงลบรวมทุกคำค้นหา
- งบ (Optimization) ใน `kw_*` → `action: none` ทุกแคมเปญ

## v3 merged lane (โหมดรวม)

mock OpenAI ตรวจ `(โหมดรวม)` ในข้อความ prompt ทั้งหมด ถ้าไม่มีจะตอบเหมือน v2 / keyword เดิมทุกไบต์ (golden diff 1,023 เคส)
- Analysis: payload v2 + `keyword_findings` (หนึ่งรายการต่อ pause candidate `metric: pause_candidate` และต่อ negative candidate `metric: negative_candidate`) อ่านจาก object ที่มี `pause_candidates`
- Optimization: ตอบ `{ proposals: [...] }` · 900001 ที่ไม่ใช่ `kw_*` → 1 ข้อเสนองบ (1800 หรือ 2400 ตามซีนาริโอ) · ถ้าไม่ใช่รอบแก้ (ท้าย prompt ไม่ใช่ `ไม่มี (รอบแรก)`) เสนอ pause ต่อ candidate และ negatives 1 ข้อเสนอรวมทุกคำ (`proposed_amount: 0`) · รอบแก้เสนอเฉพาะงบพร้อม `แก้ตาม Manager แล้ว` · แคมเปญอื่นใน v2 → `[]`
- Manager: input เป็นแถวจาก Split (`change_type` ระดับบนสุด) · งบใช้ logic v2 (revise ได้เฉพาะงบ) · pause / negatives เรียก `get_past_proposals` ก่อน แล้ว 92 (auto, kw_auto, kw_stale) หรือ 67 (human, kw_human) ไม่ revise
- Chat Summary: งบหรืออ่านไม่เจอ → ข้อความ v2 · คีย์เวิร์ด → `target_label` คลิก/ใช้ไป/conversion, `before_value → after_value`, `Manager มั่นใจ n%`
