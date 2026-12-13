const crypto = require('crypto');
const item = $input.first();
const h = item.json.headers || {};
const ts = String(h['x-smartboss-timestamp'] || '');
const sig = String(h['x-smartboss-signature'] || '');
const raw = item.binary && item.binary.data
? (await this.helpers.getBinaryDataBuffer(0, 'data')).toString('utf8')
  : JSON.stringify(item.json.body);
const secret = $env.SMARTBOSS_WEBHOOK_SECRET;
if (!secret) throw new Error('ยังไม่ได้ตั้ง SMARTBOSS_WEBHOOK_SECRET');
const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(ts + '.' + raw).digest('hex');
const fresh = Math.abs(Date.now() / 1000 - Number(ts)) <= 300;
const a = Buffer.from(sig);
const b = Buffer.from(expected);
if (!fresh || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
  throw new Error('ลายเซ็น webhook ไม่ถูกต้องหรือเก่าเกิน 5 นาที');
}
const body = JSON.parse(raw);
return [{ json: { event: body.event, org_id: body.org_id, data: body.data || {} } }];