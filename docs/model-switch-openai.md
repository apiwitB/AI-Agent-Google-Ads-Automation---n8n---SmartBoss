# เปลี่ยนโมเดลเป็น OpenAI ตาม TOR

สถานะ: แก้ workflow แล้ว (A และ C) ยังไม่ได้ผูก OpenAI credential ยังไม่ได้ทดสอบ
- A: node โมเดล 4 ตัวเป็น `OpenAI Model (Analyze/Optimize/Chat/Summary)` แล้ว และกลุ่มงานถูกเพิ่มกลับ
- C: `price_table` ใช้ชื่อ node ใหม่และราคา OpenAI แล้ว
- ยังค้าง: ไม่มี OpenAI credential บน instance (`list_credentials` ได้ 0) ต้องสร้างและผูก 4 node ใน A
- ยังค้าง: ตรวจโครงสร้าง `tokenUsage` ของ OpenAI ใน node `Compute Usage Rows` ของ C

## โมเดลตาม TOR
| บทบาท | ตอนนี้ (Claude) | ตาม TOR (OpenAI) |
|---|---|---|
| วิเคราะห์และเสนอปรับ | `claude-sonnet-5-5` | `gpt-6.1-sol` |
| สรุปแชท | `claude-haiku-5-5` | `gpt-6-luna` |

ต้องยืนยันชื่อโมเดลที่เปิดใช้ได้จริงใน OpenAI API ก่อน เพราะ TOR ระบุว่าต้องตรวจก่อนอนุมัติ

## จุดที่ต้องแก้ใน workflow A
1. node โมเดล 4 ตัว เปลี่ยนจาก Anthropic Chat Model เป็น OpenAI Chat Model
   - `Claude Model (Analyze)` → Sol
   - `Claude Model (Optimize)` → Sol
   - `Claude Model (Chat)` → Sol (แชทบอท ตามที่ใช้ตอนนี้)
   - `Claude Model (Summary)` → Luna
2. ชื่อ node ควรเปลี่ยนเป็น `OpenAI Model (...)` ให้ตรงกับของจริง
3. credential: สร้าง OpenAI API ใหม่ ห้ามใช้ key ที่ hard-code
4. ตรวจ node ที่ผูกกับ output ของ agent (Analysis Output Parser) ว่ายังใช้ได้กับโมเดลใหม่

## จุดที่ต้องแก้ใน workflow C
1. `price_table` ใช้ชื่อ node ตามที่ตั้งใหม่ และใส่ราคา OpenAI
   - Sol: input $2, output $10 (ต่อ 1M token)
   - Luna: input $0.10, output $0.50 (ต่อ 1M token)
2. ไฟล์ C อ่าน `tokenUsage` ตามรูปแบบของ Anthropic ต้องตรวจรูปแบบของ OpenAI จาก execution จริงก่อน แล้วปรับ node `Compute Usage Rows` (promptTokens/completionTokens อาจต่างจาก inputTokens/outputTokens)

## จุดที่ต้องแก้ในเอกสาร
- `CLAUDE.md` ส่วนที่บอกโมเดล
- `production-setup-checklist.md` หัวข้อ 3 (credential)
- `user-manual.md` หากระบุโมเดล

## ลำดับทำ
1. ได้ OpenAI key และยืนยันชื่อโมเดล
2. แก้ C ก่อน (ราคาและการอ่าน token) ทดสอบด้วย pin data
3. แก้ A (สลับ node โมเดล) ทดสอบด้วย pin data
4. รัน end-to-end กับ test account ตาม checklist หัวข้อ 7
5. อัปเดตเอกสารและ `CLAUDE.md`

## ความเสี่ยง
- คุณภาพของ Sol กับ Claude ยังไม่ได้เทียบกันจริง ควรทดสอบกับข้อมูล test account ก่อน
- ต้องตรวจว่า Structured JSON output ของ Analysis ทำงานกับ OpenAI เหมือนเดิม
