# Test Report (ร่าง)

สถานะ ณ 18 พ.ย. 2569 ทดสอบด้วย `test_workflow` แบบ pin data (จำลองผลของ Google Ads และ Smartboss) บน n8n เครื่องเดโม ยังไม่ได้ทดสอบกับ credential จริง

หมายเหตุ: pin data ทดสอบเฉพาะตรรกะของ Code node และการเดินเส้นทาง ไม่ได้ทดสอบการเชื่อมต่อจริง การตรวจรับตาม TOR ข้อ 8 ต้องทำซ้ำกับ test account ตาม `production-setup-checklist.md` หัวข้อ 7

## 1. ผลที่ทดสอบแล้ว (pin data)

เลข execution คือเลขบนเครื่องเดโม ใช้ย้อนดูได้ในหน้า Executions

| # | ไฟล์ | กรณี | ผลที่คาด | ผล | exec |
|---|---|---|---|---|---|
| 1 | B | Kill Switch เปิด | ไม่ claim ไม่แตะ Google หยุดที่ `Stop: Kill Switch On` | ผ่าน | 126 |
| 2 | B | Target CPA ค่าตรง | operations ถูกต้อง (`targetCpa.targetCpaMicros`) ยิงได้ | ผ่าน | 125 |
| 3 | B | Target ROAS ค่าใน Google ไม่ตรง before | status stale พร้อมข้อความไทย | ผ่าน | 127 |
| 4 | B | แคมเปญใช้กลยุทธ์ MANUAL_CPC | status failed ไม่ยิง | ผ่าน | 132 |
| 5 | B | บัญชีไม่อยู่ใน `allowed_customer_ids` | failed ไม่เรียก Google | ผ่าน | 139 |
| 6 | B | อ่านค่ากลับตรง (งบ) | applied | ผ่าน | 136 |
| 7 | B | อ่านค่ากลับไม่ตรง (งบ) | failed พร้อมค่าจริง | ผ่าน | 137 |
| 8 | B | pause keyword อ่านสถานะกลับ | applied | ผ่าน | 138 |
| 9 | B | งบเปลี่ยนก่อนยิง (stale) | สร้างคำขอใหม่จากค่าปัจจุบัน | ผ่าน | 140 |
| 10 | B | demo mode | จำลองผล ไม่สร้างคำขอใหม่ ไม่ error | ผ่าน | 141 |
| 11 | A | Analysis ok มีข้อพบ | ผ่าน Validate ตัดข้อพบที่ไม่มี KPI → Optimization → สรุป | ผ่าน | 129, 146 |
| 12 | A | Analysis insufficient_data | ข้าม Optimization ไปสรุปเลย | ผ่าน | 130, 147 |
| 13 | A | Normalize หน้าเดียว | รวมแถวถูก dataset | ผ่าน | 143 |
| 14 | A | หน้าสุดท้ายยังมี nextPageToken | error ดังๆ ไม่ปล่อยข้อมูลหาย | ผ่าน | 144 |
| 15 | C | คำนวณ token/ค่าใช้จ่ายจาก execution จำลอง | ฿1.47 ต่อรอบ (Sol: ฿0.84 + ฿0.63) ตรงสูตร TOR | ผ่าน | 131 |
| 16 | D | error ใน Fetch Google Ads Data | แจ้งกลุ่มและตั้ง sync failed | ผ่าน | 145 |
| 17 | B | ตรวจ validateOnly ใบที่ถูกต้อง (เปิด Kill Switch ไว้) | สร้างการ์ดใน Smartboss (Kill Switch ไม่กันการเสนอ) | ผ่าน | 148 |
| 18 | B | ตรวจ validateOnly แต่ค่า before ไม่ตรง Google | ไม่สร้างการ์ด ตอบ ok false พร้อมเหตุผล | ผ่าน | 149 |
| 19 | B | ตรวจ validateOnly บัญชีที่ไม่อยู่ใน allowed_customer_ids | ไม่สร้างการ์ด | ผ่าน | 150 |
| 20 | B | เส้นทางยิงจริงหลังเพิ่มทาง validate | ยังรายงานผลที่ `/result` ตามเดิม ไม่หลุดเข้าทาง validate | ผ่าน | 151 |
| 21 | Main | รวม A+B: ทุก trigger เข้าแถวงานของตัวเอง, kill switch, `enable_*` = false, Backlog เรียกตัวเองเข้าสาย execute | แต่ละงานออก output เดียวถูกแถว | ผ่าน | 155–166 |
| 22 | Main | Sync สำเร็จ → เรียก Analyze ต่อ (`job.analyze`) | `Make Analyze Event` → `Start Analyze (after Sync)` ทำงาน | ผ่าน | 183 |
| 23 | Main | `Called By Self` event `job.analyze` | เข้า `Route AI flow` output Analyze ถึง `Post AI Summary` | ผ่าน | 184 |
| 24 | Main | trigger `n8n Started Or Published` | เข้างาน Backlog ถึง `Run Execute Workflow` | ผ่าน | 185 |

