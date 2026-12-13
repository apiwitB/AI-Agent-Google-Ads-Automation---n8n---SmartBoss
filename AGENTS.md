# AGENTS.md

กฎและบริบททั้งหมดของโปรเจค **Smartboss Ads Agent** อยู่ใน [CLAUDE.md](CLAUDE.md) ให้อ่านไฟล์นั้นก่อนเริ่มงาน

สรุปกฎที่สำคัญที่สุด:
- ห้ามแก้ Google Ads โดยไม่มี proposal ที่ได้รับการอนุมัติ (`status: approved`)
- การ `mutate` ทำได้ผ่าน sub-workflow `ads-execute` ทางเดียวเท่านั้น
- Secrets อยู่ใน n8n Credentials เท่านั้น
- ช่วงเดโมใช้ Google Ads test account
