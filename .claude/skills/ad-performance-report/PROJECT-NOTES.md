# skill นี้ในโปรเจค Smartboss Ads Agent

ติดตั้งจาก `GOOGLE-ADS_REPORTSKILL.md` (2026-12-12) · ตัวอย่างรายงานที่ต้องการ: `example-report-may2026.xlsx`

## ใช้อยู่ที่ไหน

| ส่วนของ skill | ทำที่ไหน | สถานะ |
| --- | --- | --- |
| Phase 1 Report Setup + GATE (ต้องมี spend และ conversion/revenue) | `workflows/code/ad-performance-analyze.js` (`gate`, `primary_kpi`) | ทำแล้ว ไม่ใช้ AI |
| Phase 2 Core Metrics, Platform Breakdown, Benchmarks | ไฟล์เดียวกัน (`core_metrics`, `platform_breakdown`, `benchmarks`) | ทำแล้ว ไม่ใช้ AI |
| Phase 3 Creative Performance | แทนด้วยระดับแคมเปญ/คีย์เวิร์ด/คำค้น (`campaigns`, `performers`, `keywords`, `search_terms`) เพราะยังไม่ได้ดึงข้อมูลระดับโฆษณา | ทำแล้วบางส่วน |
| Phase 3 Recommendations, Phase 4 Executive Summary | ขั้น AI Recommend: `workflows/code/ad-recommend.js` + `prompts/ad-recommend.md` (AI เขียน, โค้ดตรวจตัวเลข/ id ทิ้งข้อที่ไม่ผ่าน) ดู `docs/step1-ai-recommend.md` | ทำแล้ว (ยังไม่ได้ลองกับ OpenAI จริง) |
| Recovery (ROAS < 1, ไม่มี conversion tracking, ไม่มีช่วงเทียบ, ข้อมูลไม่ครบ) | `flags` | ทำแล้ว |

## ต่างจาก skill ต้นฉบับ

- **ไม่มี benchmark อุตสาหกรรม**: เทียบกับเป้าใน Smartboss settings (`goal.target_cpa`, `goal.target_roas`, `kpi.ctr_min`) และช่วงก่อนหน้าของบัญชีแทน (กฎเหล็กข้อ 6 ห้ามแต่งตัวเลข)
- **KPI หลักเลือกเอง** (`primary_kpi: auto`): ถ้ามูลค่า conversion เป็น 0 หรือเฉลี่ยต่ำกว่า 1 หน่วยเงินต่อ conversion จะใช้ CPA และไม่เตือน ROAS < 1 (เหมือนในไฟล์ตัวอย่างที่ Conv. Value = 0)
- ผลเก็บเป็น JSON ที่ Smartboss (`POST /analyses`) ไม่ใช่ไฟล์ `report/ad-performance-YYYY-MM.md`

แก้ตรรกะที่ `workflows/code/ad-performance-analyze.js` แล้วรัน `node scripts/build-step1-workflow.js` และ `node tests/check_step1.js`