## 2. ยังไม่ได้ทดสอบ (ต้องมี credential หรือระบบจริง)

| กรณี | ต้องมีอะไร |
|---|---|
| ตรวจลายเซ็น webhook จริง (4 กรณี error) | `SMARTBOSS_WEBHOOK_SECRET` และ webhook จริงจาก Smartboss |
| `payload_hash` เป็นค่าจริง (ไม่ใช่ `unavailable`) | ตั้ง `NODE_FUNCTION_ALLOW_BUILTIN=crypto` (ตั้งแล้วบนเครื่องเดโม ต้องตั้งบนเครื่องจริงด้วย) |
| Google Ads: อ่าน GAQL, mutate, validateOnly, pagination หลายหน้าจริง | OAuth credential และ test account |
| บอทตอบแชท, การ์ด, ปุ่มอนุมัติ/ปฏิเสธ, หมดอายุ, กดซ้ำสองคน | Smartboss token และกลุ่ม Ads Agent |
| AI วิเคราะห์/เสนอปรับ/สรุป ด้วยโมเดลจริง | API key ของ AI |
| ไฟล์ C กับ execution จริง (รูปแบบ `tokenUsage` ของ Anthropic) | n8n API key และมีรอบรันของ A |
| `/result` รับฟิลด์ `payload_hash` ใน `result` | ยืนยันกับ SmartBoss Developer |
| `validateOnly` จริง: ต้องยืนยันว่า `Mutate Google Ads` ส่ง `validateOnly: true` ในรอบ validate และ Google ไม่เปลี่ยนค่า (pin data ข้ามการเรียกจริง) | OAuth credential และ test account |
| Agent เรียก `propose_change` ผ่านไฟล์ B ได้จริง (Call n8n Workflow Tool ส่ง `body` ถูกรูปแบบและได้ผลกลับ) | API key ของ AI และ credential ของ Smartboss |
| Pagination หลายหน้าของ node HTTP ที่ตั้งค่าไว้ | Google Ads จริง (pin data ไม่มี pairedItem จึงทดสอบรวมหลายหน้าไม่ได้) |

## 3. บันทึกการทดสอบ End-to-End (กรอกตอนทดสอบกับ test account)

| # | กรณี | วันที่ | ผู้ทดสอบ | ผล | หมายเหตุ / execution |
|---|---|---|---|---|---|
| E1 | Analyze ได้ proposal อย่างน้อย 1 ใบ การ์ดเด้งในกลุ่ม | | | | |
| E2 | กดอนุมัติ ค่าใน Google เปลี่ยนจริง บอทตอบผล | | | | |
| E3 | กดปฏิเสธ ไม่มีอะไรเปลี่ยน | | | | |
| E4 | การ์ดหมดอายุแล้วกด ไม่มีอะไรเปลี่ยน | | | | |
| E5 | สองคนกดพร้อมกัน คนแรกชนะ ไม่ยิงซ้ำ | | | | |
| E6 | แก้ค่าใน Google ก่อนกดอนุมัติ ได้ stale และคำขอใหม่ | | | | |
| E7 | Kill Switch เปิด กดอนุมัติ ไม่มีอะไรเปลี่ยน | | | | |
| E8 | พิมพ์ "สรุปยอดเมื่อวาน" ได้ตัวเลขจริง | | | | |
| E9 | Sync ล้มเหลว (ปิด credential) แจ้งกลุ่มและแดชบอร์ดขึ้น failed | | | | |
| E10 | ตัวเลขใน Dashboard ตรงกับ Google Ads ตามช่วงวันที่ตรวจรับ | | | | |
