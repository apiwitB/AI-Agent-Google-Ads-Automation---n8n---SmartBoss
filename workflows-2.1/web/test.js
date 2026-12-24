// ทดสอบเว็บ workflows 2.1 แบบไม่ต้องมี n8n: เปิดเว็บ + ตัวรับ webhook ปลอม (ตรวจ HMAC) แล้วไล่ flow ตามเอกสาร
// ต้องมี Postgres: ใช้ TEST_ADMIN_URL หรือ Postgres ของ compose (127.0.0.1:5433 รหัสจาก ../.env)
// สร้างฐานข้อมูลชั่วคราว sbtest_<เวลา> แล้วลบทิ้งตอนจบ ไม่แตะฐานข้อมูล smartboss จริง
'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const SECRET = 'test-secret-' + Date.now();
process.env.SMARTBOSS_WEBHOOK_SECRET = SECRET;
process.env.SMARTBOSS_API_TOKEN = 'sbads_test_token';
const envPw = (() => { try { return /^POSTGRES_PASSWORD=(.*)$/m.exec(fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8'))[1].trim(); } catch { return ''; } })();
const ADMIN_URL = process.env.TEST_ADMIN_URL || `postgres://smartboss:${envPw}@127.0.0.1:5433/smartboss`;
const TEST_DB = 'sbtest_' + Date.now();
process.env.DATABASE_URL = ADMIN_URL.replace(/\/[^/]*$/, '/' + TEST_DB);
const { Client } = require('pg');
const admin = async sql => { const c = new Client({ connectionString: ADMIN_URL }); await c.connect(); try { await c.query(sql); } finally { await c.end(); } };
const received = [];
const hook = http.createServer((req, res) => {
  let raw = ''; req.on('data', c => raw += c); req.on('end', () => {
    const ts = req.headers['x-smartboss-timestamp'];
    const expect = 'sha256=' + crypto.createHmac('sha256', SECRET).update(`${ts}.${raw}`).digest('hex');
    received.push({ event: req.headers['x-smartboss-event'], valid: expect === req.headers['x-smartboss-signature'], body: JSON.parse(raw) });
    res.end('{"ok":true}');
  });
});

let pass = 0;
const step = async (name, fn) => { await fn(); pass++; console.log('  ✓', name); };

(async () => {
  await new Promise(r => hook.listen(0, r));
  process.env.N8N_WEBHOOK_URL = `http://127.0.0.1:${hook.address().port}/webhook/smartboss-ads`;
  await admin('CREATE DATABASE ' + TEST_DB);
  const { server, init, pool } = require('./server.js');
  await init();
  await new Promise(r => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body, token = 'sbads_test_token') => {
    const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
  const A = '/api/agent/ads';
  const y = new Date(Date.now() + 7 * 3600e3 - 864e5).toISOString().slice(0, 10);

  await step('เริ่มต้นไม่มีข้อมูลหลอก', async () => { const s = (await call('GET', '/ui/state', null, null)).body; assert.equal(s.group.members.length, 0); assert.equal(s.counts.campaign_daily, 0); assert.equal(s.proposals.length, 0); });
  await step('ยังไม่มีสมาชิก → กดอนุมัติ/แชทไม่ได้', async () => assert.equal((await call('POST', '/ui/chat', { user_id: 'u-001', text: 'x' }, null)).status, 403));
  await step('เพิ่มสมาชิกกลุ่ม', async () => { await call('POST', '/ui/members', { members: [{ user_id: 'u-001', name: 'สมาชิก 1' }, { user_id: 'u-002', name: 'สมาชิก 2' }, { user_id: 'u-003', name: 'สมาชิก 3' }] }, null); assert.equal((await call('GET', '/ui/state', null, null)).body.group.members.length, 3); });
  await step('ไม่มี token → 401', async () => assert.equal((await call('POST', A + '/heartbeat', {}, null)).status, 401));
  await step('heartbeat', async () => assert.equal((await call('POST', A + '/heartbeat', { version: '1.0', workflow: 'test' })).body.ok, true));
  await step('accounts', async () => { await call('POST', A + '/accounts', { accounts: [{ customer_id: '123-456-7890', name: 'Test', currency_code: 'THB', time_zone: 'Asia/Bangkok' }] }); assert.equal((await call('GET', A + '/accounts')).body.accounts.length, 1); });
  await step('ingest campaigns (cost_micros → บาท)', async () => {
    const r = await call('POST', A + '/ingest/campaigns', { customer_id: '1234567890', rows: [
      { campaign_id: '2214', name: 'Pattaya', status: 'ENABLED', channel_type: 'SEARCH', daily_budget_micros: 1500000000, date: y, impressions: 4000, clicks: 300, cost_micros: 1455000000, conversions: 25, conversions_value: 0, search_budget_lost_is: 0.184 },
      { campaign_id: '2215', name: 'Bangsaen', status: 'ENABLED', date: y, impressions: 1000, clicks: 20, cost: 500, conversions: 0 }] });
    assert.equal(r.body.rows_upserted, 2);
  });
  await step('ingest แถวผิด → 400', async () => assert.equal((await call('POST', A + '/ingest/campaigns', { customer_id: '1', rows: [{ name: 'x' }] })).status, 400));
  await step('zod: ชนิดข้อมูลผิด → 400 บอก field · ตัวเลขเป็นข้อความ (แบบ Google) ยังผ่าน', async () => {
    const bad = async (path, body, field) => { const r = await call('POST', A + path, body); assert.equal(r.status, 400, path + ' ' + JSON.stringify(r.body)); assert.match(r.body.error, field); };
    await bad('/ingest/campaigns', { customer_id: '1', rows: [{ campaign_id: '1', date: y, clicks: 'สิบ' }] }, /rows\[0\]\.clicks/);
    await bad('/ingest/campaigns', { customer_id: '1', rows: [{ campaign_id: '1', date: '2026-02-31' }] }, /rows\[0\]\.date/);
    await bad('/ingest/campaigns', { customer_id: '1', rows: 'x' }, /rows/);
    await bad('/proposals', { customer_id: '1234567890', type: 'set_campaign_budget', campaign_id: '2214', before: { amount: 'abc' }, proposed: { amount: 1800 }, reason: 'x' }, /before\.amount/);
    await bad('/summaries', { title: 'x', highlights: 'ไม่ใช่ array' }, /highlights/);
    await bad('/messages', { text: 123 }, /text/);
    assert.equal(require('./schemas').check('ingest', { customer_id: '1', rows: [{ campaign_id: 77, date: y, clicks: '12', cost_micros: '5000000', status: null, extra_field: true }] }), null);
  });
  await step('ingest search-terms รวมแถวซ้ำ', async () => {
    const r = await call('POST', A + '/ingest/search-terms', { customer_id: '1234567890', rows: [{ search_term: 'ฟรี', ad_group_id: '1', date: y, clicks: 6, cost: 100, conversions: 0 }, { search_term: 'ฟรี', ad_group_id: '1', date: y, clicks: 6, cost: 100, conversions: 0 }] });
    assert.equal(r.body.rows_merged, 1);
  });
  await step('ingest meta', async () => assert.equal((await call('POST', A + '/ingest/meta/adsets', { platform: 'meta', account_id: '999', rows: [{ date: y, campaign_id: 'c1', adset_id: 'a1', spend: 980.5, results: 4 }] })).body.rows_upserted, 1));
  await step('ingest complete', async () => assert.equal((await call('POST', A + '/ingest/complete', { customer_id: '1234567890', from: y, to: y, status: 'success', rows_upserted: 2 })).body.ok, true));
  await step('report: totals + findings', async () => {
    const st = (await call('GET', '/ui/state', null, null)).body.settings; st.goal.target_cpa = 60;
    assert.equal((await call('POST', '/ui/settings', { settings: st }, null)).status, 200);
    const r = (await call('GET', A + '/report?customer_id=123-456-7890')).body;
    assert.equal(r.totals.cost, 1955); assert.equal(r.totals.conversions, 25);
    assert.equal(r.campaigns[0].daily_budget, 1500);
    assert.ok(r.rule_findings.some(f => f.rule === 'budget_lost'));
    assert.ok(r.rule_findings.some(f => f.rule === 'cpa_over_target' && f.campaign_id === '2215'));
    assert.ok(r.rule_findings.some(f => f.rule === 'wasted_search_terms'));
  });
  await step('ตัวกรองรายงาน: แคมเปญ / กลุ่ม / สถานะ / ค้นหา / conversion', async () => {
    await call('POST', A + '/ingest/ad-groups', { customer_id: '1234567890', rows: [
      { ad_group_id: '91', campaign_id: '2214', name: 'Pool Villa', status: 'ENABLED', date: y, impressions: 3000, clicks: 200, cost: 1000, conversions: 20 },
      { ad_group_id: '92', campaign_id: '2214', name: 'Beach House', status: 'PAUSED', date: y, impressions: 1000, clicks: 100, cost: 455, conversions: 5 },
      { ad_group_id: '93', campaign_id: '2215', name: 'Bangsaen Rooms', status: 'ENABLED', date: y, impressions: 1000, clicks: 20, cost: 500, conversions: 0 }] });
    await call('POST', A + '/ingest/keywords', { customer_id: '1234567890', rows: [
      { criterion_id: 'k1', ad_group_id: '91', campaign_id: '2214', text: 'pool villa pattaya', match_type: 'EXACT', status: 'ENABLED', date: y, clicks: 50, cost: 300, conversions: 4 },
      { criterion_id: 'k2', ad_group_id: '92', campaign_id: '2214', text: 'beach house', match_type: 'PHRASE', status: 'ENABLED', date: y, clicks: 30, cost: 200, conversions: 0 },
      { criterion_id: 'k3', ad_group_id: '93', campaign_id: '2215', text: 'bangsaen hotel', match_type: 'BROAD', status: 'ENABLED', date: y, clicks: 10, cost: 100, conversions: 0 }] });
    const get = qs => call('GET', `/ui/report?from=${y}&to=${y}&customer_id=1234567890${qs}`, null, null).then(r => r.body);
    const all = await get('');
    assert.deepEqual(all.coverage, { days: 1, days_with_data: 1, first: y, last: y, dates: [y] });
    const wide = (await call('GET', `/ui/report?from=${new Date(Date.parse(y) - 9 * 864e5).toISOString().slice(0, 10)}&to=${y}&customer_id=1234567890`, null, null)).body.coverage;
    assert.equal(wide.days, 10); assert.ok(wide.days_with_data < 10, 'ช่วงกว้างกว่าข้อมูล ต้องบอกว่ามีข้อมูลไม่ครบ');
    assert.equal(all.scope, 'account'); assert.equal(all.options.campaigns.length, 2); assert.equal(all.options.ad_groups.length, 3); assert.deepEqual(all.options.match_types, ['BROAD', 'EXACT', 'PHRASE']);
    const c = await get('&campaign_id=2214');
    assert.equal(c.scope, 'campaign'); assert.equal(c.totals.cost, 1455); assert.deepEqual(c.campaigns.map(x => x.campaign_id), ['2214']);
    assert.deepEqual(c.ad_groups.map(x => x.ad_group_id).sort(), ['91', '92']); assert.deepEqual(c.keywords.map(x => x.criterion_id).sort(), ['k1', 'k2']);
    assert.equal(c.options.campaigns.length, 2, 'เมนูยังเห็นทุกแคมเปญ');
    const g = await get('&ad_group_id=92');
    assert.equal(g.scope, 'ad_group'); assert.equal(g.filters.campaign_id, '2214', 'หาแคมเปญจากกลุ่มให้'); assert.equal(g.totals.cost, 455); assert.equal(g.totals.conversions, 5);
    assert.deepEqual(g.keywords.map(x => x.criterion_id), ['k2']); assert.equal(g.daily.length, 1); assert.equal(g.daily[0].cost, 455);
    const st = await get('&campaign_id=2214&status=paused');
    assert.deepEqual(st.ad_groups.map(x => x.ad_group_id), ['92']); assert.equal(st.totals.cost, 1455, 'สถานะกรองแค่ตาราง ไม่เปลี่ยนยอดรวม'); assert.deepEqual(st.row_counts.ad_groups, [1, 2]);
    assert.deepEqual((await get('&q=BANGSAEN')).keywords.map(x => x.criterion_id), ['k3']);
    assert.deepEqual((await get('&conv=without')).keywords.map(x => x.criterion_id).sort(), ['k2', 'k3']);
    assert.deepEqual((await get('&match_type=exact')).keywords.map(x => x.criterion_id), ['k1']);
    const soc = (await call('GET', `/ui/social?from=${y}&to=${y}&campaign_id=nope`, null, null)).body.meta;
    assert.equal(soc.items.length, 0); assert.equal(soc.options.campaigns.length, 1);
    await call('POST', A + '/ingest/tiktok/adgroups', { account_id: '7700000000000000001', rows: [] });
    await call('POST', A + '/ingest/complete', { platform: 'tiktok', account_id: '7700000000000000001', from: y, to: y, status: 'success', rows_upserted: 0 });
    const tt = (await call('GET', `/ui/social?from=${y}&to=${y}`, null, null)).body.tiktok;
    assert.equal(tt.items.length, 0); assert.equal(tt.last_sync.status, 'success'); assert.equal(tt.last_sync.rows_upserted, 0, 'sync สำเร็จแต่ 0 แถว ต้องบอกหน้าเว็บได้');
  });
  await step('search-terms filter', async () => { const r = (await call('GET', A + '/search-terms?min_clicks=10&max_conversions=0&sort=cost')).body; assert.equal(r.search_terms[0].clicks, 12); });
  await step('settings', async () => assert.equal((await call('GET', A + '/settings')).body.policy.max_change_pct, 30));
  await step('proposal เกินเพดาน 30% → 400', async () => assert.equal((await call('POST', A + '/proposals', { customer_id: '1234567890', type: 'set_campaign_budget', campaign_id: '2214', before: { amount: 1500 }, proposed: { amount: 2500 }, reason: 'x' })).status, 400));
  let prop;
  await step('สร้าง proposal + การ์ดเข้าแชท', async () => {
    const r = await call('POST', A + '/proposals', { customer_id: '1234567890', type: 'set_campaign_budget', campaign_id: '2214', campaign_name: 'Pattaya', before: { amount: 1500 }, proposed: { amount: 1800 }, reason: 'budget lost 18.4%', risk: 'medium', source: 'ai' });
    assert.equal(r.status, 200); assert.equal(r.body.group_members, 3); prop = r.body;
  });
  await step('proposal ซ้ำ → 409 existing_id', async () => { const r = await call('POST', A + '/proposals', { customer_id: '1234567890', type: 'set_campaign_budget', campaign_id: '2214', before: { amount: 1500 }, proposed: { amount: 1700 }, reason: 'x' }); assert.equal(r.status, 409); assert.equal(r.body.existing_id, prop.id); });
  await step('claim ก่อนอนุมัติ → 409', async () => assert.equal((await call('POST', `${A}/proposals/${prop.id}/claim`)).status, 409));
  await step('คนนอกกลุ่มกด → 403', async () => assert.equal((await call('POST', `/ui/proposals/${prop.id}/approve`, { user_id: 'nobody' }, null)).status, 403));
  await step('อนุมัติ (แก้เป็น 1700) → webhook proposal.approved เซ็นถูก', async () => {
    const r = await call('POST', `/ui/proposals/${prop.id}/approve`, { user_id: 'u-001', approved: { amount: 1700 } }, null);
    assert.equal(r.status, 200); assert.equal(r.body.webhook.status, 200);
    const w = received.at(-1); assert.equal(w.event, 'proposal.approved'); assert.equal(w.valid, true); assert.equal(w.body.data.id, prop.id);
  });
  await step('กดซ้ำ → 409 คนแรกชนะ', async () => assert.equal((await call('POST', `/ui/proposals/${prop.id}/reject`, { user_id: 'u-002' }, null)).status, 409));
  await step('GET proposals?status=approved (backlog)', async () => assert.equal((await call('GET', A + '/proposals?status=approved')).body.proposals.length, 1));
  await step('claim → ได้ approved.amount 1700', async () => { const r = await call('POST', `${A}/proposals/${prop.id}/claim`); assert.equal(r.body.proposal.approved.amount, 1700); assert.equal(r.body.proposal.status, 'executing'); });
  await step('claim ซ้ำ → 409', async () => assert.equal((await call('POST', `${A}/proposals/${prop.id}/claim`)).status, 409));
  await step('result applied', async () => assert.equal((await call('POST', `${A}/proposals/${prop.id}/result`, { status: 'applied', result: { resource_names: ['customers/1/campaignBudgets/2'] } })).body.status, 'applied'));
  await step('measurement 7 วัน', async () => { await call('POST', `${A}/proposals/${prop.id}/measurement`, { days: 7, summary: 'conv +10%', metrics: {} }); assert.equal((await call('GET', `${A}/proposals/${prop.id}`)).body.proposal.measurement.length, 1); });
  await step('negative keywords + ปฏิเสธ → webhook proposal.rejected', async () => {
    const r = await call('POST', A + '/proposals', { customer_id: '1234567890', type: 'add_negative_keywords', campaign_id: '2214', proposed: { level: 'campaign', keywords: [{ text: 'ฟรี', match_type: 'EXACT' }] }, reason: 'คลิก 12 ไม่มี conv' });
    await call('POST', `/ui/proposals/${r.body.id}/reject`, { user_id: 'u-002', reason: 'ไม่อยากกัน' }, null);
    const w = received.at(-1); assert.equal(w.event, 'proposal.rejected'); assert.equal(w.body.data.reason, 'ไม่อยากกัน'); assert.equal(w.valid, true);
  });
  // ---- หน้าเว็บ (/ui) ใช้ได้จาก localhost เท่านั้น ----
  const raw = (method, p, headers, body) => new Promise((resolve, reject) => {
    const rq = http.request(base + p, { method, headers }, res => { let s = ''; res.on('data', c => s += c); res.on('end', () => resolve(res.statusCode)); });
    rq.on('error', reject); if (body) rq.write(body); rq.end();
  });
  await step('/ui จาก container อื่น (Host: smartboss-mock:8080) → 403', async () => {
    assert.equal(await raw('GET', '/ui/state', { host: 'smartboss-mock:8080' }), 403);
    assert.equal(await raw('GET', '/', { host: 'evil.example' }), 403);
    assert.equal(await raw('GET', '/health', { host: 'smartboss-mock:8080' }), 200);
  });
  let neg;
  await step('/ui ข้ามเว็บ (Origin อื่น / text/plain) → 403 · อ้างด้วย code → 404', async () => {
    neg = (await call('POST', A + '/proposals', { customer_id: '1234567890', type: 'add_negative_keywords', ad_group_id: '77', proposed: { level: 'ad_group', keywords: [{ text: 'ฟรี', match_type: 'EXACT' }, { text: 'งาน', match_type: 'PHRASE' }] }, reason: 'x' })).body;
    const body = JSON.stringify({ user_id: 'u-001' });
    assert.equal(await raw('POST', `/ui/proposals/${neg.id}/approve`, { 'content-type': 'application/json', origin: 'https://evil.example' }, body), 403);
    assert.equal(await raw('POST', `/ui/proposals/${neg.id}/approve`, { 'content-type': 'text/plain' }, body), 403);
    assert.equal((await call('POST', `/ui/proposals/${neg.code}/approve`, { user_id: 'u-001' }, null)).status, 404);
    assert.equal((await call('GET', `${A}/proposals/${neg.id}`)).body.proposal.status, 'pending');
  });
  await step('อนุมัติคำเชิงลบ: เพิ่มคำใหม่ → 400 · ติ๊กออกได้', async () => {
    assert.equal((await call('POST', `/ui/proposals/${neg.id}/approve`, { user_id: 'u-001', approved: { keywords: [{ text: 'hotel', match_type: 'EXACT' }] } }, null)).status, 400);
    assert.equal((await call('POST', `/ui/proposals/${neg.id}/approve`, { user_id: 'u-001', approved: { keywords: [{ text: 'ฟรี', match_type: 'BROAD' }] } }, null)).status, 400);
    assert.equal((await call('POST', `/ui/proposals/${neg.id}/approve`, { user_id: 'u-001', approved: { level: 'campaign', keywords: [{ text: 'ฟรี', match_type: 'EXACT' }] } }, null)).status, 400);
    const r = await call('POST', `/ui/proposals/${neg.id}/approve`, { user_id: 'u-001', approved: { keywords: [{ text: 'ฟรี', match_type: 'EXACT', cost: 999999 }] } }, null);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.proposal.approved, { level: 'ad_group', keywords: [{ text: 'ฟรี', match_type: 'EXACT' }] });
    assert.equal(r.body.proposal.edited_by_approver, true);
  });
  await step('อนุมัติชนิดหยุด/เปิด พร้อมค่าแปลก → 400', async () => {
    const p = (await call('POST', A + '/proposals', { customer_id: '1234567890', type: 'pause_ad_group', ad_group_id: '78', reason: 'x' })).body;
    assert.equal((await call('POST', `/ui/proposals/${p.id}/approve`, { user_id: 'u-001', approved: { amount: 999999 } }, null)).status, 400);
    assert.equal((await call('POST', `/ui/proposals/${p.id}/approve`, { user_id: 'u-001', approved: [] }, null)).status, 400);
    const r = await call('POST', `/ui/proposals/${p.id}/approve`, { user_id: 'u-001' }, null);
    assert.equal(r.status, 200); assert.deepEqual(r.body.proposal.approved, {}); assert.equal(r.body.proposal.edited_by_approver, false);
  });
  await step('อนุมัติงบ: แก้ได้แค่ตัวเลข · ตัวเลขผิด → 400', async () => {
    const p = (await call('POST', A + '/proposals', { customer_id: '1234567890', type: 'set_campaign_budget', campaign_id: '2299', before: { amount: 1000 }, proposed: { amount: 1200 }, reason: 'x' })).body;
    assert.equal((await call('POST', `/ui/proposals/${p.id}/approve`, { user_id: 'u-001', approved: { amount: 1100, campaign_id: '1' } }, null)).status, 400);
    assert.equal((await call('POST', `/ui/proposals/${p.id}/approve`, { user_id: 'u-001', approved: { amount: 'abc' } }, null)).status, 400);
    const r = await call('POST', `/ui/proposals/${p.id}/approve`, { user_id: 'u-001', approved: { amount: '1100' } }, null);
    assert.equal(r.status, 200); assert.deepEqual(r.body.proposal.approved, { amount: 1100 });
  });
  // ---- คำขอ Meta / TikTok ตามสัญญา (docs/meta-ads-api-contract.md, docs/tiktok-ads-api-contract.md ข้อ 3) ----
  const metaOk = { platform: 'meta', customer_id: '555', account_id: '555', type: 'meta_set_adset_budget', campaign_id: '120210000000001', target_level: 'adset', target_id: '120210000000011', target_name: 'BKK', before: { amount: 1000 }, proposed: { amount: 1200 }, reason: 'x' };
  await step('Meta: ขาด/ผิดฟิลด์ตามสัญญา → 400', async () => {
    const bad = [
      { target_id: undefined }, { target_id: 'abc' }, { campaign_id: undefined }, { target_level: 'campaign' }, { platform: 'tiktok' }, { account_id: '999' },
      { before: undefined }, { proposed: { amount: 1200, status: 'PAUSED' } }, { proposed: { amount: '1200' } }, { type: 'meta_delete_adset' },
      { type: 'meta_set_campaign_budget', target_level: 'campaign' },
      { type: 'meta_pause_adset', before: { status: 'ACTIVE' }, proposed: { status: 'DELETED' } }
    ];
    for (const patch of bad) { const r = await call('POST', A + '/proposals', { ...metaOk, ...patch }); assert.equal(r.status, 400, JSON.stringify(patch) + ' → ' + r.status); }
  });
  await step('Meta / TikTok ครบตามสัญญา → 200 · หยุดแก้ค่าตอนอนุมัติไม่ได้', async () => {
    assert.equal((await call('POST', A + '/proposals', metaOk)).status, 200);
    assert.equal((await call('POST', A + '/proposals', { ...metaOk, type: 'meta_set_campaign_budget', target_level: 'campaign', target_id: metaOk.campaign_id })).status, 200);
    const tk = { platform: 'tiktok', customer_id: '7012345678901234567', account_id: '7012345678901234567', campaign_id: '1780000000000001', target_level: 'adgroup', target_id: '1780000000000011', reason: 'x' };
    assert.equal((await call('POST', A + '/proposals', { ...tk, type: 'tiktok_set_adgroup_budget', before: { amount: 1000 }, proposed: { amount: 1200 } })).status, 200);
    assert.equal((await call('POST', A + '/proposals', { ...tk, type: 'tiktok_pause_adgroup', before: { status: 'ACTIVE' }, proposed: { status: 'PAUSED' } })).status, 400);
    const pz = await call('POST', A + '/proposals', { ...tk, type: 'tiktok_pause_adgroup', before: { status: 'ENABLE' }, proposed: { status: 'DISABLE' } });
    assert.equal(pz.status, 200);
    assert.equal((await call('POST', `/ui/proposals/${pz.body.id}/approve`, { user_id: 'u-001', approved: { status: 'ENABLE' } }, null)).status, 400);
    const r = await call('POST', `/ui/proposals/${pz.body.id}/approve`, { user_id: 'u-001' }, null);
    assert.equal(r.status, 200); assert.deepEqual(r.body.proposal.approved, { status: 'DISABLE' });
  });
  await step('summaries notify → แชท', async () => { const r = await call('POST', A + '/summaries', { customer_id: '1234567890', title: 'สรุป 7 วัน', body: 'CPA ฿58', notify: true }); assert.ok(r.body.chat_message_id); });
  await step('group + messages + mention นอกกลุ่ม 400', async () => {
    assert.equal((await call('GET', A + '/group')).body.members.length, 3);
    assert.equal((await call('POST', A + '/messages', { text: 'hi', mention_user_ids: ['u-001'] })).body.ok, true);
    assert.equal((await call('POST', A + '/messages', { text: 'hi', mention_user_ids: ['zzz'] })).status, 400);
    assert.equal((await call('POST', A + '/typing')).body.ok, true);
  });
  await step('แชทจากหน้าเว็บ → webhook bot.message', async () => { await call('POST', '/ui/chat', { user_id: 'u-002', text: 'สรุปยอดเมื่อวาน' }, null); const w = received.at(-1); assert.equal(w.event, 'bot.message'); assert.equal(w.body.data.text, 'สรุปยอดเมื่อวาน'); assert.equal(w.valid, true); });
  await step('บอทตอบแชท: สรุปยอดเมื่อวาน = ตัวเลขจริง · วันที่ไม่มีข้อมูลบอกตรงๆ · คำอื่นบอกว่าถามอะไรได้', async () => {
    const ask = async text => { const id = (await call('POST', '/ui/chat', { user_id: 'u-002', text }, null)).body.message.message_id; return (await call('GET', '/ui/state', null, null)).body.messages.find(m => m.from === 'bot' && m.reply_to_message_id === id)?.text || ''; };
    const yesterday = await ask('สรุปยอดเมื่อวาน');
    assert.match(yesterday, /Google Ads/); assert.match(yesterday, /฿1,955/); assert.match(yesterday, /320 คลิก/); assert.match(yesterday, /25 conversion/); assert.match(yesterday, /฿78\.2/); assert.match(yesterday, /Meta Ads: ใช้ไป ฿980\.5 .* 4 คนทักแชท/);
    assert.match(await ask('สรุปยอดวันนี้'), /Google Ads: ยังไม่มีข้อมูล/);
    assert.match(await ask('สรุปยอดเดือนนี้'), /ไม่เข้าใจ/);
    assert.match(await ask('ยอด 7 วัน'), /ข้อมูลเริ่ม/);
    assert.match(await ask('หยุดแคมเปญ Pattaya'), /ยังสั่ง.*ทางแชทไม่ได้/);
  });
  await step('บอทตอบแชท: ไม่เข้าใจช่วงเวลา/คำสั่ง = บอกตรงๆ ไม่ตอบยอดเมื่อวานแทน · แยก ฿0 กับยังไม่ได้ดึง', async () => {
    const { chatReply } = require('./chat-reply.js');
    const addDays = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
    const none = { daily: [], totals: {} }, two = { daily: [{ date: '2026-12-17', cost: 100 }, { date: '2026-12-18', cost: 100 }, { date: '2026-12-19', cost: 0 }], totals: { cost: 200, clicks: 10, conversions: 2, cpa: 100 } };
    const ask = (text, { rep = none, span = { first: '2026-11-18', synced: '2026-12-23', lastSpend: '2026-12-18' } } = {}) => { const seen = []; return chatReply(text, { today: '2026-12-24', addDays, buildReport: async q => { seen.push(q); return rep; }, socialReport: async (_, q) => { seen.push(q); return rep; }, spanOf: async () => span }).then(r => ({ ...r, seen })); };
    for (const t of ['สรุปยอดเดือนนี้', 'สรุปยอดสัปดาห์นี้', 'สรุปยอดวันที่ 15 ธ.ค.', 'สรุปยอดแคมเปญพัทยา', 'สรุปยอดเมื่อวานกับวันนี้', 'สรุปยอด 2 วันที่แล้ว', 'สรุปยอด 0 วัน', 'สรุปยอด 365 วัน'])
      { const r = await ask(t); assert.equal(r.summary, false, t); assert.equal(r.seen.length, 0, t); }
    for (const t of ['เพิ่มงบแคมเปญ Y 20% เพราะยอดดี', 'หยุดแคมเปญ X แล้วสรุปให้ด้วย']) { const r = await ask(t); assert.equal(r.summary, false, t); assert.match(r.text, /ทางแชทไม่ได้/, t); }
    for (const [t, from, to] of [['สรุปยอดเมื่อวาน', '2026-12-23', '2026-12-23'], ['ขอยอดเมื่อวานหน่อยครับ', '2026-12-23', '2026-12-23'], ['เมื่อวานใช้เงินไปเท่าไหร่', '2026-12-23', '2026-12-23'], ['สรุปยอดเมื่อวานซืน', '2026-12-22', '2026-12-22'], ['สรุปยอดโฆษณา 7 วันที่ผ่านมา', '2026-12-17', '2026-12-23'], ['สรุปยอด', '2026-12-23', '2026-12-23']])
      { const r = await ask(t); assert.equal(r.summary, true, t); assert.deepEqual([r.seen[0].from, r.seen[0].to], [from, to], t); }
    assert.match((await ask('สรุปยอด Meta 2 วัน', { rep: { ...two, totals: { ...two.totals, link_clicks: 4 } } })).text, /4 คลิกลิงก์/);
    const meta = (await ask('สรุปยอด Meta เมื่อวาน')).text; assert.match(meta, /Meta Ads/); assert.doesNotMatch(meta, /Google Ads/);
    assert.match((await ask('สรุปยอดเมื่อวาน')).text, /Google Ads: ฿0 ไม่มีการใช้เงิน · ใช้เงินล่าสุด 18 ธ\.ค\./);
    assert.match((await ask('สรุปยอดเมื่อวาน', { rep: { daily: [{ date: '2026-12-23', cost: 0 }], totals: { cost: 0, clicks: 0, conversions: 0 } } })).text, /฿0 ไม่มีการใช้เงิน/, 'มีแถวแต่ยอด 0');
    const late = (await ask('สรุปยอดเมื่อวาน', { span: { first: '2026-11-18', synced: '2026-12-22', lastSpend: '2026-12-18' } })).text;
    assert.match(late, /ยังไม่มีข้อมูล.*22 ธ\.ค\./); assert.doesNotMatch(late, /฿0/);
    assert.match((await ask('สรุปยอดเมื่อวาน', { span: { first: null, synced: null, lastSpend: null } })).text, /ยังไม่มีข้อมูล/);
    const full = (await ask('สรุปยอด 7 วัน', { rep: two })).text; assert.match(full, /ใช้ไป ฿200/); assert.doesNotMatch(full, /ข้อมูลถึง|ข้อมูลเริ่ม/); assert.match(full, /ใช้เงิน 2 จาก 7 วัน/);
    assert.match((await ask('สรุปยอด 7 วัน', { rep: two, span: { first: '2026-11-18', synced: '2026-12-20', lastSpend: '2026-12-18' } })).text, /ข้อมูลถึง 20 ธ\.ค\./);
  });
  await step('หน้าเว็บ: header ความปลอดภัย + ไอคอนแท็บ', async () => {
    for (const p of ['/', '/app.js', '/ui/state', '/health']) {
      const h = (await fetch(base + p)).headers;
      assert.equal(h.get('x-content-type-options'), 'nosniff', p); assert.equal(h.get('x-frame-options'), 'DENY', p);
      assert.match(h.get('content-security-policy') || '', /frame-ancestors 'none'/, p); assert.equal(h.get('referrer-policy'), 'same-origin', p);
    }
    const icon = await fetch(base + '/favicon.svg'); assert.equal(icon.status, 200); assert.equal(icon.headers.get('content-type'), 'image/svg+xml');
    assert.ok((await (await fetch(base + '/')).text()).includes('href="/favicon.svg"'));
  });
  await step('หน้าเว็บ: ดึงไม่ครบ/ข้อมูลเก่า = บอกว่ายังไม่รู้ ไม่เดาว่ากำลังแสดง', async () => {
    const js = await (await fetch(base + '/app.js')).text(), pick = re => js.match(re)[0];
    const st = new Function([/^const addDaysC = .*$/m, /^const thDate = .*$/m, /^const stoppedAt = .*$/m, /^function platStatus[\s\S]*?^}/m].map(pick).join('\n') + '\nreturn platStatus;')();
    const k = (last, synced) => st(last, synced, '2026-12-22').k;
    assert.equal(k('2026-12-18', null), 'unknown', 'ไม่เคยดึงสำเร็จ แต่มียอดเก่า'); assert.equal(k('2026-12-10', '2026-12-10'), 'unknown', 'ดึงสำเร็จครั้งสุดท้ายนานแล้ว');
    assert.equal(k('2026-12-18', '2026-12-22'), 'stopped'); assert.equal(k('2026-12-22', '2026-12-22'), 'on'); assert.equal(k('2026-12-21', '2026-12-21'), 'on'); assert.equal(k('2026-12-22', null), 'on');
    assert.equal(k(null, null), 'nodata'); assert.equal(k(null, '2026-12-22'), 'stopped');
  });
  await step('หน้าเว็บโหลดได้', async () => { const r = await fetch(base + '/'); assert.equal(r.status, 200); assert.ok((await r.text()).includes('Smartboss Ads')); });
  await step('ingest ซ้ำ = upsert ทับ ไม่เพิ่มแถว', async () => {
    await call('POST', A + '/ingest/campaigns', { customer_id: '1234567890', rows: [{ campaign_id: '2214', name: 'Pattaya', date: y, impressions: 4000, clicks: 300, cost_micros: 1500000000, conversions: 25 }] });
    const s = (await call('GET', '/ui/state', null, null)).body; assert.equal(s.counts.campaign_daily, 2);
    assert.equal((await call('GET', A + '/report?customer_id=1234567890')).body.totals.cost, 2000);
  });
  await step('ข้อมูลอยู่ใน Postgres จริง', async () => {
    const d = new Client({ connectionString: process.env.DATABASE_URL }); await d.connect();
    const one = async (sql, a = []) => (await d.query(sql, a)).rows[0];
    assert.equal((await one('SELECT cost FROM campaign_daily WHERE campaign_id = $1', ['2214'])).cost, 1500);
    assert.equal((await one('SELECT status FROM proposals WHERE id = $1', [prop.id])).status, 'applied');
    assert.ok(Number((await one('SELECT COUNT(*) AS n FROM api_log')).n) > 10);
    assert.ok(Number((await one('SELECT COUNT(*) AS n FROM webhooks')).n) >= 3);
    await d.end();
  });
  await step('ลบข้อมูลโฆษณาจากหน้าตั้งค่า', async () => { await call('POST', '/ui/clear', { what: 'ads' }, null); const s = (await call('GET', '/ui/state', null, null)).body; assert.equal(s.counts.campaign_daily, 0); assert.equal(s.proposals.length, 9); });
  // ---------- เปรียบเทียบ 7/14/30 วัน + แจ้งเตือนเข้าแชท ----------
  const CU = '5550001111', day = n => { const d = new Date(y + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
  await step('เปรียบเทียบ: ค่าเฉลี่ยหารด้วยวันที่มีข้อมูล + เตือนใช้เงินพุ่ง/หยุดใช้เงิน', async () => {
    const rows = [];
    for (let n = 1; n <= 30; n++) {
      if (n === 20) continue; // วันที่ขาด → 30 วันมีข้อมูล 29 วัน
      rows.push({ campaign_id: 'A', name: 'Camp A', date: day(n), impressions: 1000, clicks: 50, cost: 100, conversions: 2 });
      rows.push({ campaign_id: 'B', name: 'Camp B', date: day(n), impressions: 1000, clicks: 50, cost: 200, conversions: 1 });
    }
    rows.push({ campaign_id: 'A', name: 'Camp A', date: y, impressions: 1000, clicks: 50, cost: 300, conversions: 2 });
    rows.push({ campaign_id: 'B', name: 'Camp B', date: y, impressions: 0, clicks: 0, cost: 0, conversions: 0 });
    await call('POST', A + '/ingest/campaigns', { customer_id: CU, rows });
    const c = (await call('GET', A + '/compare?customer_id=' + CU)).body;
    assert.equal(c.date, y);
    assert.deepEqual(c.windows.map(w => w.days), [7, 14, 30]);
    assert.equal(c.windows[0].avg.cost, 300); assert.equal(c.windows[0].change_pct.cost, 0);
    assert.equal(c.windows[2].days_with_data, 29); assert.equal(c.windows[2].avg.cost, 300);
    assert.equal(c.windows[0].avg.cpa, 100); assert.equal(c.totals.cpa, 150); assert.equal(c.windows[0].change_pct.cpa, 50);
    const a = c.campaigns.find(x => x.campaign_id === 'A');
    assert.equal(a.windows[0].change_pct.cost, 200);
    assert.ok(c.alerts.some(x => x.rule === 'cost_spike' && x.campaign_id === 'A' && x.level === 'bad'));
    assert.ok(c.alerts.some(x => x.rule === 'spend_stopped' && x.campaign_id === 'B' && x.level === 'bad'));
    assert.equal(c.alerts[0].level, 'bad');
  });
  await step('ingest complete → ข้อความเปรียบเทียบเข้าแชท / ล้มเหลว → แจ้งเตือน / ปิดได้', async () => {
    const r = (await call('POST', A + '/ingest/complete', { customer_id: CU, from: y, to: y, status: 'success' })).body;
    assert.ok(r.chat_message_id);
    let msgs = (await call('GET', '/ui/state', null, null)).body.messages;
    const m = msgs.find(x => x.message_id === r.chat_message_id);
    assert.equal(m.kind, 'compare'); assert.match(m.text, /📊/); assert.match(m.text, /Camp B/); assert.match(m.text, /7ว/);
    const f = (await call('POST', A + '/ingest/complete', { customer_id: CU, status: 'failed', error: 'quota' })).body;
    msgs = (await call('GET', '/ui/state', null, null)).body.messages;
    assert.equal(msgs.find(x => x.message_id === f.chat_message_id).kind, 'alert');
    const st = (await call('GET', '/ui/state', null, null)).body.settings; st.compare = { ...st.compare, notify: 'off' };
    await call('POST', '/ui/settings', { settings: st }, null);
    assert.equal((await call('POST', A + '/ingest/complete', { customer_id: CU, status: 'success' })).body.chat_message_id, null);
  });
  await step('เปรียบเทียบ: ไม่มีข้อมูล → date null ไม่ล้ม', async () => { const c = (await call('GET', '/ui/compare?platform=tiktok&customer_id=000', null, null)).body; assert.equal(c.date, null); assert.equal(c.alerts.length, 0); });

  await step('Meta: ช่วงก่อนหน้า / รายวัน / กรองชุดโฆษณา / งบไม่นับซ้ำ / ไม่ใช้เป้า Google / /ui/daily', async () => {
    const row = (date, campaign_id, adset_id, spend, results, more) => ({ date, campaign_id, campaign_name: 'Camp ' + campaign_id, adset_id, adset_name: 'Set ' + adset_id, status: 'ACTIVE', impressions: 1000, clicks: 50, spend, results, ...more });
    const cbo = { daily_budget: 500, budget_level: 'campaign' }, abo = v => ({ daily_budget: v, budget_level: 'adset' });
    await call('POST', A + '/ingest/meta/adsets', { account_id: '888', rows: [
      row('2025-03-09', 'M1', 's1', 100, 2, cbo), row('2025-03-11', 'M1', 's1', 300, 3, cbo), row('2025-03-11', 'M1', 's2', 400, 0, cbo), row('2025-03-12', 'M1', 's1', 100, 1, cbo),
      row('2025-03-11', 'M2', 's3', 900, 3, abo(200)), row('2025-03-11', 'M2', 's4', 10, 0, { ...abo(300), status: 'PAUSED' })] });
    await call('POST', A + '/ingest/meta/details', { account_id: '888',
      ads: [{ ad_id: 'd1', name: 'Ad 1', campaign_id: 'M1', adset_name: 'Set s1', quality_ranking: 'BELOW_AVERAGE_10' }, { ad_id: 'd2', name: 'Ad 2', campaign_id: 'M1', adset_name: 'Set s2' }],
      ad_rows: [{ ad_id: 'd1', date: '2025-03-11', clicks: 10, cost: 350, conversions: 1 }, { ad_id: 'd2', date: '2025-03-11', cost: 50 }],
      breakdowns: [{ date: '2025-03-11', kind: 'hour', value: '10', clicks: 5, cost: 20 }] });
    const get = qs => call('GET', '/ui/social?from=2025-03-11&to=2025-03-12' + qs, null, null).then(r => r.body.meta);
    const r = await get('');
    assert.equal(r.totals.cost, 1710); assert.equal(r.totals.previous.cost, 100); assert.equal(r.totals.change_pct.cost, 1610); assert.ok('cpc' in r.totals.change_pct && 'cvr' in r.totals.change_pct);
    assert.deepEqual(r.daily.map(d => [d.date, d.cost]), [['2025-03-11', 1610], ['2025-03-12', 100]]);
    assert.deepEqual(r.campaigns.map(c => [c.campaign_id, c.daily_budget, c.ad_sets, c.status]), [['M2', 200, 2, 'ACTIVE'], ['M1', 500, 2, 'ACTIVE']]);
    assert.deepEqual(r.goal, { target_cpa: null }); assert.ok(r.campaigns.every(c => c.cpa_status === 'none')); assert.ok(!r.rule_findings.some(f => f.rule === 'cpa_over_target'));
    assert.deepEqual(r.rule_findings.map(f => f.rule), ['social_no_result', 'social_quality']);
    assert.deepEqual(r.row_counts, { items: [4, 4], campaigns: [2, 2], ads: [2, 2] }); assert.equal(r.details.breakdowns.hour[0].cvr, 0); assert.equal(r.details.ads[0].cvr, 0.1);
    const g = await get('&ad_group_id=s1');
    assert.equal(g.scope, 'ad_group'); assert.equal(g.filters.campaign_id, 'M1'); assert.equal(g.totals.cost, 400); assert.equal(g.totals.previous.cost, 100); assert.equal(g.daily.length, 2);
    assert.deepEqual(g.items.map(i => i.id), ['s1']); assert.deepEqual(g.details.ads.map(a => a.ad_id), ['d1']); assert.deepEqual(g.details.breakdowns, {}); assert.equal(g.options.ad_groups.length, 4);
    const f = await get('&q=ad 2');
    assert.deepEqual(f.details.ads.map(a => a.ad_id), ['d2']); assert.deepEqual(f.row_counts.ads, [1, 2]);
    const st = (await call('GET', '/ui/state', null, null)).body.settings; st.goal.meta_target_cpa = 100;
    await call('POST', '/ui/settings', { settings: st }, null);
    const t = await get('');
    assert.equal(t.goal.target_cpa, 100); assert.ok(t.rule_findings.some(x => x.rule === 'cpa_over_target' && x.campaign_id === 'M2'));
    const d = (await call('GET', '/ui/daily?platform=meta&from=2025-03-11&to=2025-03-12&ad_group_id=s1', null, null)).body;
    assert.deepEqual(d.daily.map(x => [x.cost, x.daily_budget]), [[300, null], [100, null]]); assert.equal(d.first, '2025-03-09');
  });

  await step('/weekly-review: ผลเก่าเกิน 6 วันไม่นับ · บอกเหตุผลที่ AI ข้าม · การ์ดที่กดไปแล้วไม่ถูกส่ง · ข้อมูลไม่ครบช่วง = ไม่เทียบ', async () => {
    const S1 = (sql, a) => pool.query(sql, a), ago = d => new Date(Date.now() - d * 864e5).toISOString();
    const get = async () => (await call('GET', '/api/agent/ads/weekly-review?from=2025-03-11&to=2025-03-12')).body;
    await S1("INSERT INTO summaries (id, title, body, data, created_at) VALUES ('sw1','t','b',$1,$2)", [JSON.stringify({ platform: 'google', body: 'ของรอบก่อน' }), ago(7)]);
    await S1("INSERT INTO messages (message_id, from_role, kind, text, sent_at) VALUES ('sw1','bot','text','🤖 AI รายสัปดาห์ของ Meta ไม่ได้ทำงาน: ข้อมูลเก่า บัญชี 1234567890',$1)", [ago(0.1)]);
    const put = (id, status) => S1('INSERT INTO proposals (id, code, status, type, created_at, updated_at, data) VALUES ($1,$1,$2,$3,$4,$4,$5)', [id, status, 'pause_ad', ago(0.1), JSON.stringify({ id, status, type: 'pause_ad', source: 'ai', target_name: id, plan: 'หยุด', reason: 'แพง', score: 80 })]);
    await put('sw-pending', 'pending'); await put('sw-done', 'approved');
    let r = await get();
    assert.equal(r.google.result, null); assert.match(r.google.no_result_reason, /ยังไม่มีผล/); assert.equal(r.meta.no_result_reason, 'ข้อมูลเก่า บัญชี');
    const names = r.cards.map(c => c.name); assert.ok(names.includes('sw-pending') && !names.includes('sw-done'));
    await S1("INSERT INTO summaries (id, title, body, data, created_at) VALUES ('sw2','t','b',$1,$2)", [JSON.stringify({ platform: 'google', body: 'รอบนี้ดีขึ้น (12345678901)' }), ago(0.1)]);
    r = await get(); assert.equal(r.google.result.body, 'รอบนี้ดีขึ้น');
    const span = async (from, to) => (await call('GET', `/api/agent/ads/weekly-review?from=${from}&to=${to}`)).body.meta;
    assert.ok((await span('2025-03-11', '2025-03-12')).change_pct, 'ข้อมูลครบช่วง เทียบได้');
    const short = await span('2025-03-12', '2025-03-14'); assert.equal(short.last_data, '2025-03-12'); assert.equal(short.change_pct, null);
    assert.equal((await call('GET', '/api/agent/ads/weekly-review', null, null)).status, 401);
  });

  await step('อนุมัติแล้วไม่ค้างถาวร: ส่ง n8n ซ้ำตามรอบ · เกิน 24 ชม. หมดอายุ · จองแล้วเงียบ 30 นาที = ไม่สำเร็จ (ผลที่มาช้ายังรับ)', async () => {
    const { resendApproved } = require('./server.js'), sql = (q, a) => pool.query(q, a);
    const make = async id => { const r = await call('POST', A + '/proposals', { customer_id: '1234567890', type: 'set_campaign_budget', campaign_id: id, campaign_name: 'C' + id, before: { amount: 100 }, proposed: { amount: 110 }, reason: 'x' }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.id; };
    const age = async (id, min) => { const t = new Date(Date.now() - min * 6e4).toISOString(); await sql("UPDATE proposals SET updated_at = $2, data = (data::jsonb || jsonb_build_object('decided_at', $2::text, 'claimed_at', $2::text))::text WHERE id = $1", [id, t]); };
    const get = async id => (await call('GET', `${A}/proposals/${id}`)).body.proposal, chat = async () => (await call('GET', '/ui/state', null, null)).body.messages;
    const sent = id => received.filter(w => w.event === 'proposal.approved' && w.body.data.id === id).length;
    // n8n ล่มตอนกดอนุมัติ → บอกในแชท แล้วส่งซ้ำเอง
    const good = process.env.N8N_WEBHOOK_URL, a = await make('7001');
    await call('POST', '/ui/config', { webhook_url: 'http://127.0.0.1:1/x' }, null);
    await call('POST', `/ui/proposals/${a}/approve`, { user_id: 'u-001' }, null);
    assert.match((await chat()).at(-1).text, /ส่งซ้ำให้เอง/); assert.equal((await get(a)).status, 'approved');
    await call('POST', '/ui/config', { webhook_url: good }, null);
    await resendApproved(); assert.equal(sent(a), 0, 'ยังไม่ถึงเวลา');
    await age(a, 6); await resendApproved(); assert.equal(sent(a), 1); await resendApproved(); assert.equal(sent(a), 1, 'ไม่ส่งรัว');
    await age(a, 31); await resendApproved(); assert.equal(sent(a), 2);
    // เกินเวลา = หมดอายุ จองไม่ได้ ไม่ส่งซ้ำ และสร้างคำขอแบบเดิมได้อีก
    await age(a, 25 * 60); await resendApproved(); assert.equal(sent(a), 2);
    assert.equal((await call('POST', `${A}/proposals/${a}/claim`)).status, 409); assert.equal((await get(a)).status, 'expired'); assert.match((await chat()).at(-1).text, /หมดอายุ/);
    const b = await make('7001');
    await call('POST', `/ui/proposals/${b}/approve`, { user_id: 'u-001' }, null); assert.equal((await call('POST', `${A}/proposals/${b}/claim`)).status, 200);
    await age(b, 29); assert.equal((await get(b)).status, 'executing');
    await age(b, 31); const s = await get(b); assert.equal(s.status, 'failed'); assert.match(s.error, /ไม่รู้ว่า.*แล้วหรือยัง/);
    assert.equal((await chat()).filter(m => /ไม่รู้ว่า/.test(m.text)).length, 1, 'แจ้งครั้งเดียว');
    assert.equal((await call('POST', `${A}/proposals/${b}/result`, { status: 'applied', result: {} })).body.status, 'applied');
    assert.equal((await call('POST', `${A}/proposals/${b}/result`, { status: 'failed', result: {} })).status, 409);
  });

  await step('การ์ดเพิ่มคำ: คนละคำในแคมเปญเดียวกันสร้างได้ · มีคำซ้ำกับใบที่ค้าง = 409', async () => {
    const neg = (...w) => call('POST', A + '/proposals', { customer_id: '1234567890', type: 'add_negative_keywords', campaign_id: '7100', campaign_name: 'N', before: {}, proposed: { level: 'campaign', keywords: w.map(text => ({ text, match_type: 'EXACT' })) }, reason: 'x' });
    assert.equal((await neg('ฟรี', 'มือสอง')).status, 200); assert.equal((await neg('รายเดือน')).status, 200);
    const dup = await neg('งานใหม่', 'ฟรี'); assert.equal(dup.status, 409); assert.ok(dup.body.existing_id);
    const add = w => call('POST', A + '/proposals', { customer_id: '1234567890', type: 'add_keywords', campaign_id: '7100', ad_group_id: '71', before: {}, proposed: { keywords: [{ text: w, match_type: 'PHRASE' }] }, reason: 'x' });
    assert.equal((await add('ก')).status, 200); assert.equal((await add('ข')).status, 200); assert.equal((await add('ก')).status, 409);
  });
  await step('แจ้งเตือนหลังดึงข้อมูล: โฆษณาหยุด = บอกครั้งเดียว · วันเดิมไม่เตือนซ้ำ · ผลหลังปรับ 7 วันคิดจากข้อมูลจริงครั้งเดียว', async () => {
    const st = (await call('GET', '/ui/state', null, null)).body.settings; await call('POST', '/ui/settings', { settings: { ...st, compare: { ...st.compare, notify: 'important' } } }, null);
    const C = '5556667777', ago = n => new Date(Date.now() + 7 * 3600e3 - n * 864e5).toISOString().slice(0, 10);
    const put = (n, cost, conversions) => ({ campaign_id: '88', name: 'หยุดแล้ว', status: 'ENABLED', date: ago(n), impressions: 1000, clicks: 50, cost, conversions });
    const done = async to => (await call('POST', A + '/ingest/complete', { customer_id: C, from: ago(30), to, status: 'success' })).body.chat_message_id;
    const text = async id => (await call('GET', '/ui/state', null, null)).body.messages.find(m => m.message_id === id)?.text || '';
    await call('POST', A + '/ingest/campaigns', { customer_id: C, rows: [...Array.from({ length: 7 }, (_, i) => put(20 - i, 100, 1)), put(13, 400, 1)] });
    const first = await done(ago(13)); assert.match(await text(first), /📊/); assert.doesNotMatch(await text(first), /หน้า "เปรียบเทียบ"/);
    assert.equal(await done(ago(13)), null, 'วันเดิมไม่เตือนซ้ำ');
    const stop = await done(ago(3)); assert.match(await text(stop), /ไม่มีการใช้เงินตั้งแต่/); assert.doesNotMatch(await text(stop), /📊/);
    assert.equal(await done(ago(2)), null, 'หยุดเรื่องเดิมบอกครั้งเดียว');
    // Meta ส่งแถวยอด 0 ต่ออีกหลายวันหลังหยุด → นับจากวันที่ใช้เงินจริง ไม่ใช่วันที่มีแถว
    await call('POST', A + '/ingest/campaigns', { customer_id: C, rows: [put(1, 0, 0)] }); assert.equal(await done(ago(1)), null, 'แถวยอด 0 ไม่ใช่เรื่องใหม่');
    // ผลหลังปรับ: ปรับเมื่อ 9 วันก่อน · ก่อน 7 วัน = 700 / 7 · หลัง 7 วัน = 840 / 14
    const M = '5556668888', mk = (await call('POST', A + '/proposals', { customer_id: M, type: 'set_campaign_budget', campaign_id: '89', campaign_name: 'วัดผล', before: { amount: 100 }, proposed: { amount: 120 }, reason: 'x' })).body;
    await call('POST', `/ui/proposals/${mk.id}/approve`, { user_id: 'u-001' }, null); await call('POST', `${A}/proposals/${mk.id}/claim`); await call('POST', `${A}/proposals/${mk.id}/result`, { status: 'applied', result: {} });
    await pool.query("UPDATE proposals SET data = (data::jsonb || jsonb_build_object('executed_at', $2::text))::text WHERE id = $1", [mk.id, new Date(Date.now() - 9 * 864e5).toISOString()]);
    const row = (n, cost, conversions) => ({ campaign_id: '89', name: 'วัดผล', status: 'ENABLED', date: ago(n), impressions: 1000, clicks: 50, cost, conversions });
    await call('POST', A + '/ingest/campaigns', { customer_id: M, rows: [...Array.from({ length: 7 }, (_, i) => row(16 - i, 100, 1)), row(9, 999, 9), ...Array.from({ length: 7 }, (_, i) => row(8 - i, 120, 2))] });
    const fin = to => call('POST', A + '/ingest/complete', { customer_id: M, from: ago(30), to, status: 'success' });
    const got = async () => (await call('GET', `${A}/proposals/${mk.id}`)).body.proposal.measurement;
    await fin(ago(3)); assert.equal((await got()).length, 0, 'ข้อมูลยังไม่ครบ 7 วัน');
    await fin(ago(1)); await fin(ago(1)); const m = await got(); assert.equal(m.length, 1); assert.equal(m[0].days, 7);
    assert.match(m[0].summary, /฿700 → ฿840/); assert.match(m[0].summary, /7 → 14/); assert.match(m[0].summary, /฿100 → ฿60/);
    assert.equal((await call('GET', '/ui/state', null, null)).body.messages.filter(x => /📏/.test(x.text)).length, 1);
  });
  await step('หน้าเว็บ: ไม่มีคำว่า mock หรือชื่อเครื่องเก่าให้คนอ่าน', async () => {
    for (const p of ['/', '/app.js']) assert.doesNotMatch(await (await fetch(base + p)).text(), /mock/i, p);
  });

  console.log(`\nผ่าน ${pass} ข้อ`);
  server.close(); hook.close();
  await require('./server.js').flushKv(); await require('./server.js').pool.end();
  await admin('DROP DATABASE IF EXISTS ' + TEST_DB);
  process.exit(0);
})().catch(async e => { console.error('✗', e); try { await require('./server.js').pool.end(); await admin('DROP DATABASE IF EXISTS ' + TEST_DB + ' WITH (FORCE)'); } catch { /* ignore */ } process.exit(1); });
