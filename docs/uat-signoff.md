# UAT Sign-off

โครงการ: AI Agent Google Ads Automation (n8n × SmartBoss)
ระยะเวลา: 18 พ.ย. – 17 ธ.ค. 2569
บัญชีที่ใช้ทดสอบ: ____________________ (ต้องเป็น test account)
วันที่ทดสอบ: ____________________

ให้ติ๊กเมื่อตรวจจริงแล้ว และแนบเลข execution หรือภาพหน้าจอในช่อง "หลักฐาน" รายละเอียดวิธีทดสอบดู [test-report.md](test-report.md) หัวข้อ 3

## เกณฑ์ตรวจรับ (TOR ข้อ 8)

| # | เกณฑ์ | ผ่าน | หลักฐาน |
|---|---|---|---|
| 1 | Data Sync และ Dashboard ตรงกับ Google Ads ตาม Metrics และช่วงวันที่ที่ตรวจรับ | ☐ | |
| 2 | ผล Analysis มี KPI อ้างอิง และข้อมูลไม่พอแสดงสถานะ `insufficient_data` | ☐ | |
| 3 | Optimization แสดง Old/New Value พร้อมเหตุผลและ JSON ตาม Schema | ☐ | |
| 4 | Pending, Rejected, Expired ไม่สามารถ Execute ได้ | ☐ | |
| 5 | ตรวจสิทธิ์ผู้อนุมัติ ตรวจ Payload ครบ และตรวจสถานะค่าโฆษณาก่อน Mutate | ☐ | |
| 6 | ถ้าค่าใน Google เปลี่ยนก่อนยิง ไม่ยิง และส่งขออนุมัติใหม่ | ☐ | |
| 7 | ป้องกัน Execute ซ้ำ (สองคนกด หรือกดซ้ำ) | ☐ | |
| 8 | อ่านค่าหลังยิงเพื่อยืนยัน และส่งผลกลับ Dashboard และ Chat | ☐ | |
| 9 | มี Audit Log และ payload hash ของทุกการยิง | ☐ | |
| 10 | เก็บ API Keys ใน Secret Storage แยก Test และ Production | ☐ | |
| 11 | Kill Switch หยุด Execution ได้จริง | ☐ | |
| 12 | ทดสอบ End-to-End, Failure Cases และ Rollback แล้วก่อนปิด Cron เดิม | ☐ | |
| 13 | บันทึก Token และค่าใช้จ่ายรายครั้งสำเร็จ | ☐ | |

## สิ่งส่งมอบ

| ส่งมอบ | ส่งแล้ว |
|---|---|
| Workflow Export (ไม่รวม Credentials) | ☐ |
| API Specification (`smartboss-ads.openapi.yaml`, `google-ads-used.openapi.yaml`, Swagger) | ☐ |
| Test Report | ☐ |
| คู่มือใช้งาน | ☐ |
| Rollback Runbook | ☐ |
| UAT Sign-off (ไฟล์นี้) | ☐ |

## ข้อติดค้างที่ยอมรับ (ถ้ามี)

1. ____________________________________________
2. ____________________________________________

## ลงนาม

| บทบาท | ชื่อ | ลายเซ็น | วันที่ |
|---|---|---|---|
| ผู้พัฒนา workflow n8n (นักศึกษาฝึกงาน) | | | |
| SmartBoss Developer | | | |
| Project Head (กาย) อนุมัติขึ้น Production | | | |
