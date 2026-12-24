// สร้าง workflow n8n ของ workflows 2.1 (แบบ v8: 1 workflow = 1 งาน)
//   W1 Sync       ดึง Google Ads (อ่านอย่างเดียว) → เว็บ /ingest/* → /ingest/complete (เว็บเปรียบเทียบ 7/14/30 วันและแจ้งแชทเอง)
//   W3 Weekly AI  AI วิเคราะห์ → AI เสนอ → AI ตรวจ (แก้ได้ ≤ max_revisions รอบ) → โค้ดตรวจกฎ + คะแนน → Google validateOnly → การ์ดขออนุมัติ
//   W4 Execute    webhook ปุ่มอนุมัติ → claim → อ่านค่าจริง → เทียบ before → Mutate Google Ads (node เดียวที่เขียนได้) → /result
//   W8 Meta AI    วง AI เดียวกับ W3 แต่ข้อมูล/prompt/กฎของ Meta → การ์ด · อนุมัติแล้ว W4 แถว Meta อ่านค่าจริงเทียบ + จำลอง (ไม่มี node เขียน Meta)
//   W9 Advisor    AI ตัวแนะนำรวม อ่านผลของ W3 + W8 → ข้อความเดียวเข้าแชท (ไม่สร้างการ์ด ไม่แตะโฆษณา)
//   W5 Error      error workflow ของ W1/W3/W4 → แจ้งเข้าแชท / ตั้ง sync failed
// ใช้: node workflows-2.1/build.js   (โค้ดส่วน Execute คัดมาจาก workflows/smartboss-ads-agent-v7.json ที่ทดสอบแล้ว)
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const HERE = __dirname;
const ROOT = path.join(HERE, '..');
const OUT_DIR = path.join(HERE, 'workflows');
const AI_MODEL = 'gpt-6.1-sol'; // ห้ามตั้ง temperature: รุ่นนี้รับแค่ค่าเริ่มต้น
const WEBHOOK_PATH = 'smartboss-ads-2-1';
// URL ของเว็บที่ n8n เรียก: ค่าเริ่มต้นใช้ได้เฉพาะ n8n ในเครื่องที่อยู่ Docker network เดียวกัน
// n8n ที่ออกเน็ต (เช่น n8n.poolvillapattayaparty.com) ต้องใช้ URL จริงของเว็บ เช่น Render:
//   $env:SMARTBOSS_BASE_URL = 'https://smartboss-ads-web.onrender.com'; node workflows-2.1/build.js
const BASE_URL = String(process.env.SMARTBOSS_BASE_URL || 'http://smartboss-web:8080').replace(/\/+$/, '');
if (!/^https?:\/\/[^/\s]+$/.test(BASE_URL)) throw new Error('SMARTBOSS_BASE_URL ต้องเป็น http(s)://โดเมน ไม่มี path เช่น https://smartboss-ads-web.onrender.com');
const v7 = JSON.parse(fs.readFileSync(path.join(ROOT, 'workflows', 'smartboss-ads-agent-v7.json'), 'utf8'));
const fromV7 = name => { const n = v7.nodes.find(x => x.name === name); if (!n) throw new Error('v7 ไม่มี node ' + name); return JSON.parse(JSON.stringify(n.parameters)); };
const moduleCode = file => fs.readFileSync(path.join(HERE, 'code', file), 'utf8').replace(/^if \(typeof module[^\n]*\n?/m, '');
const NODE_NOTES = require('./code/node-notes.js'); // คำอธิบายภาษาคนของทุก node
const prompt = file => fs.readFileSync(path.join(HERE, 'prompts', file), 'utf8').trim();

const CFG = "$('Workflow Config').first().json";
const SB = { authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth' };
const SB_CRED = { credentials: { httpHeaderAuth: { name: 'Smartboss Ads API' } } };
// อ้าง credential ด้วยชื่อ: ถ้า n8n มี credential ชื่อนี้ (ชนิดตรงกัน) จะผูกให้ตอน import ไม่งั้นต้องเลือกเองทุก node
// ไม่ผูก = n8n ยิงไป Google โดยไม่มี token → 'Request is missing required authentication credential'
const GOOGLE_CRED_NAME = 'Google Service Account account', OPENAI_CRED_NAME = 'OpenAI account';
// n8n ห่อคำตอบ error ของ Meta เป็นข้อความ JSON ซ้อนใน error.error · แกะให้เหลือข้อความจริงกับรหัส
const META_ERROR = `const metaError = e => {
  let m = e && e.error !== undefined ? e.error : e;
  if (typeof m === 'string') { try { m = JSON.parse(m); } catch {} }
  m = m?.error || m;
  if (typeof m === 'string') return m;
  const code = [m?.code, m?.error_subcode].filter(Boolean).join('/');
  return (m?.message || m?.description || e?.message || JSON.stringify(m)) + (code ? ' (รหัส ' + code + ')' : '');
};`;
const IF = (id, left, op = 'true') => ({ conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 }, conditions: [{ id, leftValue: left, rightValue: true, operator: { type: 'boolean', operation: op, singleValue: true } }], combinator: 'and' }, options: {} });
const config = list => ({ assignments: { assignments: list.map(([name, value, type], i) => ({ id: 'cfg' + i, name, value, type })) }, includeOtherFields: true, options: {} });
const ADS_HEADERS = `={{ JSON.stringify(${CFG}.login_customer_id ? { 'login-customer-id': String(${CFG}.login_customer_id).replace(/-/g, '') } : {}) }}`;

function workflow(seed, name) {
  const nodes = [], connections = {};
  const id = n => crypto.createHash('md5').update(seed + ':' + n).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*/, '$1-$2-$3-$4-$5');
  const W = {
    id, nodes,
    node(n, type, typeVersion, position, parameters, extra = {}) {
      if (!extra.credentials && parameters && parameters.nodeCredentialType === 'googleApi') extra = { ...extra, credentials: { googleApi: { name: GOOGLE_CRED_NAME } } };
      if (!extra.credentials && type === '@n8n/n8n-nodes-langchain.lmChatOpenAi') extra = { ...extra, credentials: { openAiApi: { name: OPENAI_CRED_NAME } } };
      nodes.push({ id: id(n), name: n, type, typeVersion, position, parameters, ...extra }); return n;
    },
    link(from, to, output = 0, type = 'main') {
      const c = connections[from] = connections[from] || {};
      c[type] = c[type] || [];
      while (c[type].length <= output) c[type].push([]);
      c[type][output].push({ node: to, type, index: 0 });
    },
    chain(...names) { for (let i = 0; i < names.length - 1; i++) W.link(names[i], names[i + 1]); },
    sticky(n, position, width, height, color, content) { nodes.push({ id: id(n), name: n, type: 'n8n-nodes-base.stickyNote', typeVersion: 1, position, parameters: { content, width, height, color } }); },
    sb(n, pos, method, urlPath, body, extra = {}) {
      return W.node(n, 'n8n-nodes-base.httpRequest', 4.4, pos, { method, url: `={{ ${CFG}.smartboss_base_url }}/api/agent/ads/${urlPath}`, ...SB, ...(body ? { sendBody: true, specifyBody: 'json', jsonBody: body } : {}), options: {} }, { ...SB_CRED, ...extra });
    },
    done(file) {
      // คำอธิบายภาษาคนของทุก node: วางเป็น sticky note ใต้ node บนผัง (ตามสีกุญแจ: เขียว=ตั้งค่า น้ำเงิน=ดึงข้อมูล ม่วง=AI แดง=แก้ Google ส้ม=แจ้งข้อผิดพลาด)
      // คำอธิบายเทคนิคเดิมของ node (ถ้ามี) ยังอยู่ในช่อง Notes ของ node เหมือนเดิม
      const wk = seed.replace(/^wf21-/, '');
      const missing = [];
      const ZONE_COLOR = { w1: 5, w3: 6, w4: 3, w5: 2, w6: 5, w7: 5, w8: 6, w9: 6 };
      const noteFor = n => {
        if (/Config$/.test(n.name)) return 4;
        if (/AI|OpenAI|Analyst|Optimizer|Reviewer|Schema|Model/.test(n.name)) return 6;
        return ZONE_COLOR[wk] || 5;
      };
      const stickies = [];
      // หาที่วาง sticky ที่ไม่ทับ node หรือ sticky อื่น: ลองใต้ → บน → ขวา → ซ้าย (ไม่นับ sticky พื้นหลังโซน)
      const hits = (x, y, w, h, a) => a.x < x + w && x < a.x + a.w && a.y < y + h && y < a.y + a.h;
      const spotFor = (node, all, placed) => {
        const obstacles = [...all.filter(m => !m.type.includes('stickyNote')), ...all.filter(m => m.type.includes('stickyNote') && m.name.startsWith('Note ') && !m.name.startsWith('Note: ')).map(m => ({ position: m.position, parameters: m.parameters }))]
          .map(m => ({ x: m.position[0], y: m.position[1], w: m.type?.includes('stickyNote') ? m.parameters.width : 180, h: m.type?.includes('stickyNote') ? m.parameters.height : 100 }));
        for (const p of placed) obstacles.push({ x: p.position[0], y: p.position[1], w: p.parameters.width, h: p.parameters.height });
        const cand = [[0, 130], [0, -120], [220, 0], [-220, 0], [220, 130], [-220, 130], [220, -120], [-220, -120], [0, 250], [0, -240], [440, 0], [-440, 0]];
        for (const [dx, dy] of cand) {
          const x = node.position[0] - 10 + dx, y = node.position[1] + dy;
          if (!obstacles.some(o => hits(x, y, 210, 100, o))) return [x, y];
        }
        return [node.position[0] - 10, node.position[1] + 130];
      };
      for (const n of nodes) {
        if (n.type.includes('stickyNote')) continue;
        const plain = NODE_NOTES[wk + ':' + n.name] || NODE_NOTES[n.name];
        if (!plain) { missing.push(n.name); continue; }
        stickies.push({ id: id('note:' + n.name), name: 'Note: ' + n.name, type: 'n8n-nodes-base.stickyNote', typeVersion: 1,
          position: spotFor(n, nodes, stickies), parameters: { content: plain, width: 210, height: 100, color: noteFor(n) } });
      }
      nodes.push(...stickies);
      if (missing.length) throw new Error(name + ': node ยังไม่มีคำอธิบายใน code/node-notes.js → ' + missing.join(', '));
      const wf = { name, nodes, connections, active: false, settings: { executionOrder: 'v1', timezone: 'Asia/Bangkok' }, pinData: {}, meta: { templateCredsSetupCompleted: false }, tags: [] };
      fs.writeFileSync(path.join(file === 'w5-error.json' ? OUT_DIR : SEPARATE_DIR, file), JSON.stringify(wf, null, 2) + '\n');
      return wf;
    }
  };
  return W;
}

// ของจริงใช้แค่ 2 ไฟล์ใน workflows/ (ไฟล์หลัก + W5) · ไฟล์แยกทีละงานอยู่ใน workflows/separate/ ไว้ลองหรือซ่อมทีละงาน
const SEPARATE_DIR = path.join(OUT_DIR, 'separate');
fs.mkdirSync(SEPARATE_DIR, { recursive: true });
const built = {};

// =====================================================================
// W1 Sync — ไม่มี AI · อ่าน Google Ads อย่างเดียว (searchStream)
// =====================================================================
{
  const W = workflow('wf21-w1', 'Smartboss Ads 2.1 - W1 Sync');
  const CTX = "$('Run Context').first().json";
  W.node('Manual Run', 'n8n-nodes-base.manualTrigger', 1, [0, 200], {});
  W.node('Daily 06:00', 'n8n-nodes-base.scheduleTrigger', 1.2, [0, 400], { rule: { interval: [{ triggerAtHour: 6 }] } });
  W.node('Workflow Config', 'n8n-nodes-base.set', 3.4, [220, 300], config([
    ['smartboss_base_url', BASE_URL, 'string'],
    ['customer_id', '', 'string'],
    ['login_customer_id', '', 'string'],
    ['ads_api_version', 'v26', 'string'],
    ['sync_days', 35, 'number'],
    // ยอดรายวันระดับแคมเปญดึงย้อนยาวกว่า (เบามาก ~3 แถวต่อวัน) ให้กราฟแนวโน้มดูไตรมาสเทียบไตรมาสก่อนได้
    ['history_days', 180, 'number'],
    ['enable_sync', true, 'boolean']
  ]));
  W.node('Run Context', 'n8n-nodes-base.code', 2, [440, 300], { jsCode: `// ช่วงวันที่ (เวลาไทย นับถึงเมื่อวาน) · การเทียบ 30 วันต้องมีข้อมูลย้อนหลังอย่างน้อย 31 วัน
const cfg = ${CFG};
const customer_id = String(cfg.customer_id || '').replace(/-/g, '');
if (!/^\\d{10}$/.test(customer_id)) throw new Error('ใส่ customer_id 10 หลักใน Workflow Config ก่อน');
const days = Math.max(31, Number(cfg.sync_days) || 35);
const today = $now.setZone('Asia/Bangkok').startOf('day');
const hdays = Math.max(days, Number(cfg.history_days) || 180);
return [{ json: { customer_id, login_customer_id: String(cfg.login_customer_id || '').replace(/-/g, ''), changes_from: today.minus({ days: 28 }).toFormat('yyyy-MM-dd'), changes_to: today.plus({ days: 1 }).toFormat('yyyy-MM-dd'), history_from: today.minus({ days: hdays }).toFormat('yyyy-MM-dd'), sync_from: today.minus({ days }).toFormat('yyyy-MM-dd'), sync_to: today.minus({ days: 1 }).toFormat('yyyy-MM-dd'), started_at: $now.toISO() } }];` });
  W.node('Sync Enabled?', 'n8n-nodes-base.if', 2.2, [660, 300], IF('en', `={{ ${CFG}.enable_sync }}`));
  W.node('Sync Disabled', 'n8n-nodes-base.noOp', 1, [880, 500], {});
  W.link('Manual Run', 'Workflow Config'); W.link('Daily 06:00', 'Workflow Config');
  W.chain('Workflow Config', 'Run Context', 'Sync Enabled?');
  W.link('Sync Enabled?', 'Sync Disabled', 1);

  const gaql = (n, pos, query, once) => W.node(n, 'n8n-nodes-base.httpRequest', 4.4, pos, {
    method: 'POST',
    url: `=https://googleads.googleapis.com/{{ ${CFG}.ads_api_version }}/customers/{{ ${CTX}.customer_id }}/googleAds:searchStream`,
    authentication: 'predefinedCredentialType', nodeCredentialType: 'googleApi',
    sendHeaders: true, specifyHeaders: 'json', jsonHeaders: `={{ JSON.stringify(${CTX}.login_customer_id ? { 'login-customer-id': ${CTX}.login_customer_id } : {}) }}`,
    sendBody: true, specifyBody: 'json',
    jsonBody: `={{ JSON.stringify({ query: ${JSON.stringify(query.replace(/\s+/g, ' ').trim())}.replace('{CFROM}', ${CTX}.changes_from).replace('{CTO}', ${CTX}.changes_to).replace('{HFROM}', ${CTX}.history_from).replace('{FROM}', ${CTX}.sync_from).replace('{TO}', ${CTX}.sync_to) }) }}`, options: {}
  }, { alwaysOutputData: true, retryOnFail: true, maxTries: 3, waitBetweenTries: 3000, ...(once ? { executeOnce: true } : {}) });
  const HEAD = `const cid = ${CTX}.customer_id;
const res = $input.all().flatMap(i => Array.isArray(i.json.results) ? i.json.results : []);
const n = v => (v === undefined || v === null ? 0 : Number(v));
const nn = v => (v === undefined || v === null ? null : Number(v));
const s = v => (v === undefined || v === null ? null : String(v));`;
  const TAIL = `// ส่งครั้งละไม่เกิน 5,000 แถว (ข้อจำกัดของ API)
const out = [];
for (let i = 0; i < rows.length; i += 5000) out.push({ json: { customer_id: cid, rows: rows.slice(i, i + 5000) } });
return out.length ? out : [{ json: { customer_id: cid, rows: [] } }];`;
  const M = `impressions: n(r.metrics?.impressions), clicks: n(r.metrics?.clicks), cost_micros: n(r.metrics?.costMicros),
    conversions: n(r.metrics?.conversions), conversions_value: n(r.metrics?.conversionsValue)`;
  const mapper = (n, pos, rowExpr) => W.node(n, 'n8n-nodes-base.code', 2, pos, { jsCode: `${HEAD}\nconst rows = res.map(r => (${rowExpr}));\n${TAIL}` });
  const send = (n, pos, p) => W.sb(n, pos, 'POST', p, '={{ JSON.stringify($json) }}');
  const Y = 120;
  gaql('Fetch Account', [880, Y], 'SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone FROM customer');
  W.node('Map Account', 'n8n-nodes-base.code', 2, [1100, Y], { jsCode: `const r = $input.all().flatMap(i => i.json.results || [])[0];
if (!r) throw new Error('อ่านข้อมูลบัญชีจาก Google Ads ไม่ได้');
return [{ json: { accounts: [{ customer_id: String(r.customer.id), name: r.customer.descriptiveName || null, currency_code: r.customer.currencyCode || null, time_zone: r.customer.timeZone || null }] } }];` });
  send('Send Account', [1320, Y], 'accounts');
  gaql('Fetch Campaign Daily', [1540, Y], `SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, campaign.primary_status, campaign.bidding_strategy_type,
    campaign.campaign_budget, campaign_budget.amount_micros, campaign_budget.reference_count, campaign_budget.explicitly_shared,
    segments.date, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value,
    metrics.search_impression_share, metrics.search_budget_lost_impression_share, metrics.search_rank_lost_impression_share,
    metrics.top_impression_percentage, metrics.absolute_top_impression_percentage
    FROM campaign WHERE segments.date BETWEEN '{HFROM}' AND '{TO}'`, true);
  mapper('Map Campaign Rows', [1760, Y], `{
    campaign_id: s(r.campaign?.id), name: s(r.campaign?.name), status: s(r.campaign?.status), channel_type: s(r.campaign?.advertisingChannelType),
    primary_status: s(r.campaign?.primaryStatus), bidding_strategy_type: s(r.campaign?.biddingStrategyType),
    budget_resource: s(r.campaign?.campaignBudget), budget_reference_count: nn(r.campaignBudget?.referenceCount), budget_explicitly_shared: r.campaignBudget?.explicitlyShared === true,
    daily_budget_micros: nn(r.campaignBudget?.amountMicros), date: r.segments?.date,
    ${M},
    search_impr_share: nn(r.metrics?.searchImpressionShare), search_budget_lost_is: nn(r.metrics?.searchBudgetLostImpressionShare),
    search_rank_lost_is: nn(r.metrics?.searchRankLostImpressionShare), top_impr_pct: nn(r.metrics?.topImpressionPercentage),
    abs_top_impr_pct: nn(r.metrics?.absoluteTopImpressionPercentage)
  }`);
  send('Send Campaign Rows', [1980, Y], 'ingest/campaigns');
  gaql('Fetch Ad Group Daily', [2200, Y], `SELECT ad_group.id, ad_group.name, ad_group.status, campaign.id, segments.date,
    metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value,
    metrics.top_impression_percentage, metrics.absolute_top_impression_percentage
    FROM ad_group WHERE segments.date BETWEEN '{FROM}' AND '{TO}'`, true);
  mapper('Map Ad Group Rows', [2420, Y], `{
    ad_group_id: s(r.adGroup?.id), campaign_id: s(r.campaign?.id), name: s(r.adGroup?.name), status: s(r.adGroup?.status), date: r.segments?.date,
    ${M},
    top_impr_pct: nn(r.metrics?.topImpressionPercentage), abs_top_impr_pct: nn(r.metrics?.absoluteTopImpressionPercentage)
  }`);
  send('Send Ad Group Rows', [2640, Y], 'ingest/ad-groups');
  gaql('Fetch Keyword Daily', [2860, Y], `SELECT ad_group_criterion.criterion_id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, ad_group_criterion.status, ad_group_criterion.effective_cpc_bid_micros,
    ad_group.id, campaign.id, segments.date, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value
    FROM keyword_view WHERE segments.date BETWEEN '{FROM}' AND '{TO}' AND metrics.impressions > 0`, true);
  mapper('Map Keyword Rows', [3080, Y], `{
    criterion_id: s(r.adGroupCriterion?.criterionId), ad_group_id: s(r.adGroup?.id), campaign_id: s(r.campaign?.id),
    text: s(r.adGroupCriterion?.keyword?.text), match_type: s(r.adGroupCriterion?.keyword?.matchType), status: s(r.adGroupCriterion?.status), cpc_bid_micros: nn(r.adGroupCriterion?.effectiveCpcBidMicros), date: r.segments?.date,
    ${M}
  }`);
  send('Send Keyword Rows', [3300, Y], 'ingest/keywords');
  gaql('Fetch Search Terms Daily', [3520, Y], `SELECT search_term_view.search_term, ad_group.id, campaign.id, segments.date,
    metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value
    FROM search_term_view WHERE segments.date BETWEEN '{FROM}' AND '{TO}' AND metrics.impressions > 0`, true);
  mapper('Map Search Term Rows', [3740, Y], `{
    search_term: s(r.searchTermView?.searchTerm), ad_group_id: s(r.adGroup?.id), campaign_id: s(r.campaign?.id), date: r.segments?.date,
    ${M}
  }`);
  send('Send Search Term Rows', [3960, Y], 'ingest/search-terms');
  // โฆษณาแต่ละชิ้น (ระดับ ad) ให้ W3 เสนอหยุดโฆษณาที่ไม่ได้ผลได้ · ชื่อ = หัวข้อ 2 อันแรกของ Responsive Search Ad
  gaql('Fetch Ad Daily', [4180, Y], `SELECT ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.type, ad_group_ad.ad.final_urls, ad_group_ad.ad.responsive_search_ad.headlines, ad_group_ad.ad.responsive_search_ad.descriptions, ad_group_ad.ad_strength,
    ad_group_ad.status, ad_group.id, campaign.id, segments.date,
    metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value
    FROM ad_group_ad WHERE segments.date BETWEEN '{FROM}' AND '{TO}' AND metrics.impressions > 0`, true);
  mapper('Map Ad Rows', [4400, Y], `{
    ad_id: s(r.adGroupAd?.ad?.id), ad_group_id: s(r.adGroup?.id), campaign_id: s(r.campaign?.id),
    name: s(r.adGroupAd?.ad?.name) || (r.adGroupAd?.ad?.responsiveSearchAd?.headlines || []).slice(0, 2).map(h => h.text).join(' | ') || null,
    // ข้อความโฆษณาครบทุกอัน (Responsive Search Ad: headline ≤ 15, description ≤ 4) + คะแนนคุณภาพโฆษณาจาก Google · เก็บใน extra
    headlines: (r.adGroupAd?.ad?.responsiveSearchAd?.headlines || []).map(h => h.text).filter(Boolean),
    descriptions: (r.adGroupAd?.ad?.responsiveSearchAd?.descriptions || []).map(d => d.text).filter(Boolean),
    ad_strength: s(r.adGroupAd?.adStrength),
    ad_type: s(r.adGroupAd?.ad?.type), status: s(r.adGroupAd?.status), final_url: s((r.adGroupAd?.ad?.finalUrls || [])[0]), date: r.segments?.date,
    ${M}
  }`);
  send('Send Ad Rows', [4620, Y], 'ingest/ads');
  W.node('Summarize Sync', 'n8n-nodes-base.code', 2, [4840, Y], { jsCode: `const ctx = ${CTX};
const count = name => $(name).all().reduce((sum, i) => sum + (i.json.rows || []).length, 0);
const rows = ['Map Campaign Rows', 'Map Ad Group Rows', 'Map Keyword Rows', 'Map Search Term Rows', 'Map Ad Rows'].reduce((sum, n) => sum + count(n), 0);
return [{ json: { platform: 'google', customer_id: ctx.customer_id, from: ctx.sync_from, to: ctx.sync_to, status: 'success', rows_upserted: rows, duration_ms: Date.now() - Date.parse(ctx.started_at) } }];` }, { executeOnce: true });
  send('Complete Sync', [5060, Y], 'ingest/complete');
  // ประวัติการแก้ไข (change_event) อยู่ท้ายสุดหลังแจ้งว่า sync ครบ: ดึงไม่ได้ก็ไม่กระทบยอดโฆษณา
  // กติกาของ Google: ต้องกรองวันที่ภายใน 30 วันล่าสุด และต้องมี LIMIT ไม่เกิน 10,000
  gaql('Fetch Change History', [5280, Y], `SELECT change_event.resource_name, change_event.change_date_time, change_event.user_email, change_event.client_type, change_event.change_resource_type, change_event.change_resource_name,
    change_event.resource_change_operation, change_event.changed_fields, change_event.old_resource, change_event.new_resource, change_event.campaign, change_event.ad_group, campaign.name, ad_group.name
    FROM change_event WHERE change_event.change_date_time >= '{CFROM}' AND change_event.change_date_time <= '{CTO}' ORDER BY change_event.change_date_time DESC LIMIT 5000`, true);
  W.node('Map Change History', 'n8n-nodes-base.code', 2, [5500, Y], { jsCode: `// แปลงให้อ่านได้: ช่องไหน เปลี่ยนจากอะไร เป็นอะไร · เงินแปลงเป็นบาท
const cid = ${CTX}.customer_id;
const items = $input.all().map(i => i.json);
const err = items.map(j => j.error).find(Boolean);
if (err) return [{ json: { customer_id: cid, error: String(err.message || err.description || (typeof err === 'string' ? err : JSON.stringify(err))).slice(0, 300), rows: [] } }];
const camel = t => String(t || '').toLowerCase().replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
const last = v => (v ? String(v).split('/').pop().split('~').pop() : null);
const get = (o, p) => p.split('.').reduce((x, k) => (x === undefined || x === null ? undefined : x[k]), o);
const show = (f, v) => (v === undefined || v === null ? null : /Micros$/.test(f) ? Number(v) / 1e6 : typeof v === 'object' ? JSON.stringify(v).slice(0, 300) : v);
const rows = items.flatMap(j => (Array.isArray(j.results) ? j.results : [])).map(r => {
  const e = r.changeEvent || {}, key = camel(e.changeResourceType);
  const before = (e.oldResource || {})[key] || {}, after = (e.newResource || {})[key] || {};
  // REST ส่ง changedFields เป็นข้อความคั่นด้วย , (บาง client ส่งเป็น { paths }) · ชื่อช่องเป็นได้ทั้ง snake_case และ camelCase
  const paths = (typeof e.changedFields === 'string' ? e.changedFields.split(',') : (e.changedFields || {}).paths || []).map(p => p.trim().split('.').map(k => (k.includes('_') ? camel(k) : k)).join('.')).map(p => (p.startsWith(key + '.') ? p.slice(key.length + 1) : p)).filter(p => p && p !== 'resourceName');
  const changes = paths.map(field => ({ field, from: show(field, get(before, field)), to: show(field, get(after, field)) })).filter(c => c.from !== null || c.to !== null);
  const text = o => o.name || (o.keyword || {}).text || ((o.ad || {}).name) || null;
  return { event_id: e.resourceName, changed_at: e.changeDateTime, user_email: e.userEmail || null, client_type: e.clientType || null, resource_type: e.changeResourceType || null, operation: e.resourceChangeOperation || null,
    resource_name: e.changeResourceName || null, campaign_id: last(e.campaign) || (key === 'campaign' ? last(e.changeResourceName) : null), campaign_name: (r.campaign || {}).name || null,
    ad_group_id: last(e.adGroup), ad_group_name: (r.adGroup || {}).name || null, item_name: text(after) || text(before), changes: changes.slice(0, 20) };
}).filter(r => r.event_id && r.changed_at);
return [{ json: { customer_id: cid, rows } }];` });
  send('Send Change History', [5720, Y], 'ingest/google-changes');
  for (const n of W.nodes.filter(n => /Change History$/.test(n.name))) n.onError = 'continueRegularOutput';
  W.link('Sync Enabled?', 'Fetch Account', 0);
  W.chain('Fetch Account', 'Map Account', 'Send Account', 'Fetch Campaign Daily', 'Map Campaign Rows', 'Send Campaign Rows', 'Fetch Ad Group Daily', 'Map Ad Group Rows', 'Send Ad Group Rows',
    'Fetch Keyword Daily', 'Map Keyword Rows', 'Send Keyword Rows', 'Fetch Search Terms Daily', 'Map Search Term Rows', 'Send Search Term Rows', 'Fetch Ad Daily', 'Map Ad Rows', 'Send Ad Rows', 'Summarize Sync', 'Complete Sync', 'Fetch Change History', 'Map Change History', 'Send Change History');

  W.sticky('Note Config', [-40, -120], 680, 260, 4, `## ⚙️ ตั้งค่า W1 Sync
- **customer_id** เลขบัญชี 10 หลัก (ห้ามว่าง) · **login_customer_id** ใส่เมื่อเข้าผ่าน MCC
- **smartboss_base_url** = \`${BASE_URL}\` (เว็บ workflows 2.1 · n8n ที่ออกเน็ตต้องเป็น URL จริง เช่น Render)
- **sync_days** ย้อนหลังที่ดึง (ขั้นต่ำ 31 เพราะการเทียบใช้ 30 วัน + วันล่าสุด) · ดึงซ้ำได้ (upsert)
- **enable_sync** = false เพื่อหยุดงานนี้ (อย่าใช้ปิด node แทน)`);
  W.sticky('Note Sync Row', [860, -120], 5080, 220, 5, `## 🟦 W1 Sync: อ่าน Google Ads อย่างเดียว → เว็บ workflows 2.1 (Postgres) · ไม่มี AI · ไม่มี mutate
accounts → campaigns → ad-groups → keywords → search-terms → ads (โฆษณา) → **/ingest/complete** · พอเรียก complete เว็บจะเทียบวันล่าสุดกับค่าเฉลี่ย 7/14/30 วัน แล้วโพสต์แจ้งเตือนเข้าแชทเอง (ไม่ต้องมี workflow เปรียบเทียบแยก)
ท้ายแถว: **ประวัติการแก้ไข** 28 วันล่าสุด (ใครหยุด/ปรับอะไร เมื่อไหร่) → เว็บ แท็บ "ประวัติการแก้ไข" · ดึงไม่ได้ก็ไม่ทำให้ sync ล้ม
ถ้า Google ตอบ error workflow หยุดตรงนั้น → W5 Error ตั้ง sync failed และแจ้งแชท · credential: Google (googleApi) + Smartboss Ads API (Header Auth)`);
  built.w1 = W.done('w1-sync.json');
}

// =====================================================================
// วง AI ที่ W3 (Google) และ W8 (Meta) ใช้ร่วมกัน: Analyst → Optimizer → Reviewer → แก้ ≤ max_revisions รอบ → โค้ดตรวจกฎ + คะแนน
// ต่างกันแค่ prompt, ชนิดคำขอ และฟังก์ชันตรวจกฎ (checkFn)
// =====================================================================
const CODE_HEAD = file => `// โค้ดสร้างจาก workflows-2.1/code/${file} ด้วย workflows-2.1/build.js ห้ามแก้ตรงนี้ ให้แก้ที่ไฟล์ต้นทางแล้ว build ใหม่\n`;
const optimizerSchema = (types, refs, ids) => ({ type: 'object', properties: { proposals: { type: 'array', items: { type: 'object', properties: { type: { type: 'string', enum: types }, ...ids, plan_th: { type: 'string' }, reason_th: { type: 'string' }, references: { type: 'array', minItems: 1, items: { type: 'object', properties: { source: { type: 'string', enum: Object.keys(refs) } }, required: ['source'] } }, follow_up_th: { type: 'string' } }, required: ['type', 'campaign_id', 'plan_th', 'reason_th', 'references'] } } }, required: ['proposals'] });
function aiLoop(W, Y, { code, prompts, optSchema, checkFn }) {
  const ANALYST_SCHEMA = { type: 'object', properties: { summary_th: { type: 'string' }, findings: { type: 'array', items: { type: 'object', properties: { issue_th: { type: 'string' }, campaign_id: { type: 'string' }, evidence: { type: 'array', items: { type: 'object', properties: { metric: { type: 'string' }, value: { type: ['number', 'string'] } }, required: ['metric', 'value'] } } }, required: ['issue_th', 'campaign_id', 'evidence'] } } }, required: ['summary_th', 'findings'] };
  const REVIEW_SCHEMA = { type: 'object', properties: { reviews: { type: 'array', items: { type: 'object', properties: { index: { type: 'integer' }, pass: { type: 'boolean' }, score: { type: 'integer', minimum: 0, maximum: 100 }, comment_th: { type: 'string' } }, required: ['index', 'pass', 'score', 'comment_th'] } } }, required: ['reviews'] };
  const ai = (n, pos, text, schema, label) => {
    W.node(n, '@n8n/n8n-nodes-langchain.chainLlm', 1.9, pos, { promptType: 'define', text, hasOutputParser: true, batching: {} }, { retryOnFail: true, maxTries: 2, waitBetweenTries: 3000 });
    W.node(`OpenAI Model (${label})`, '@n8n/n8n-nodes-langchain.lmChatOpenAi', 1.3, [pos[0] - 60, pos[1] + 240], { model: { __rl: true, mode: 'id', value: AI_MODEL }, responsesApiEnabled: false, options: {} });
    W.node(`${label} JSON Schema`, '@n8n/n8n-nodes-langchain.outputParserStructured', 1.3, [pos[0] + 120, pos[1] + 240], { schemaType: 'manual', inputSchema: JSON.stringify(schema, null, 2), autoFix: false });
    W.link(`OpenAI Model (${label})`, n, 0, 'ai_languageModel'); W.link(`${label} JSON Schema`, n, 0, 'ai_outputParser');
  };
  ai('AI Analyst', [1320, Y], '=' + prompt(prompts.analyst) + '\n\nข้อมูล (JSON):\n{{ JSON.stringify($json.ai_input) }}', ANALYST_SCHEMA, 'Analyst');
  W.node('Build Optimizer Input', 'n8n-nodes-base.code', 2, [1640, Y], { jsCode: `// ส่งต่อข้อมูล + ผลวิเคราะห์ให้ Optimizer (รอบแรก ไม่มี feedback)
const a = $input.first().json.output;
if (!a || !Array.isArray(a.findings)) throw new Error('AI Analyst ตอบไม่ตรง schema (กฎเหล็กข้อ 5: ทิ้งรอบนี้)');
return [{ json: { ai_input: $('Build AI Input').first().json.ai_input, findings: a.findings, analyst_summary: a.summary_th || '', feedback: [], previous_proposals: [], round: 0 } }];` });
  ai('AI Optimizer', [1860, Y], '=' + prompt(prompts.optimizer) + '\n\nข้อมูล (JSON):\n{{ JSON.stringify($json.ai_input) }}\n\nผลวิเคราะห์ (findings):\n{{ JSON.stringify($json.findings) }}\n\nข้อเสนอรอบก่อน:\n{{ JSON.stringify($json.previous_proposals || []) }}\n\nfeedback จาก Reviewer:\n{{ JSON.stringify($json.feedback || []) }}', optSchema, 'Optimizer');
  ai('AI Reviewer', [2180, Y], '=' + prompt('reviewer.md') + "\n\nข้อมูล (JSON):\n{{ JSON.stringify($('Build AI Input').first().json.ai_input) }}\n\nproposals:\n{{ JSON.stringify($json.output.proposals || []) }}", REVIEW_SCHEMA, 'Reviewer');
  W.node('Collect Review', 'n8n-nodes-base.code', 2, [2500, Y], { jsCode: `// รอบที่เท่าไร = จำนวนครั้งที่ node นี้รัน ($runIndex) · ข้อเสนอของรอบเดียวกันอยู่ที่ AI Optimizer run เดียวกัน
const round = $runIndex;
const opt = $('AI Optimizer').first(0, round).json.output;
const rev = $input.first().json.output;
if (!opt || !Array.isArray(opt.proposals) || !rev || !Array.isArray(rev.reviews)) throw new Error('AI Optimizer / Reviewer ตอบไม่ตรง schema (กฎเหล็กข้อ 5: ทิ้งรอบนี้)');
const failed = opt.proposals.map((p, i) => ({ index: i, proposal: p, review: rev.reviews.find(r => Number(r.index) === i) || null })).filter(x => !x.review || x.review.pass !== true);
const max = Number(${CFG}.max_revisions ?? 2);
return [{ json: { round, max_revisions: max, proposals: opt.proposals, reviews: rev.reviews, failed, revise: failed.length > 0 && round < max, max_revisions_reached: failed.length > 0 && round >= max } }];` });
  W.node('Revise?', 'n8n-nodes-base.if', 2.2, [2720, Y], IF('rv', '={{ $json.revise }}'));
  W.node('Prepare Revision', 'n8n-nodes-base.code', 2, [2720, Y - 260], { jsCode: `// ส่งข้อที่ Reviewer ไม่ผ่านกลับไปให้ Optimizer แก้ (หรือตัดทิ้ง)
const c = $input.first().json;
const b = $('Build Optimizer Input').first().json;
return [{ json: { ai_input: b.ai_input, findings: b.findings, analyst_summary: b.analyst_summary, previous_proposals: c.proposals, feedback: c.failed.map(f => ({ index: f.index, comment: f.review ? f.review.comment_th : 'Reviewer ไม่ได้ตรวจข้อนี้' })), round: c.round + 1 } }];` });
  W.node('Check Proposals', 'n8n-nodes-base.code', 2, [2940, Y], { jsCode: `${code}
// ไม่ใช้ AI: ตรวจชนิด/ไอดี/เพดาน ±30%/ตัวเลขในเหตุผล แล้วคิดคะแนน → ⭐ แนะนำ / การ์ดปกติ / ไม่ส่ง
const cfg = ${CFG};
const c = $input.first().json;
const r = ${checkFn}($('Build AI Input').first().json, c.proposals, c.reviews, { star_score: cfg.star_score, min_score: cfg.min_score, max_change_pct: cfg.max_change_pct, min_clicks: cfg.min_clicks, max_cards: cfg.max_cards });
const reviewer_failed = (c.failed || []).map(f => ({ index: f.index, type: f.proposal?.type || null, campaign_id: f.proposal?.campaign_id || null, comment: f.review ? f.review.comment_th : 'Reviewer ไม่ได้ตรวจข้อนี้' }));
return [{ json: { ...r, rounds: c.round + 1, max_revisions: c.max_revisions ?? Number(cfg.max_revisions ?? 2), max_revisions_reached: !!c.max_revisions_reached, reviewer_failed, analyst_summary: $('Build Optimizer Input').first().json.analyst_summary } }];` });
  W.chain('Enough Data?', 'AI Analyst', 'Build Optimizer Input', 'AI Optimizer', 'AI Reviewer', 'Collect Review', 'Revise?');
  W.link('Revise?', 'Prepare Revision', 0); W.link('Prepare Revision', 'AI Optimizer');
  W.link('Revise?', 'Check Proposals', 1);

}

// =====================================================================
// W3 Weekly AI — มี AI แต่เขียน Google Ads ไม่ได้ (validateOnly เท่านั้น) · ทุกข้อเสนอต้องกดอนุมัติ
// =====================================================================
{
  const W = workflow('wf21-w3', 'Smartboss Ads 2.1 - W3 Weekly AI');
  const code = moduleCode('w3-proposals.js');
  const HEAD = CODE_HEAD('w3-proposals.js');
  const G = require('./code/w3-proposals.js'), str = { type: 'string' };
  const OPT_SCHEMA = optimizerSchema(G.ALLOWED_TYPES, G.REF_SOURCES, { campaign_id: str, ad_group_id: str, criterion_id: str, ad_id: str, keywords: { type: 'array', items: str }, proposed_amount: { type: 'number' }, proposed_bid: { type: 'number' } });
  const Y = 300;
  W.node('Manual Run', 'n8n-nodes-base.manualTrigger', 1, [0, 200], {});
  W.node('Weekly Monday 08:00', 'n8n-nodes-base.scheduleTrigger', 1.2, [0, 400], { rule: { interval: [{ field: 'weeks', weeksInterval: 1, triggerAtDay: [1], triggerAtHour: 8 }] } });
  W.node('Workflow Config', 'n8n-nodes-base.set', 3.4, [220, Y], config([
    ['smartboss_base_url', BASE_URL, 'string'],
    ['customer_id', '', 'string'],
    ['login_customer_id', '', 'string'],
    ['ads_api_version', 'v26', 'string'],
    // 30 วันเต็ม ถึงเมื่อวาน (วันนี้ยังไม่จบ ข้อมูลไม่ครบ จึงไม่นับ)
    ['analysis_days', 30, 'number'],
    ['enable_ai', true, 'boolean'],
    ['max_revisions', 2, 'number'],
    ['star_score', 80, 'number'],
    ['min_score', 50, 'number'],
    ['max_change_pct', 30, 'number'],
    ['min_clicks', 30, 'number'],
    ['max_cards', 10, 'number'],
    // simulate = ไม่เรียก Google :mutate เลย (บัญชีมีสิทธิ์อ่านอย่างเดียว) · google = ให้ Google ตรวจ validateOnly จริง
    ['google_write_mode', 'simulate', 'string']
  ]));
  W.node('Get Report', 'n8n-nodes-base.httpRequest', 4.4, [440, Y], {
    method: 'GET', url: `={{ ${CFG}.smartboss_base_url }}/api/agent/ads/report?customer_id={{ String(${CFG}.customer_id).replace(/-/g, '') }}&from={{ $now.setZone('Asia/Bangkok').minus({ days: ${CFG}.analysis_days }).toFormat('yyyy-MM-dd') }}&to={{ $now.setZone('Asia/Bangkok').minus({ days: 1 }).toFormat('yyyy-MM-dd') }}&compare=previous`, ...SB, options: {}
  }, SB_CRED);
  W.node('Get Compare', 'n8n-nodes-base.httpRequest', 4.4, [660, Y], {
    method: 'GET', url: `={{ ${CFG}.smartboss_base_url }}/api/agent/ads/compare?platform=google&customer_id={{ String(${CFG}.customer_id).replace(/-/g, '') }}`, ...SB, options: {}
  }, SB_CRED);
  W.node('Build AI Input', 'n8n-nodes-base.code', 2, [880, Y], { jsCode: `${HEAD}${code}
const cfg = ${CFG};
if (!/^\\d{10}$/.test(String(cfg.customer_id || '').replace(/-/g, ''))) throw new Error('ใส่ customer_id 10 หลักใน Workflow Config ก่อน');
const out = buildAiInput($('Get Report').first().json, $('Get Compare').first().json, { max_change_pct: cfg.max_change_pct });
out.customer_id = String(cfg.customer_id).replace(/-/g, '');
if (cfg.enable_ai === false || String(cfg.enable_ai) === 'false') out.skip_reason = 'ปิด AI ไว้ใน Workflow Config (enable_ai = false)';
return [{ json: out }];` });
  W.node('Enough Data?', 'n8n-nodes-base.if', 2.2, [1100, Y], IF('go', '={{ !$json.skip_reason }}'));
  W.sb('Post Skip Message', [1320, Y + 520], 'POST', 'messages', `={{ JSON.stringify({ text: '🤖 AI รายสัปดาห์ไม่ได้ทำงาน: ' + $json.skip_reason }) }}`);
  W.chain('Workflow Config', 'Get Report', 'Get Compare', 'Build AI Input', 'Enough Data?');
  W.link('Manual Run', 'Workflow Config'); W.link('Weekly Monday 08:00', 'Workflow Config');
  W.link('Enough Data?', 'Post Skip Message', 1);

  aiLoop(W, Y, { code: HEAD + code, prompts: { analyst: 'analyst.md', optimizer: 'optimizer.md' }, optSchema: OPT_SCHEMA, checkFn: 'checkProposals' });

  // การ์ด (แถวบน: รันก่อนสรุป เพราะ executionOrder v1 ไล่จากบนลงล่าง)
  const C2 = Y - 20;
  W.node('Split Cards', 'n8n-nodes-base.splitOut', 1, [3160, C2], { fieldToSplitOut: 'cards', options: {} });
  W.node('Simulate Google Write?', 'n8n-nodes-base.if', 2.2, [3380, C2], IF('sim', `={{ ${CFG}.google_write_mode !== 'google' }}`), { notes: 'google_write_mode = simulate → ข้ามการตรวจกับ Google (สิทธิ์อ่านอย่างเดียว)' });
  W.node('Simulate Validate', 'n8n-nodes-base.code', 2, [3600, C2 - 220], { mode: 'runOnceForEachItem', jsCode: `// 🧪 จำลอง: ไม่ได้ส่งอะไรไป Google · การ์ดจะติดป้ายว่ายังไม่ได้ตรวจกับ Google
// ต่อยอด: ได้สิทธิ์เขียนแล้วตั้ง google_write_mode = google ใน Workflow Config แล้ว node นี้จะไม่ทำงาน
return { json: { simulated: true } };` });
  W.node('Validate With Google', 'n8n-nodes-base.httpRequest', 4.4, [3600, C2], {
    method: 'POST',
    url: `=https://googleads.googleapis.com/{{ ${CFG}.ads_api_version }}/customers/{{ $json.customer_id }}/{{ $json.validate.collection }}:mutate`,
    authentication: 'predefinedCredentialType', nodeCredentialType: 'googleApi',
    sendHeaders: true, specifyHeaders: 'json', jsonHeaders: ADS_HEADERS,
    sendBody: true, specifyBody: 'json',
    // validateOnly: true ตายตัวที่นี่ (ไม่อ่านจากข้อมูล) → node นี้แก้ Google Ads ไม่ได้
    jsonBody: '={{ JSON.stringify({ operations: $json.validate.operations, partialFailure: false, validateOnly: true }) }}', options: {}
  }, { onError: 'continueErrorOutput', notes: 'validateOnly: true ตายตัว ให้ Google ตรวจคำสั่งก่อนส่งการ์ด ไม่เปลี่ยนค่าใดๆ' });
  W.sb('Create Approval Card', [3820, C2 - 100], 'POST', 'proposals', "={{ JSON.stringify((({ validate, ...card }) => ({ ...card, validated_by_google: !$json.simulated, simulated: !!$json.simulated, evidence: $json.simulated ? [...(card.evidence || []), { label: '🧪 จำลอง', value: 'ยังไม่ได้ให้ Google ตรวจคำสั่ง (google_write_mode = simulate)' }] : card.evidence }))($('Split Cards').item.json)) }}", { onError: 'continueRegularOutput' });
  W.node('Note Google Rejected', 'n8n-nodes-base.code', 2, [3820, C2 + 100], { mode: 'runOnceForEachItem', jsCode: `// Google ตรวจคำสั่งไม่ผ่าน → ไม่ส่งการ์ด (เก็บไว้ใส่บทสรุป)
const card = $('Split Cards').item.json;
const e = $json.error || $json;
return { json: { type: card.type, campaign_name: card.campaign_name, target_name: card.target_name || null, error: String(e.message || e.description || JSON.stringify(e)).slice(0, 300) } };` });
  W.link('Check Proposals', 'Split Cards');
  W.link('Split Cards', 'Simulate Google Write?');
  W.link('Simulate Google Write?', 'Simulate Validate', 0); W.link('Simulate Google Write?', 'Validate With Google', 1);
  W.link('Simulate Validate', 'Create Approval Card');
  W.link('Validate With Google', 'Create Approval Card', 0); W.link('Validate With Google', 'Note Google Rejected', 1);

  // สรุป + แจ้งเตือนเมื่อแก้ครบ max_revisions แล้วยังไม่ผ่าน (แถวล่าง)
  const S2 = Y + 260;
  W.node('Build Summary', 'n8n-nodes-base.code', 2, [3160, S2], { jsCode: `// บทสรุปรายสัปดาห์: ส่งการ์ดกี่ใบ, ไม่ส่ง (คะแนนต่ำ), ถูกตีกลับ (ผิดกฎ / Google ไม่ผ่าน)
const r = $input.first().json;
const ran = n => { try { return $(n).isExecuted ? $(n).all().map(i => i.json) : []; } catch (e) { return []; } };
const created = ran('Create Approval Card').filter(x => x.ok);
const simulated = ran('Simulate Validate').length;
const google = ran('Note Google Rejected');
const unplaced = ($('Build AI Input').first().json.ai_input?.unplaced_terms) || [];
const line = c => \`• \${c.type} \${c.campaign_name || ''}\${c.target_name ? ' / ' + c.target_name : ''} (คะแนน \${c.score})\`;
const maxWarn = r.max_revisions_reached
  ? \`⚠️ แก้ครบ \${r.max_revisions} รอบแล้วยังไม่ผ่าน Reviewer \${(r.reviewer_failed || []).length} ข้อ (หยุดส่งกลับแก้ต่อ)\\n\` + (r.reviewer_failed || []).map(f => \`• \${f.type || '?'} (\${f.campaign_id || '-'}): \${f.comment}\`).join('\\n')
  : null;
const body = [
  r.analyst_summary ? 'ภาพรวม: ' + r.analyst_summary : null,
  \`ส่งการ์ดขออนุมัติ \${created.length} ใบ (⭐ \${r.cards.filter(c => c.tier === 'star').length})\`,
  simulated ? \`🧪 โหมดจำลอง: \${simulated} ข้อยังไม่ได้ให้ Google ตรวจคำสั่ง (บัญชีมีสิทธิ์อ่านอย่างเดียว)\` : null,
  r.discarded.length ? \`ไม่ส่ง (คะแนนต่ำ/เกินจำนวน) \${r.discarded.length} ข้อ\\n\` + r.discarded.map(line).join('\\n') : null,
  r.rejected.length ? \`ตีกลับเพราะผิดกฎ \${r.rejected.length} ข้อ\\n\` + r.rejected.map(x => \`• \${x.type || '?'}: \${x.reason}\`).join('\\n') : null,
  google.length ? \`Google ตรวจคำสั่งไม่ผ่าน \${google.length} ข้อ\\n\` + google.map(g => \`• \${g.type} \${g.campaign_name || ''}: \${g.error}\`).join('\\n') : null,
  unplaced.length ? \`คำค้นที่ได้ลูกค้าดีแต่ยังไม่มีกลุ่มโฆษณาที่ธีมตรง \${unplaced.length} คำ (ระบบไม่เสนอ ควรพิจารณาสร้างกลุ่มใหม่)\\n\` + unplaced.map(t => \`• \${t.search_term} · ลูกค้า \${t.conversions} ราย · ตกรายละ ฿\${t.cpa}\`).join('\\n') : null,
  maxWarn,
  \`AI ทำ \${r.rounds} รอบ (รวมรอบแก้\${r.max_revisions_reached ? ' · ครบเพดานแล้ว' : ''})\`
].filter(Boolean).join('\\n\\n');
const cid = $('Build AI Input').first().json.customer_id;
const p = $('Get Report').first().json.period || {};
return [{ json: { platform: 'google', customer_id: cid, period_from: p.from, period_to: p.to, title: '🤖 สรุป AI รายสัปดาห์', body, notify: true, highlights: r.cards.map(c => c.reason).slice(0, 5) } }];` });
  W.sb('Post Weekly Summary', [3380, S2], 'POST', 'summaries', '={{ JSON.stringify($json) }}');
  W.node('Max Revisions Reached?', 'n8n-nodes-base.if', 2.2, [3160, S2 + 240], IF('mr', '={{ !!$json.max_revisions_reached }}'));
  W.sb('Post Max Revisions Alert', [3380, S2 + 240], 'POST', 'messages', "={{ JSON.stringify({ text: ('⚠️ AI แก้ข้อเสนอครบ ' + $json.max_revisions + ' รอบแล้ว แต่ยังไม่ผ่าน Reviewer ' + ($json.reviewer_failed || []).length + ' ข้อ (หยุดส่งกลับแก้ต่อ)\\n' + ($json.reviewer_failed || []).map(f => '• ' + (f.type || '?') + ' (' + (f.campaign_id || '-') + '): ' + f.comment).join('\\n')).slice(0, 3900) }) }}");
  W.link('Check Proposals', 'Build Summary');
  W.link('Build Summary', 'Post Weekly Summary');
  W.link('Check Proposals', 'Max Revisions Reached?');
  W.link('Max Revisions Reached?', 'Post Max Revisions Alert', 0);

  W.sticky('Note Config', [-40, -60], 660, 300, 4, `## ⚙️ ตั้งค่า W3 Weekly AI
- **customer_id** / **login_customer_id** เหมือน W1
- **max_revisions** รอบที่ Reviewer ส่งกลับให้แก้ได้ (2)
- **star_score** ≥ 80 = การ์ด ⭐ แนะนำ · **min_score** < 50 = ไม่ส่งการ์ด (บันทึกในบทสรุป)
- **max_change_pct** งบเปลี่ยนได้ไม่เกิน ±30% · **min_clicks** ข้อมูลน้อยกว่านี้หัก 30 คะแนน · **max_cards** ต่อรอบ
- **enable_ai** = false เพื่อหยุดงานนี้ · ผูก credential OpenAI ที่ node OpenAI Model ทั้ง 3 ตัว`);
  W.sticky('Note AI Zone', [1260, -60], 1440, 700, 6, `## 🟪 AI 3 ตัว (อ่านอย่างเดียว ไม่มี tool)
1. **AI Analyst** หาปัญหา/โอกาสจากข้อมูล 30 วัน (ถึงเมื่อวาน) + แนวโน้ม 7/14/30 วัน
2. **AI Optimizer** เสนอการปรับ (งบ ±30%, หยุดคีย์เวิร์ด, คำเชิงลบจากคำค้นจริง)
3. **AI Reviewer** ตรวจทีละข้อ ให้ผ่าน/ไม่ผ่าน + คะแนน 0–100 · ไม่ผ่าน → **Prepare Revision** ส่งกลับไปแก้ ≤ max_revisions รอบ
ตอบไม่ตรง schema → workflow หยุด (W5 แจ้งแชท) ไม่เดา`);
  W.sticky('Note Simulate W3', [3340, -560], 720, 300, 2, `## 🧪 โหมดจำลอง (google_write_mode)
ตอนนี้ service account มี**สิทธิ์อ่านอย่างเดียว** เขียน Google Ads ไม่ได้ (แม้ validateOnly จะได้ 403 ACTION_NOT_PERMITTED)
- \`simulate\` (ค่าเริ่มต้น) = ข้าม node ที่เขียน Google ทั้งหมด ผลติดป้าย 🧪 ในเว็บ/แชท
- \`google\` = ใช้ Google จริง → ต้องได้สิทธิ์ Standard ขึ้นไปใน Google Ads (Admin → Access and security) ก่อน
ต่อยอด: ได้สิทธิ์เขียนแล้ว เปลี่ยนค่านี้เป็น \`google\` ใน build.js แล้ว build ใหม่ (หรือแก้ใน Workflow Config)`);
  W.sticky('Note Check', [2880, -100], 1180, 740, 3, `## 🟥 ไม่มี AI: ตรวจกฎ + ให้ Google ตรวจ → การ์ด (ไม่แก้ Ads)
**Check Proposals** (โค้ด \`code/w3-proposals.js\`): ค่าเดิมดึงจากข้อมูลจริงเสมอ · ไอดีต้องมีในข้อมูล · งบ ≤ ±30% · คำเชิงลบต้องเป็นคำค้นจริง · ตัวเลขในเหตุผลต้องอยู่ในข้อมูล
คะแนน = Reviewer − 30 (ข้อมูลน้อย) − 20 (เปลี่ยน > 20%) → ≥ 80 ⭐ · 50–79 การ์ดปกติ · < 50 ไม่ส่ง
**Validate With Google** ส่ง \`validateOnly: true\` ตายตัว · ผ่านแล้วค่อยสร้างการ์ด (โหมดจำลอง → **Simulate Validate** แทน) · **ทุกการ์ดต้องกดอนุมัติ** แล้ว W4 เป็นคนแก้`);
  built.w3 = W.done('w3-weekly-ai.json');
}

// =====================================================================
// W4 Execute — ไม่มี AI · จุดเดียวที่เขียน Google Ads (Mutate Google Ads)
// =====================================================================
{
  const W = workflow('wf21-w4', 'Smartboss Ads 2.1 - W4 Execute');
  const Y = 300;
  W.node('Smartboss Webhook', 'n8n-nodes-base.webhook', 2.1, [-680, Y], { httpMethod: 'POST', path: WEBHOOK_PATH, options: { rawBody: true } }, { webhookId: W.id('webhook') });
  // ตรวจลายเซ็นโดยไม่ใช้ require('crypto') หรือ $env: n8n บางเครื่องปิดทั้งสองอย่าง · secret อยู่ใน credential ของ node Crypto
  W.node('Read Signed Message', 'n8n-nodes-base.code', 2, [-460, Y], { jsCode: `// ลายเซ็นคิดจาก "<timestamp>.<body ตามที่ส่งมาจริง>"
const item = $input.first();
const h = item.json.headers || {};
const raw = item.binary && item.binary.data
  ? (await this.helpers.getBinaryDataBuffer(0, 'data')).toString('utf8')
  : JSON.stringify(item.json.body);
const timestamp = String(h['x-smartboss-timestamp'] || '');
return [{ json: { raw, timestamp, signature: String(h['x-smartboss-signature'] || ''), signed_text: timestamp + '.' + raw } }];` });
  W.node('Compute Signature', 'n8n-nodes-base.crypto', 2, [-240, Y], { action: 'hmac', binaryData: false, type: 'SHA256', value: '={{ $json.signed_text }}', dataPropertyName: 'expected', encoding: 'hex' },
    { credentials: { crypto: { name: 'Smartboss Webhook Secret' } }, notes: 'Hmac Secret ต้องเป็นค่าเดียวกับ SMARTBOSS_WEBHOOK_SECRET ของเว็บ · ไม่ใส่ = node นี้หยุด ไม่ทำต่อ' });
  W.node('Verify Signature', 'n8n-nodes-base.code', 2, [220, Y], { jsCode: `const m = $input.first().json;
const got = String(m.signature || ''), want = 'sha256=' + String(m.expected || '');
if (!/^sha256=[0-9a-f]{64}$/.test(want)) throw new Error('คำนวณลายเซ็นไม่ได้ ให้เช็ก credential ของ Compute Signature');
// เทียบครบทุกตัวอักษรเสมอ ไม่หยุดกลางทาง (กันการเดาลายเซ็นจากเวลาที่ใช้)
let diff = got.length ^ want.length;
for (let i = 0; i < want.length; i++) diff |= (got.charCodeAt(i) || 0) ^ want.charCodeAt(i);
if (diff !== 0) throw new Error('ลายเซ็น webhook ไม่ถูกต้อง ให้เช็กว่า Hmac Secret ตรงกับ SMARTBOSS_WEBHOOK_SECRET ของเว็บ');
if (!(Math.abs(Date.now() / 1000 - Number(m.timestamp || NaN)) <= 300)) throw new Error('webhook เก่าเกิน 5 นาที');
const body = JSON.parse(m.raw);
return [{ json: { event: body.event, org_id: body.org_id, data: body.data || {} } }];` }, { notes: 'เทียบลายเซ็นที่คำนวณได้กับที่ส่งมา · เก่าเกิน 5 นาทีไม่รับ' });
  W.node('Workflow Config', 'n8n-nodes-base.set', 3.4, [440, Y], config([
    ['smartboss_base_url', BASE_URL, 'string'],
    ['login_customer_id', '', 'string'],
    ['ads_api_version', 'v26', 'string'],
    ['kill_switch', false, 'boolean'],
    // simulate = ไม่เรียก Mutate Google Ads เลย (อ่านค่าจริงได้ปกติ) · google = ใช้ execute_mode ด้านล่าง
    ['google_write_mode', 'simulate', 'string'],
    ['execute_mode', 'validate_only', 'string'],
    ['allowed_customer_ids', '', 'string'],
    ['max_budget_change_pct', 30, 'number'],
    ['negative_match_type', 'EXACT', 'string'],
    ['guard_auto_apply', false, 'boolean'],
    // Meta: simulate = ไม่ส่งคำสั่งแก้เลย · validate_only = ให้ Meta ตรวจคำสั่งแต่ไม่แก้ · live = แก้จริง · สองแบบหลังทำเฉพาะบัญชีใน meta_allowed_account_ids
    ['meta_write_mode', 'simulate', 'string'],
    ['meta_allowed_account_ids', '', 'string'],
    ['meta_api_version', 'v27.0', 'string'],
    ['meta_currency_offset', 100, 'number']
  ]));
  W.node('Approved Event?', 'n8n-nodes-base.if', 2.2, [660, Y], { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 }, conditions: [{ id: 'ev', leftValue: '={{ $json.event }}', rightValue: 'proposal.approved', operator: { type: 'string', operation: 'equals' } }], combinator: 'and' }, options: {} });
  W.node('Other Event', 'n8n-nodes-base.noOp', 1, [880, Y + 300], {}, { notes: 'proposal.rejected / bot.message / ping: เว็บอัปเดตสถานะเองแล้ว ไม่ต้องทำอะไร' });
  W.node('Kill Switch Off?', 'n8n-nodes-base.if', 2.2, [880, Y], IF('ks', `={{ ${CFG}.kill_switch }}`, 'false'));
  W.sb('Post Kill Switch Notice', [1100, Y + 300], 'POST', 'messages', "={{ JSON.stringify({ text: '⛔ ระบบปิดการแก้โฆษณาชั่วคราว (kill_switch) คำขอ ' + ($('Workflow Config').first().json.data.code || $('Workflow Config').first().json.data.id) + ' ยังอนุมัติค้างไว้ ไม่มีอะไรเปลี่ยน' }) }}");
  W.sb('Claim Proposal', [1100, Y], 'POST', `proposals/{{ ${CFG}.data.id }}/claim`, null, { onError: 'continueErrorOutput' });
  W.node('Claim Refused', 'n8n-nodes-base.noOp', 1, [1320, Y + 300], {}, { notes: 'claim ไม่สำเร็จ (มีคนจองแล้ว / หมดอายุ / ยังไม่อนุมัติ) → ไม่แตะ Google Ads' });
  const prep = fromV7('Prepare Approved Change');
  prep.assignments.assignments = prep.assignments.assignments.filter(a => !/^v[56]_/.test(a.id));
  const conf = prep.assignments.assignments.find(a => a.name === 'confidence');
  conf.value = '={{ Number($json.proposal.score ?? 0) }}';
  W.node('Prepare Approved Change', 'n8n-nodes-base.set', 3.4, [1320, Y], prep);
  // 2.1: เพิ่มระดับกลุ่มโฆษณา / โฆษณา และให้หยุดแคมเปญได้เมื่อคนกดอนุมัติ (v7 ให้เฉพาะ Budget Guard)
  const patchCode = (params, pairs) => { for (const [a, b] of pairs) { if (params.jsCode.split(a).length !== 2) throw new Error('W4 patch: ' + a.slice(0, 60)); params.jsCode = params.jsCode.replace(a, () => b); } return params; };
  W.node('Build Read Request', 'n8n-nodes-base.code', 2, [1540, Y], patchCode(fromV7('Build Read Request'), [
    ["'SELECT campaign.id, campaign.campaign_budget,", "'SELECT campaign.id, campaign.status, campaign.campaign_budget,"],
    ["  if (j.source !== 'auto' || j.decided_by !== 'Budget Guard') throw new Error('pause_campaign ใช้ได้เฉพาะ Budget Guard');",
     "  if (j.source === 'auto' && j.decided_by !== 'Budget Guard') throw new Error('pause_campaign อัตโนมัติใช้ได้เฉพาะ Budget Guard');"],
    ["} else if (type === 'add_negative_keywords') {", `} else if (type === 'pause_ad_group') {
  if (!isId(j.ad_group_id)) throw new Error('ad_group_id ไม่ถูกต้อง');
  read_query = "SELECT campaign.id, ad_group.id, ad_group.status FROM ad_group WHERE campaign.id = " + j.campaign_id + " AND ad_group.status != 'REMOVED'";
} else if (type === 'add_keywords') {
  if (!isId(j.ad_group_id)) throw new Error('ad_group_id ไม่ถูกต้อง');
  read_query = "SELECT ad_group.id, ad_group_criterion.criterion_id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, ad_group_criterion.status FROM ad_group_criterion WHERE ad_group.id = " + j.ad_group_id + " AND ad_group_criterion.type = 'KEYWORD' AND ad_group_criterion.negative = FALSE AND ad_group_criterion.status != 'REMOVED'";
} else if (type === 'pause_ad') {
  if (!isId(j.ad_group_id) || !isId(j.criterion_id)) throw new Error('ad_group_id / ad id ไม่ถูกต้อง');
  read_query = "SELECT ad_group.id, ad_group_ad.ad.id, ad_group_ad.status FROM ad_group_ad WHERE ad_group.id = " + j.ad_group_id + " AND ad_group_ad.status != 'REMOVED'";
} else if (type === 'add_negative_keywords') {`]
  ]));
  const read = fromV7('Read Current Value'); read.jsonHeaders = ADS_HEADERS;
  W.node('Read Current Value', 'n8n-nodes-base.httpRequest', 4.4, [1760, Y], read, { onError: 'continueRegularOutput', retryOnFail: true, maxTries: 3, waitBetweenTries: 2000 });
  W.node('Check Current Value', 'n8n-nodes-base.code', 2, [1980, Y], patchCode(fromV7('Check Current Value'), [
    // แคมเปญอาจถูกหยุดหลังเสนอ: ปรับงบไปก็ไม่มีผล และจะกลับมาใช้งบใหม่ตอนเปิดโดยไม่มีใครรู้
    ["  resource_name = rows[0]?.campaign?.campaignBudget ?? '';", "  if (rows.length && rows[0].campaign?.status !== 'ENABLED') { matches = false; stale_error = 'แคมเปญนี้ไม่ได้เปิดอยู่แล้ว (สถานะ ' + (rows[0].campaign?.status || 'ไม่ทราบ') + ') จึงไม่ปรับงบ'; }\n  resource_name = rows[0]?.campaign?.campaignBudget ?? '';"],
    ["  else if (cfg.guard_auto_apply !== true) stale_error = 'guard_auto_apply ปิดอยู่';", "  else if (req.source === 'auto' && cfg.guard_auto_apply !== true) stale_error = 'guard_auto_apply ปิดอยู่';"],
    ["} else if (type === 'add_negative_keywords') {", `} else if (type === 'pause_ad_group') {
  // ต้องเหลือกลุ่มอื่นที่เปิดอยู่ในแคมเปญ
  const row = rows.find((r) => String(r.adGroup?.id) === String(req.ad_group_id));
  const enabledCount = rows.filter((r) => r.adGroup?.status === 'ENABLED').length;
  current_value = row?.adGroup?.status ?? '';
  if (!row) stale_error = 'ไม่พบกลุ่มโฆษณานี้แล้ว';
  else if (current_value !== 'ENABLED') stale_error = 'กลุ่มโฆษณานี้สถานะ ' + current_value + ' อยู่แล้ว ไม่ใช่ ENABLED แบบตอนเสนอ';
  else if (enabledCount < 2) stale_error = 'ถ้าหยุดกลุ่มนี้ แคมเปญจะไม่เหลือกลุ่มโฆษณาที่เปิดอยู่';
  matches = stale_error === '';
  resource_name = 'customers/' + cid + '/adGroups/' + req.ad_group_id;
  if (matches) mutate = { collection: 'adGroups', body: { operations: [{ update: { resourceName: resource_name, status: 'PAUSED' }, updateMask: 'status' }], validateOnly: !LIVE } };
  read_back_query = 'SELECT ad_group.id, ad_group.status FROM ad_group WHERE ad_group.id = ' + req.ad_group_id;
  out.expected_status = 'PAUSED';
} else if (type === 'add_keywords') {
  // เพิ่มคีย์เวิร์ดใหม่ (ค่าเริ่มต้น PHRASE) เฉพาะคำที่ยังไม่มีในกลุ่ม · มีครบแล้ว = stale ไม่ยิง
  const MT = ['EXACT', 'PHRASE', 'BROAD'];
  const want = [], seen = new Set();
  for (const k of (req.negatives || [])) {
    const text = String(typeof k === 'string' ? k : (k.text ?? '')).trim();
    const mt0 = String((typeof k === 'object' && k.match_type) || 'PHRASE').toUpperCase();
    const mt = MT.includes(mt0) ? mt0 : 'PHRASE';
    const key = text.toLowerCase() + '|' + mt;
    if (!text || seen.has(key)) continue;
    seen.add(key); want.push({ text, matchType: mt });
  }
  const have = new Set(rows.map((r) => String(r.adGroupCriterion?.keyword?.text ?? '').toLowerCase() + '|' + String(r.adGroupCriterion?.keyword?.matchType ?? '').toUpperCase()));
  const toAdd = want.filter((x) => !have.has(x.text.toLowerCase() + '|' + x.matchType));
  matches = toAdd.length > 0; ops_count = toAdd.length;
  if (!matches) stale_error = want.length ? 'คีย์เวิร์ดทั้งหมดมีอยู่แล้วในกลุ่มโฆษณานี้' : 'ไม่มีคีย์เวิร์ดให้เพิ่ม';
  if (matches) {
    mutate = { collection: 'adGroupCriteria', body: { operations: toAdd.map((x) => ({ create: { adGroup: 'customers/' + cid + '/adGroups/' + req.ad_group_id, status: 'ENABLED', keyword: { text: x.text, matchType: x.matchType } } })), validateOnly: !LIVE } };
    out.after_value = 'เพิ่มคีย์เวิร์ด ' + toAdd.length + ' คำ';
    out.negatives = toAdd.map((x) => ({ text: x.text, match_type: x.matchType }));
  }
  read_back_query = "SELECT ad_group.id, ad_group_criterion.criterion_id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type FROM ad_group_criterion WHERE ad_group.id = " + req.ad_group_id + " AND ad_group_criterion.type = 'KEYWORD' AND ad_group_criterion.negative = FALSE AND ad_group_criterion.keyword.text IN (" + want.map((x) => "'" + esc(x.text) + "'").join(',') + ')';
} else if (type === 'pause_ad') {
  // ต้องเหลือโฆษณาอื่นที่เปิดอยู่ในกลุ่ม
  const row = rows.find((r) => String(r.adGroupAd?.ad?.id) === String(req.criterion_id));
  const enabledCount = rows.filter((r) => r.adGroupAd?.status === 'ENABLED').length;
  current_value = row?.adGroupAd?.status ?? '';
  if (!row) stale_error = 'ไม่พบโฆษณานี้แล้ว';
  else if (current_value !== 'ENABLED') stale_error = 'โฆษณานี้สถานะ ' + current_value + ' อยู่แล้ว ไม่ใช่ ENABLED แบบตอนเสนอ';
  else if (enabledCount < 2) stale_error = 'ถ้าหยุดโฆษณานี้ กลุ่มโฆษณาจะไม่เหลือโฆษณาที่เปิดอยู่';
  matches = stale_error === '';
  resource_name = 'customers/' + cid + '/adGroupAds/' + req.ad_group_id + '~' + req.criterion_id;
  if (matches) mutate = { collection: 'adGroupAds', body: { operations: [{ update: { resourceName: resource_name, status: 'PAUSED' }, updateMask: 'status' }], validateOnly: !LIVE } };
  read_back_query = 'SELECT ad_group.id, ad_group_ad.ad.id, ad_group_ad.status FROM ad_group_ad WHERE ad_group.id = ' + req.ad_group_id + ' AND ad_group_ad.ad.id = ' + req.criterion_id;
  out.expected_status = 'PAUSED';
} else if (type === 'add_negative_keywords') {`],
    ["['campaignBudgets', 'adGroupCriteria', 'campaignCriteria', 'campaigns']", "['campaignBudgets', 'adGroupCriteria', 'campaignCriteria', 'campaigns', 'adGroups', 'adGroupAds']"],
    // อ่านไม่ได้ = แถวว่าง ซึ่งคำขอเพิ่มคำจะเข้าใจว่า "ยังไม่มีคำนี้" → ต้องหยุดก่อนถึง Mutate เสมอ
    ['out.dry_run = !LIVE;', `out.dry_run = !LIVE;
out.read_failed = !!res.error;
if (res.error) {
  ${META_ERROR.replace(/\n/g, '\n  ')}
  matches = false; mutate = null;
  stale_error = 'อ่านค่าจาก Google ไม่ได้ จึงไม่ได้ส่งคำสั่งแก้: ' + metaError(res.error).slice(0, 300);
}`]
  ]), { notes: 'เทียบค่าจริงกับ before · สร้าง body ให้ Mutate Google Ads · ยิงจริงเฉพาะ execute_mode = live และบัญชีอยู่ใน allowed_customer_ids · ห้าม remove' });
  W.node('Value Still Matches?', 'n8n-nodes-base.if', 2.2, [2200, Y], IF('vm', '={{ $json.matches }}'));
  const mut = fromV7('Apply Change'); mut.jsonHeaders = ADS_HEADERS;
  W.node('Simulate Google Write?', 'n8n-nodes-base.if', 2.2, [2420, Y], IF('sim', `={{ ${CFG}.google_write_mode !== 'google' }}`), { notes: 'google_write_mode = simulate → ไม่ยิง Mutate Google Ads' });
  W.node('Result: Simulated', 'n8n-nodes-base.code', 2, [2640, Y - 340], { mode: 'runOnceForEachItem', jsCode: `// 🧪 จำลอง: อ่านค่าจริงแล้วตรงกับ before แต่ไม่ได้ยิง Mutate Google Ads (บัญชีมีสิทธิ์อ่านอย่างเดียว)
// เก็บคำสั่งที่จะยิงไว้ใน request ให้ตรวจดูได้ · ต่อยอด: ตั้ง google_write_mode = google แล้วทางนี้จะไม่ทำงาน
const c = $json;
return { json: { proposal_id: c.proposal_id, status: 'simulated', error: null, result: { simulated: true, before: c.before_value || c.before_amount, current_value: c.current_value || c.current_amount, after: c.after_value || c.new_amount, request: c.mutate, dry_run: true } } };` });
  W.sb('Report Simulated', [2860, Y - 340], 'POST', 'proposals/{{ $json.proposal_id }}/result', '={{ JSON.stringify({ status: $json.status, error: null, result: $json.result }) }}', { retryOnFail: true, maxTries: 3, waitBetweenTries: 2000 });
  W.node('Mutate Google Ads', 'n8n-nodes-base.httpRequest', 4.4, [2640, Y], mut, { onError: 'continueRegularOutput', notes: 'node เดียวในชุด 2.1 ที่เขียน Google Ads ได้ (กฎเหล็กข้อ 2) · ไม่ลองซ้ำเอง: ถ้าคำตอบหาย Read Back จะบอกว่าแก้ไปแล้วหรือยัง' });
  const back = fromV7('Read Back Value'); back.jsonHeaders = ADS_HEADERS;
  W.node('Read Back Value', 'n8n-nodes-base.httpRequest', 4.4, [2860, Y], back, { onError: 'continueRegularOutput', retryOnFail: true, maxTries: 3, waitBetweenTries: 2000 });
  const applied = patchCode(fromV7('Result: Applied'), [["['Apply Change']", "['Mutate Google Ads']"], ["} else if (type === 'add_negative_keywords') {", `} else if (type === 'add_keywords') {
  const have = new Set(rows.map((r) => String(r.adGroupCriterion?.keyword?.text ?? '').toLowerCase() + '|' + String(r.adGroupCriterion?.keyword?.matchType ?? '').toUpperCase()));
  const missing = (c.negatives || []).filter((x) => !have.has(String(x.text).toLowerCase() + '|' + String(x.match_type).toUpperCase()));
  ok = (c.negatives || []).length > 0 && missing.length === 0;
  if (!ok) error = 'อ่านค่ากลับแล้วไม่พบคีย์เวิร์ด ' + missing.length + ' คำ';
} else if (type === 'pause_ad_group' || type === 'pause_ad') {
  after_value = (type === 'pause_ad' ? rows[0]?.adGroupAd?.status : rows[0]?.adGroup?.status) ?? '';
  ok = after_value === 'PAUSED';
  if (!ok) error = 'อ่านสถานะกลับมาไม่ใช่ PAUSED (' + (after_value || 'ไม่พบ') + ')';
} else if (type === 'add_negative_keywords') {`],
    // เชื่อค่าที่อ่านกลับ ไม่เชื่อแค่คำตอบของ Mutate (เหมือนฝั่ง Meta)
    ["if (c.dry_run) { ok = false; error = '", `${META_ERROR}
const sendError = ap.error ? metaError(ap.error).slice(0, 300) : '';
if (res.error) {
  ok = false; after_value = ''; after_amount = null;
  error = sendError ? 'ส่งคำสั่งแล้วได้ error และอ่านค่ากลับไม่ได้ จึงไม่รู้ว่าแก้ไปแล้วหรือยัง ให้เช็กใน Google Ads ก่อนทำอะไรต่อ · ' + sendError
    : 'Google รับคำสั่งแล้ว แต่อ่านค่ากลับไม่ได้ ค่าอาจเปลี่ยนไปแล้ว ให้เช็กใน Google Ads ก่อนทำอะไรต่อ';
} else if (!ok && sendError) error = 'Google ไม่รับคำสั่ง: ' + sendError;
if (c.dry_run && sendError) { ok = false; error = 'Google ตรวจคำสั่งแล้วไม่ผ่าน (ไม่ได้แก้จริง): ' + sendError; }
else if (c.dry_run) { ok = false; error = '`]]);
  W.node('Result: Applied', 'n8n-nodes-base.code', 2, [3080, Y], applied);
  const staleSet = fromV7('Result: Stale');
  staleSet.assignments.assignments.find(a => a.name === 'status').value = "={{ $('Check Current Value').item.json.read_failed ? 'failed' : 'stale' }}";
  W.node('Result: Stale', 'n8n-nodes-base.set', 3.4, [3080, Y + 160], staleSet);
  W.sb('Report Result', [3300, Y], 'POST', 'proposals/{{ $json.proposal_id }}/result',
    "={{ JSON.stringify({ status: $json.status, error: $json.status === 'applied' ? null : $json.error, result: { resource_names: $json.resource_names, before: $json.before_value || $json.before_amount, after: $json.after_value || $json.after_amount, request: $('Check Current Value').item.json.mutate ?? null, dry_run: $('Check Current Value').item.json.dry_run } }) }}",
    { retryOnFail: true, maxTries: 3, waitBetweenTries: 2000 });
  W.chain('Smartboss Webhook', 'Read Signed Message', 'Compute Signature', 'Verify Signature', 'Workflow Config', 'Approved Event?');
  W.link('Approved Event?', 'Kill Switch Off?', 0); W.link('Approved Event?', 'Other Event', 1);
  W.link('Kill Switch Off?', 'Claim Proposal', 0); W.link('Kill Switch Off?', 'Post Kill Switch Notice', 1);
  W.link('Claim Proposal', 'Google Proposal?', 0); W.link('Claim Proposal', 'Claim Refused', 1);
  W.link('Google Proposal?', 'Prepare Approved Change', 0); W.link('Google Proposal?', 'Build Meta Read', 1);
  W.chain('Build Meta Read', 'Read Meta Value', 'Check Meta Value', 'Send To Meta?');
  W.link('Send To Meta?', 'Write Meta Ads', 0); W.link('Send To Meta?', 'Report Meta Result', 1);
  W.chain('Write Meta Ads', 'Read Back Meta Value', 'Check Meta Write', 'Report Meta Result');
  W.chain('Prepare Approved Change', 'Build Read Request', 'Read Current Value', 'Check Current Value', 'Value Still Matches?');
  W.link('Value Still Matches?', 'Simulate Google Write?', 0);
  W.link('Simulate Google Write?', 'Result: Simulated', 0); W.link('Simulate Google Write?', 'Mutate Google Ads', 1);
  W.link('Result: Simulated', 'Report Simulated'); W.link('Value Still Matches?', 'Result: Stale', 1);
  W.link('Mutate Google Ads', 'Read Back Value');
  W.link('Read Back Value', 'Result: Applied');
  for (const r of ['Result: Applied', 'Result: Stale']) W.link(r, 'Report Result');

  W.sticky('Note Config', [-40, -120], 660, 280, 4, `## ⚙️ ตั้งค่า W4 Execute
- webhook path \`${WEBHOOK_PATH}\` → ตั้งที่หน้าตั้งค่าของเว็บ: \`http://n8n:5678/webhook/${WEBHOOK_PATH}\`
- **google_write_mode** = \`simulate\` (ค่าเริ่มต้น ตอนนี้สิทธิ์อ่านอย่างเดียว) ไม่ยิง Mutate เลย · \`google\` = ใช้ execute_mode
- **execute_mode** = \`validate_only\` (ค่าเริ่มต้น: Google แค่ตรวจ ไม่แก้จริง) · \`live\` = แก้จริง เฉพาะบัญชีใน **allowed_customer_ids** (คั่นด้วย ,) · ช่วงเดโมใช้ test account เท่านั้น
- **kill_switch** = true → ไม่ claim ไม่แตะ Google Ads (อย่าใช้ปิด node แทน)
- **Compute Signature** ต้องเลือก credential ชนิด **Crypto** ที่ช่อง Hmac Secret เป็นค่าเดียวกับ \`SMARTBOSS_WEBHOOK_SECRET\` ของเว็บ`);
  W.sticky('Note Simulate W4', [2380, -820], 720, 300, 2, `## 🧪 โหมดจำลอง (google_write_mode)
ตอนนี้ service account มี**สิทธิ์อ่านอย่างเดียว** เขียน Google Ads ไม่ได้ (แม้ validateOnly จะได้ 403 ACTION_NOT_PERMITTED)
- \`simulate\` (ค่าเริ่มต้น) = ข้าม node ที่เขียน Google ทั้งหมด ผลติดป้าย 🧪 ในเว็บ/แชท
- \`google\` = ใช้ Google จริง → ต้องได้สิทธิ์ Standard ขึ้นไปใน Google Ads (Admin → Access and security) ก่อน
ต่อยอด: ได้สิทธิ์เขียนแล้ว เปลี่ยนค่านี้เป็น \`google\` ใน build.js แล้ว build ใหม่ (หรือแก้ใน Workflow Config)`);
  W.sticky('Note Red Zone', [1060, -480], 2660, 1240, 3, `## 🟥 แตะ Google Ads · ไม่มี AI · มีทางเข้าทางเดียวคือปุ่มอนุมัติ (webhook ที่เซ็น HMAC)
1. **Claim Proposal** จองคำขอ (คนแรกชนะ · หมดอายุ/ถูกจองแล้ว = หยุด) 2. **Read Current Value** อ่านค่าจริงจาก Google 3. **Check Current Value** เทียบกับ before ไม่ตรง → stale ไม่ยิง
4. **Simulate Google Write?** โหมดจำลอง → **Result: Simulated** (ไม่ยิง) · โหมด google → **Mutate Google Ads** node เดียวที่เขียนได้ (ห้าม remove) 5. **Read Back Value** อ่านกลับยืนยัน 6. **Report Result** ส่งผล + request ที่ยิงไปเก็บที่เว็บ (Postgres) แล้วเว็บตอบในแชท`);
  // ขยับแถว Google ไปทางขวา 1 ช่อง ให้มีที่สำหรับตัวแยก Google / Meta หลัง claim
  for (const n of W.nodes) if (n.position[0] >= 1320 && n.name !== 'Claim Refused') n.position[0] += 220;
  W.node('Google Proposal?', 'n8n-nodes-base.if', 2.2, [1320, Y], IF('gp', "={{ !String($json.proposal.type || '').startsWith('meta_') }}"));
  // ---------- แถว Meta: อ่านค่าจริง → เทียบ → จำลอง หรือ Write Meta Ads (จุดเดียวที่เขียน Meta) → อ่านกลับยืนยัน ----------
  const MY = 1080;
  W.node('Build Meta Read', 'n8n-nodes-base.code', 2, [1540, MY], { jsCode: `// path ประกอบจากเลข id ที่ตรวจแล้วเท่านั้น · คำขอหยุดอ่านทั้งแคมเปญ เพื่อรู้ว่ายังเหลือตัวอื่นที่เปิดอยู่ไหม
const p = $input.first().json.proposal;
const TYPES = ['meta_set_campaign_budget', 'meta_set_adset_budget', 'meta_pause_adset', 'meta_pause_ad'];
if (!TYPES.includes(p.type)) throw new Error('ไม่รู้จักชนิดคำขอ Meta: ' + p.type);
for (const k of ['customer_id', 'campaign_id', 'target_id']) if (!/^\\d+$/.test(String(p[k] || ''))) throw new Error(k + ' ไม่ถูกต้อง');
const read = p.type === 'meta_set_campaign_budget' ? { path: p.campaign_id, params: { fields: 'id,account_id,effective_status,daily_budget' } }
  : p.type === 'meta_pause_ad' ? { path: p.campaign_id + '/ads', params: { fields: 'id,account_id,adset_id,effective_status', limit: '500' } }
  : { path: p.campaign_id + '/adsets', params: { fields: 'id,account_id,effective_status,daily_budget', limit: '500' } };
return [{ json: { proposal: p, ...read } }];` });
  W.node('Read Meta Value', 'n8n-nodes-base.httpRequest', 4.4, [1760, MY], {
    method: 'GET', url: `=https://graph.facebook.com/{{ ${CFG}.meta_api_version }}/{{ $json.path }}`,
    authentication: 'predefinedCredentialType', nodeCredentialType: 'facebookGraphApi',
    sendQuery: true, specifyQuery: 'json', jsonQuery: '={{ JSON.stringify($json.params) }}', options: {}
  }, { onError: 'continueRegularOutput', retryOnFail: true, maxTries: 3, waitBetweenTries: 2000, credentials: { facebookGraphApi: { name: 'Facebook Graph account' } }, notes: 'อ่านอย่างเดียว (GET) ห้ามเปลี่ยนเป็น POST' });
  W.node('Check Meta Value', 'n8n-nodes-base.code', 2, [1980, MY], { jsCode: `${META_ERROR}
// เทียบค่าจริงกับตอนเสนอ แล้วสร้างคำสั่ง · status = ready เท่านั้นที่ไปถึง Write Meta Ads
// ค่า meta_write_mode ที่ไม่รู้จัก = จำลอง
const cfg = ${CFG}, p = $('Build Meta Read').first().json.proposal, res = $input.first().json;
const want = p.approved || p.proposed || {}, isBudget = /budget/.test(p.type), offset = Number(cfg.meta_currency_offset) || 100;
const end = (status, error, result) => [{ json: { proposal_id: p.id, status, error: error || null, result: { platform: 'meta', dry_run: true, before: p.before, ...result } } }];
if (res.error) return end('failed', 'อ่านค่าจาก Meta ไม่ได้: ' + metaError(res.error).slice(0, 300));
const list = Array.isArray(res.data) ? res.data : [res], row = list.find(x => String(x.id) === String(p.target_id));
const stale = (why, current) => end('stale', why, { current_value: current ?? null });
if (!row) return stale('ไม่พบรายการนี้ใน Meta แล้ว');
if (String(row.account_id) !== String(p.customer_id)) return end('failed', 'เลขบัญชีจาก Meta ไม่ตรงกับคำขอ');
if (row.effective_status !== 'ACTIVE') return stale('ตอนนี้ไม่ได้เปิดอยู่ (' + (row.effective_status || 'ไม่ทราบ') + ')', row.effective_status);
let body, current;
if (isBudget) {
  current = row.daily_budget === undefined ? null : Number(row.daily_budget) / offset;
  const before = Number(p.before?.amount), after = Number(want.amount);
  if (!(current > 0)) return stale('ตอนนี้ไม่ได้ตั้งงบรายวันที่ระดับนี้', current);
  if (Math.abs(current - before) > 0.005) return stale('งบใน Meta ตอนนี้คือ ฿' + current + ' ไม่ใช่ ฿' + before + ' แบบตอนเสนอ', current);
  if (!(after > 0) || Math.abs(after - before) / before * 100 > Number(cfg.max_budget_change_pct ?? 30) + 1e-9) return end('failed', 'งบใหม่เกินเพดานที่ตั้งไว้');
  body = { daily_budget: Math.round(after * offset) };
} else {
  current = row.effective_status;
  if (want.status !== 'PAUSED') return end('failed', 'คำขอหยุดต้องเป็น PAUSED เท่านั้น');
  const others = list.filter(x => String(x.id) !== String(row.id) && x.effective_status === 'ACTIVE' && (p.type !== 'meta_pause_ad' || String(x.adset_id) === String(row.adset_id)));
  if (!others.length) return stale(p.type === 'meta_pause_ad' ? 'ถ้าหยุดโฆษณานี้ ชุดโฆษณาจะไม่เหลือโฆษณาที่เปิดอยู่' : 'ถ้าหยุดชุดนี้ แคมเปญจะไม่เหลือชุดโฆษณาที่เปิดอยู่', current);
  body = { status: 'PAUSED' };
}
const request = { object_id: String(p.target_id), body }, mode = String(cfg.meta_write_mode || '').trim();
if (mode !== 'live' && mode !== 'validate_only') return end('simulated', null, { simulated: true, current_value: current, after: want, request });
const allowed = String(cfg.meta_allowed_account_ids || '').split(',').map(x => x.trim().replace(/^act_/, '')).filter(Boolean);
if (!allowed.includes(String(p.customer_id))) return end('failed', 'บัญชี Meta นี้ไม่อยู่ใน meta_allowed_account_ids จึงไม่ได้ส่งคำสั่ง', { current_value: current, request });
const [out] = end('ready', null, { dry_run: mode !== 'live', current_value: current, after: want, request });
Object.assign(out.json, { mode, is_budget: isBudget, target: isBudget ? body.daily_budget : body.status, send: { object_id: request.object_id, body: mode === 'live' ? body : { ...body, execution_options: ['validate_only'] } }, read_fields: isBudget ? 'id,daily_budget' : 'id,status' });
return [out];` });
  const metaHttp = { authentication: 'predefinedCredentialType', nodeCredentialType: 'facebookGraphApi', options: {} }, metaCred = { credentials: { facebookGraphApi: { name: 'Facebook Graph account' } } };
  W.node('Send To Meta?', 'n8n-nodes-base.if', 2.2, [2200, MY], IF('mw', "={{ $json.status === 'ready' }}"));
  // ไม่ลองซ้ำเอง: ถ้าคำตอบหาย Read Back จะบอกว่าแก้ไปแล้วหรือยัง
  W.node('Write Meta Ads', 'n8n-nodes-base.httpRequest', 4.4, [2420, MY], { method: 'POST', url: `=https://graph.facebook.com/{{ ${CFG}.meta_api_version }}/{{ $json.send.object_id }}`, ...metaHttp, sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.send.body) }}' }, { onError: 'continueRegularOutput', ...metaCred, notes: 'node เดียวที่เขียน Meta ได้ · มาถึงเมื่อคนกดอนุมัติ และ meta_write_mode ไม่ใช่ simulate' });
  W.node('Read Back Meta Value', 'n8n-nodes-base.httpRequest', 4.4, [2640, MY], { method: 'GET', url: `=https://graph.facebook.com/{{ ${CFG}.meta_api_version }}/{{ $('Check Meta Value').first().json.send.object_id }}`, ...metaHttp, sendQuery: true, specifyQuery: 'json', jsonQuery: "={{ JSON.stringify({ fields: $('Check Meta Value').first().json.read_fields }) }}" }, { onError: 'continueRegularOutput', retryOnFail: true, maxTries: 3, waitBetweenTries: 2000, ...metaCred });
  W.node('Check Meta Write', 'n8n-nodes-base.code', 2, [2860, MY], { jsCode: `${META_ERROR}
// เชื่อค่าที่อ่านกลับ ไม่เชื่อแค่คำว่า success
const w = $('Check Meta Value').first().json, sent = $('Write Meta Ads').first().json, back = $input.first().json, offset = Number(${CFG}.meta_currency_offset) || 100;
const sendError = sent.error ? metaError(sent.error).slice(0, 300) : sent.success === true ? null : 'Meta ไม่ได้ตอบว่าสำเร็จ';
const raw = back.error ? null : w.is_budget ? Number(back.daily_budget) : back.status, reached = raw !== null && raw === w.target;
const done = (status, error, more) => [{ json: { proposal_id: w.proposal_id, status, error: error || null, result: { ...w.result, value_after_write: raw === null ? null : w.is_budget ? raw / offset : raw, ...more } } }];
if (w.mode === 'validate_only') {
  if (reached) return done('applied', null, { dry_run: false, warning: 'ตั้งไว้ให้ Meta แค่ตรวจ แต่ค่าใน Meta เปลี่ยนไปแล้ว ให้เปลี่ยน meta_write_mode กลับเป็น simulate และเช็กใน Meta' });
  if (sendError) return done('failed', 'Meta ตรวจคำสั่งแล้วไม่ผ่าน: ' + sendError);
  if (raw === null) return done('failed', 'Meta รับคำสั่งตรวจแล้ว แต่อ่านค่ากลับไม่ได้ ให้เช็กใน Meta ว่าค่าไม่เปลี่ยน');
  return done('simulated', null, { simulated: true, validated: true });
}
if (reached) return done('applied');
if (raw === null) return done('failed', 'อ่านค่ากลับไม่ได้ จึงไม่รู้ว่าแก้สำเร็จไหม ให้เช็กใน Meta ก่อนทำอะไรต่อ' + (sendError ? ' · ' + sendError : ''));
return done('failed', sendError ? 'Meta ไม่รับคำสั่ง: ' + sendError : 'ส่งแล้วแต่ค่าใน Meta ยังไม่เปลี่ยน');` });
  W.sb('Report Meta Result', [3080, MY], 'POST', 'proposals/{{ $json.proposal_id }}/result', '={{ JSON.stringify({ status: $json.status, error: $json.error, result: $json.result }) }}', { retryOnFail: true, maxTries: 3, waitBetweenTries: 2000 });
  W.sticky('Note Meta Row', [1480, 840], 1860, 500, 3, `## 🟥 แถว Meta · ไม่มี AI · มีทางเข้าทางเดียวคือปุ่มอนุมัติ
คำขอชนิด \`meta_*\` มาทางนี้ · อ่านค่าจริงเทียบกับตอนเสนอ ไม่ตรง = ไม่ส่ง · **Write Meta Ads** เป็น node เดียวที่แก้ Meta ได้ แล้วอ่านกลับมายืนยัน
**meta_write_mode** = \`simulate\` (ค่าเริ่มต้น ไม่ส่งอะไรเลย) · \`validate_only\` (Meta ตรวจ ไม่แก้) · \`live\` (แก้จริง) · สองแบบหลังต้องใส่เลขบัญชีใน **meta_allowed_account_ids** และ token ต้องมีสิทธิ์ ads_management`);
  built.w4 = W.done('w4-execute.json');
}

// =====================================================================
// W6 GA4 Sync — แยกจาก W1 โดยตั้งใจ (พังแล้วการดึง Google Ads ไม่พังตาม) · อ่านอย่างเดียว ไม่มี AI
// =====================================================================
{
  const W = workflow('wf21-w6', 'Smartboss Ads 2.1 - W6 GA4 Sync');
  const CTX = "$('GA4 Run Context').first().json";
  const Y = 300;
  W.node('Manual Run (GA4)', 'n8n-nodes-base.manualTrigger', 1, [0, 200], {});
  W.node('Daily 07:00 (GA4)', 'n8n-nodes-base.scheduleTrigger', 1.2, [0, 400], { rule: { interval: [{ triggerAtHour: 7 }] } });
  W.node('Workflow Config', 'n8n-nodes-base.set', 3.4, [220, Y], config([
    ['smartboss_base_url', BASE_URL, 'string'],
    ['ga4_property_id', '', 'string'],
    ['ga4_days', 30, 'number'],
    // ลิงก์ LINE ที่นับเป็นลูกค้า (ท้ายลิงก์ lin.ee/…) และชื่อที่แสดง
    ['line_customer_links', 'o7yzJOxL,N6sR3zf', 'string'],
    ['line_link_names', 'o7yzJOxL=ลูกค้าจองที่พัก,N6sR3zf=ติดต่อแอดมิน,g32rYE9=เจ้าของที่พักลงประกาศ', 'string'],
    // เว้นว่าง = ไม่ดึง tag
    ['gtm_container_id', '', 'string'],
    ['enable_ga4', true, 'boolean']
  ]));
  W.node('GA4 Run Context', 'n8n-nodes-base.code', 2, [440, Y], { jsCode: `// ดึงย้อนหลัง ga4_days วันถึงเมื่อวาน (เวลาไทย) ซ้ำทุกรอบ เพราะ GA4 ยังปรับตัวเลขได้อีก 1-2 วัน
const cfg = ${CFG};
const property_id = String(cfg.ga4_property_id || '').replace(/^properties\\//, '').trim();
if (cfg.enable_ga4 && !/^\\d+$/.test(property_id)) throw new Error('ใส่ ga4_property_id (ตัวเลขล้วน) ใน Workflow Config ก่อน');
const today = $now.setZone('Asia/Bangkok').startOf('day');
const days = Math.max(1, Number(cfg.ga4_days) || 7);
return [{ json: { property_id, from: today.minus({ days }).toFormat('yyyy-MM-dd'), to: today.minus({ days: 1 }).toFormat('yyyy-MM-dd') } }];` });
  W.node('GA4 Enabled?', 'n8n-nodes-base.if', 2.2, [660, Y], IF('g4', `={{ ${CFG}.enable_ga4 }}`));
  W.node('GA4 Disabled', 'n8n-nodes-base.noOp', 1, [880, Y + 200], {});
  // batchRunReports: 5 รายงานในคำขอเดียว (สูงสุดของ GA4) · ลำดับตรงกับ KINDS ใน Map GA4 Rows
  W.node('Fetch GA4 Report', 'n8n-nodes-base.httpRequest', 4.4, [880, Y], {
    method: 'POST', url: `=https://analyticsdata.googleapis.com/v1beta/properties/{{ ${CTX}.property_id }}:batchRunReports`,
    authentication: 'predefinedCredentialType', nodeCredentialType: 'googleApi',
    sendBody: true, specifyBody: 'json',
    jsonBody: `={{ JSON.stringify({ requests: [['sessionGoogleAdsCampaignId','landingPage'], ['eventName'], ['deviceCategory'], ['newVsReturning'], ['region','city']].map((extra, i) => ({ dateRanges: [{ startDate: ${CTX}.from, endDate: ${CTX}.to }], dimensions: ['date','hostName','sessionSourceMedium', ...extra].map(name => ({ name })), metrics: (i === 1 ? ['keyEvents'] : ['sessions','engagedSessions','keyEvents','userEngagementDuration']).map(name => ({ name })), limit: '100000' })) }) }}`, options: {}
  }, { retryOnFail: true, maxTries: 3, waitBetweenTries: 3000, credentials: { googleApi: { name: 'Google Service Account account 2 GA4' } } });
  W.node('Map GA4 Rows', 'n8n-nodes-base.code', 2, [1100, Y], { jsCode: `const ctx = ${CTX};
const reports = $input.first().json.reports || [];
if (reports.length !== 5) throw new Error('GA4 ตอบกลับมาไม่ครบ 5 รายงาน');
for (const r of reports) if (Number(r.rowCount || 0) > (r.rows || []).length) throw new Error('GA4 มี ' + r.rowCount + ' แถว เกินที่ดึงได้ในครั้งเดียว ให้ลด ga4_days');
const read = r => (r.rows || []).map(x => {
  const d = x.dimensionValues.map(v => v.value);
  return { d: d.slice(3), m: x.metricValues.map(v => Number(v.value) || 0), base: { date: d[0].slice(0, 4) + '-' + d[0].slice(4, 6) + '-' + d[0].slice(6, 8), host: d[1], source_medium: d[2] } };
});
const stats = m => ({ sessions: m[0], engaged_sessions: m[1], key_events: m[2], engagement_seconds: m[3] });
const rows = read(reports[0]).map(x => ({ ...x.base, campaign_id: x.d[0], landing_page: x.d[1], ...stats(x.m) }));
const breakdowns = [
  // event: เก็บเฉพาะที่ตั้งเป็น key event (ค่า > 0)
  ...read(reports[1]).filter(x => x.m[0] > 0).map(x => ({ ...x.base, kind: 'event', value: x.d[0], key_events: x.m[0] })),
  ...read(reports[2]).map(x => ({ ...x.base, kind: 'device', value: x.d[0], ...stats(x.m) })),
  ...read(reports[3]).map(x => ({ ...x.base, kind: 'visitor', value: x.d[0] || '(not set)', ...stats(x.m) })),
  ...read(reports[4]).map(x => ({ ...x.base, kind: 'area', value: x.d[0] + ' · ' + x.d[1], ...stats(x.m) }))
];
const out = [];
for (let i = 0; i < Math.max(rows.length, breakdowns.length, 1); i += 5000) out.push({ json: { property_id: ctx.property_id, rows: rows.slice(i, i + 5000), breakdowns: breakdowns.slice(i, i + 5000) } });
return out;` });
  W.sb('Send GA4 Rows', [1320, Y], 'POST', 'ingest/ga4', '={{ JSON.stringify($json) }}');
  W.link('Manual Run (GA4)', 'Workflow Config'); W.link('Daily 07:00 (GA4)', 'Workflow Config');
  W.chain('Workflow Config', 'GA4 Run Context', 'GA4 Enabled?');
  W.link('GA4 Enabled?', 'Fetch GA4 Report', 0); W.link('GA4 Enabled?', 'GA4 Disabled', 1);
  W.chain('Fetch GA4 Report', 'Map GA4 Rows', 'Send GA4 Rows', 'Fetch LINE Clicks', 'Map LINE Clicks', 'Send LINE Clicks', 'Has GTM Container?');
  // GA4 เก็บลิงก์ที่คนกดไว้เอง (enhanced measurement) จึงแยกลิงก์ LINE ได้โดยไม่ต้องแก้ Tag Manager
  W.node('Fetch LINE Clicks', 'n8n-nodes-base.httpRequest', 4.4, [1540, Y], {
    method: 'POST', url: `=https://analyticsdata.googleapis.com/v1beta/properties/{{ ${CTX}.property_id }}:runReport`,
    authentication: 'predefinedCredentialType', nodeCredentialType: 'googleApi', sendBody: true, specifyBody: 'json',
    jsonBody: `={{ JSON.stringify({ dateRanges: [{ startDate: ${CTX}.from, endDate: ${CTX}.to }], dimensions: ['date','sessionSourceMedium','landingPage','linkUrl'].map(name => ({ name })), metrics: [{ name: 'eventCount' }], dimensionFilter: { andGroup: { expressions: [{ filter: { fieldName: 'eventName', stringFilter: { matchType: 'EXACT', value: 'click' } } }, { filter: { fieldName: 'linkUrl', stringFilter: { matchType: 'CONTAINS', value: 'lin.ee/' } } }] } }, limit: '100000' }) }}`, options: {}
  }, { executeOnce: true, retryOnFail: true, maxTries: 3, waitBetweenTries: 3000, credentials: { googleApi: { name: 'Google Service Account account 2 GA4' } } });
  W.node('Map LINE Clicks', 'n8n-nodes-base.code', 2, [1760, Y], { jsCode: `const cfg = ${CFG}, ctx = ${CTX}, res = $input.first().json;
const split = v => String(v || '').split(',').map(x => x.trim()).filter(Boolean);
const customer = new Set(split(cfg.line_customer_links)), names = new Map(split(cfg.line_link_names).map(x => [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]));
if (!customer.size) throw new Error('ใส่ line_customer_links ใน Workflow Config (ท้ายลิงก์ lin.ee/ คั่นด้วยจุลภาค)');
if (Number(res.rowCount || 0) > (res.rows || []).length) throw new Error('GA4 มียอดกด LINE เกินที่ดึงได้ในครั้งเดียว ให้ลด ga4_days');
const rows = (res.rows || []).map(r => {
  const [d, source_medium, landing_page, link_url] = r.dimensionValues.map(v => v.value), code = (link_url.match(/lin\\.ee\\/([\\w-]+)/) || [])[1] || '';
  return { date: d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6, 8), source_medium, landing_page, link_url, link_name: names.get(code) || null, is_customer: customer.has(code), clicks: Number(r.metricValues[0].value) || 0 };
});
const out = [];
for (let i = 0; i < rows.length; i += 5000) out.push({ json: { property_id: ctx.property_id, rows: rows.slice(i, i + 5000) } });
return out.length ? out : [{ json: { property_id: ctx.property_id, rows: [] } }];` });
  W.sb('Send LINE Clicks', [1980, Y], 'POST', 'ingest/ga4-line', '={{ JSON.stringify($json) }}');
  // Tag บนเว็บ: อ่านรุ่นที่เผยแพร่อยู่ของ Google Tag Manager (GET อย่างเดียว) · อยู่หลัง GA4 เพื่อให้ยอดเข้าก่อน ถ้าอ่าน tag ไม่ได้
  const gtm = (n, pos, url) => W.node(n, 'n8n-nodes-base.httpRequest', 4.4, pos, { method: 'GET', url, authentication: 'predefinedCredentialType', nodeCredentialType: 'googleApi', options: {} },
    { retryOnFail: true, maxTries: 3, waitBetweenTries: 3000, credentials: { googleApi: { name: 'Google Service Account account 2 GA4' } } });
  W.node('Has GTM Container?', 'n8n-nodes-base.if', 2.2, [2200, Y], IF('gt', `={{ !!${CFG}.gtm_container_id }}`), { executeOnce: true });
  gtm('Find GTM Container', [2420, Y], `=https://tagmanager.googleapis.com/tagmanager/v2/accounts/containers:lookup?tagId={{ encodeURIComponent(String(${CFG}.gtm_container_id).trim()) }}`);
  gtm('Fetch Live Tags', [2640, Y], '=https://tagmanager.googleapis.com/tagmanager/v2/{{ $json.path }}/versions:live');
  W.node('Map Tags', 'n8n-nodes-base.code', 2, [2860, Y], { jsCode: `const live = $input.first().json;
if (!live.containerVersionId) throw new Error('อ่านรุ่นที่ใช้อยู่ของ Tag Manager ไม่ได้');
// ตัวกระตุ้นที่ Google มีให้ในตัว ไม่มีชื่อในคำตอบ
const BUILT_IN = { 2147479553: 'เปิดทุกหน้า', 2147479572: 'เริ่มขอความยินยอม', 2147479573: 'เริ่มโหลดทุกหน้า' };
const triggers = new Map((live.trigger || []).map(t => [t.triggerId, t.name]));
const constants = new Map((live.variable || []).filter(v => v.type === 'c').map(v => [v.name, (v.parameter || []).find(p => p.key === 'value')?.value]));
const fill = v => (v === undefined ? null : String(v).replace(/\\{\\{([^}]+)\\}\\}/g, (m, name) => constants.get(name) ?? m));
const tags = (live.tag || []).map(t => {
  const p = k => fill((t.parameter || []).find(x => x.key === k)?.value);
  const destination = t.type === 'awct' ? 'AW-' + p('conversionId') + (p('conversionLabel') ? '/' + p('conversionLabel') : '') : p('measurementIdOverride') || p('tagId') || p('measurementId');
  return { tag_id: t.tagId, name: t.name, type: t.type, destination: destination || null, event_name: p('eventName'), paused: t.paused === true, triggers: (t.firingTriggerId || []).map(i => triggers.get(i) || BUILT_IN[i] || i) };
});
return [{ json: { container_id: live.container?.publicId, container_name: live.container?.name || null, version: String(live.containerVersionId), tags } }];` });
  W.sb('Send Tags', [3080, Y], 'POST', 'ingest/gtm', '={{ JSON.stringify($json) }}');
  W.link('Has GTM Container?', 'Find GTM Container', 0);
  W.chain('Find GTM Container', 'Fetch Live Tags', 'Map Tags', 'Send Tags');
  W.sticky('Note GA4', [-40, -140], 3300, 300, 4, `## ⚙️ W6 GA4 Sync (แยกจาก Google Ads · อ่านอย่างเดียว · ไม่มี AI)
ก่อนรันต้องมี 4 อย่าง: 1) **ga4_property_id** ใน Workflow Config 2) เพิ่มอีเมล service account เป็น **Viewer** ใน GA4 property 3) เปิด **Google Analytics Data API** ใน Cloud project 4) credential แยกชื่อ **Google Service Account account 2 GA4** (Google Service Account API) ใส่ key ของ service account ที่มีสิทธิ์ GA4 · เปิด Set up for use in HTTP Request node · scope \`https://www.googleapis.com/auth/analytics.readonly\`
**กด LINE:** นับลูกค้าเฉพาะลิงก์ใน **line_customer_links** · มีลิงก์ LINE ใหม่บนเว็บต้องเพิ่มที่นี่
**Tag บนเว็บ (ไม่บังคับ):** ใส่ **gtm_container_id** (GTM-XXXX) · เพิ่ม scope \`https://www.googleapis.com/auth/tagmanager.readonly\` ใน credential เดิม (คั่นด้วยเว้นวรรค) · service account ต้องมีสิทธิ์อ่าน container · เปิด Tag Manager API
ตั้ง Error Workflow เป็น W5 Error · ปิดงานด้วย **enable_ga4** = false
ข้อมูลเข้าเว็บหน้า GA4 เท่านั้น ไม่รวมกับยอด Ads และไม่ส่งให้ AI`);
  built.w6 = W.done('w6-ga4.json');
}

// =====================================================================
// W7 Meta Sync — บัญชีโฆษณาจริง · อ่านอย่างเดียว (GET เท่านั้น build ไม่ผ่านถ้ามี method อื่นไป graph.facebook.com) · ไม่มี AI
// =====================================================================
{
  const W = workflow('wf21-w7', 'Smartboss Ads 2.1 - W7 Meta Sync');
  const Y = 300;
  const PAGES = { pagination: { pagination: { paginationMode: 'updateAParameterInEachRequest', parameters: { parameters: [{ type: 'qs', name: 'after', value: '={{ $response.body.paging?.cursors?.after }}' }] },
    paginationCompleteWhen: 'other', completeExpression: '={{ !$response.body.paging?.next }}', limitPagesFetched: true, maxRequests: 50 } } };
  W.node('Manual Run (Meta)', 'n8n-nodes-base.manualTrigger', 1, [0, 200], {});
  W.node('Daily 07:30 (Meta)', 'n8n-nodes-base.scheduleTrigger', 1.2, [0, 400], { rule: { interval: [{ triggerAtHour: 7, triggerAtMinute: 30 }] } });
  W.node('Workflow Config', 'n8n-nodes-base.set', 3.4, [220, Y], config([
    ['smartboss_base_url', BASE_URL, 'string'],
    ['meta_ad_account_ids', '', 'string'],
    ['meta_api_version', 'v27.0', 'string'],
    ['meta_days', 30, 'number'],
    ['meta_currency_offset', 100, 'number'],
    ['meta_result_action_types', 'onsite_conversion.messaging_conversation_started_7d', 'string'],
    ['meta_value_action_types', '', 'string'],
    // ชุดเสริม: โฆษณาแต่ละชิ้น อายุ/เพศ ตำแหน่ง จังหวัด ช่วงเวลา คุณภาพ วิดีโอ
    ['enable_meta_details', true, 'boolean'],
    ['enable_meta', true, 'boolean']
  ]));
  W.node('Meta Run Context', 'n8n-nodes-base.code', 2, [440, Y], { jsCode: `// 1 รายการต่อ 1 บัญชีโฆษณา · ดึงย้อนหลัง meta_days วันถึงเมื่อวาน
const cfg = ${CFG};
const ids = [...new Set(String(cfg.meta_ad_account_ids || '').split(/[\\s,]+/).map(x => x.replace(/^act_/, '')).filter(Boolean))];
if (cfg.enable_meta && (!ids.length || ids.some(x => !/^\\d+$/.test(x)))) throw new Error('ใส่ meta_ad_account_ids ใน Workflow Config (เลขบัญชีคั่นด้วยจุลภาค)');
if (!/^v\\d+\\.0$/.test(String(cfg.meta_api_version))) throw new Error('meta_api_version ต้องเป็นรูปแบบ v27.0');
const today = $now.setZone('Asia/Bangkok').startOf('day');
const days = Math.min(90, Math.max(1, Number(cfg.meta_days) || 30));
const range = { from: today.minus({ days }).toFormat('yyyy-MM-dd'), to: today.minus({ days: 1 }).toFormat('yyyy-MM-dd') };
return (ids.length ? ids : ['0']).map(account_id => ({ json: { account_id, ...range } }));` });
  W.node('Meta Enabled?', 'n8n-nodes-base.if', 2.2, [660, Y], IF('mt', `={{ ${CFG}.enable_meta }}`));
  W.node('Meta Disabled', 'n8n-nodes-base.noOp', 1, [880, Y + 200], {});
  // ทุกชุดเป็นคำขออ่านแยกกัน (บัญชี x ชุด) · ชุดไหน Meta ไม่ให้ ชุดอื่นยังเข้าปกติ
  W.node('Build Meta Requests', 'n8n-nodes-base.code', 2, [880, Y], { jsCode: `const cfg = ${CFG};
const BASE = 'impressions,clicks,inline_link_clicks,spend,actions';
const out = [], back = (ymd, n) => { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
for (const { json: a } of $('Meta Run Context').all()) {
  const time_range = JSON.stringify({ since: a.from, until: a.to });
  const base = { time_increment: '1', limit: '500', use_unified_attribution_setting: 'true' };
  const add = (kind, edge, params, more) => out.push({ json: { account_id: a.account_id, kind, edge, params, ...more } });
  // ช่วงยาวแบ่งถามทีละ 30 วัน ไม่ให้คำตอบใหญ่เกินที่ Meta ยอม
  const windows = [];
  for (let until = a.to; until >= a.from; until = back(until, 30)) windows.push({ since: back(until, 29) > a.from ? back(until, 29) : a.from, until });
  const addDaily = (kind, params) => { for (const w of windows) add(kind, 'insights', { ...base, time_range: JSON.stringify(w), ...params }); };
  add('adsets', 'adsets', { fields: 'id,account_id,effective_status,daily_budget,lifetime_budget,campaign{id,daily_budget,lifetime_budget}', limit: '200' });
  addDaily('insights', { level: 'adset', fields: 'account_id,account_name,campaign_id,campaign_name,adset_id,adset_name,reach,action_values,' + BASE });
  if (!cfg.enable_meta_details) continue;
  add('ads', 'ads', { fields: 'id,name,effective_status,creative{title,body,thumbnail_url}', limit: '100' });
  // การตั้งค่า: แยกจากชุด adsets / ads เดิม ถ้า Meta ไม่ให้ ยอดหลักยังเข้า
  add('campaigns', 'campaigns', { fields: 'id,objective,bid_strategy,buying_type,effective_status', limit: '200' });
  add('adset_setup', 'adsets', { fields: 'id,optimization_goal,bid_strategy,billing_event,destination_type,learning_stage_info,targeting', limit: '100' });
  add('ad_creative', 'ads', { fields: 'id,creative{object_type,call_to_action_type,effective_object_story_id,object_story_spec,asset_feed_spec}', limit: '50' });
  // จำนวนคนที่เห็นบวกข้ามวันไม่ได้ จึงถามเป็นช่วงให้ตรงกับปุ่ม 7 / 30 / 90 วันบนเว็บ
  for (const level of ['campaign', 'adset']) for (const days of [7, 30, 90]) add('reach', 'insights', { level, limit: '500', time_range: JSON.stringify({ since: back(a.to, days - 1), until: a.to }), fields: level + '_id,reach,frequency,impressions' }, { level, days, date_to: a.to });
  addDaily('ad_insights', { level: 'ad', fields: 'ad_id,ad_name,campaign_id,campaign_name,adset_name,' + BASE });
  addDaily('ad_video', { level: 'ad', fields: 'ad_id,video_play_actions,video_p25_watched_actions,video_p50_watched_actions,video_p75_watched_actions,video_p100_watched_actions,video_thruplay_watched_actions' });
  add('ad_quality', 'insights', { limit: '500', time_range, level: 'ad', fields: 'ad_id,quality_ranking,engagement_rate_ranking,conversion_rate_ranking' });
  addDaily('age_gender', { level: 'account', breakdowns: 'age,gender', fields: BASE });
  addDaily('placement', { level: 'account', breakdowns: 'publisher_platform,platform_position', fields: BASE });
  addDaily('region', { level: 'account', breakdowns: 'region', fields: BASE });
  addDaily('hour', { level: 'account', breakdowns: 'hourly_stats_aggregated_by_advertiser_time_zone', fields: BASE });
}
return out;` });
  W.node('Fetch Meta Data', 'n8n-nodes-base.httpRequest', 4.4, [1100, Y], {
    method: 'GET', url: `=https://graph.facebook.com/{{ ${CFG}.meta_api_version }}/act_{{ $json.account_id }}/{{ $json.edge }}`,
    authentication: 'predefinedCredentialType', nodeCredentialType: 'facebookGraphApi',
    sendQuery: true, specifyQuery: 'json', jsonQuery: '={{ JSON.stringify($json.params) }}',
    options: { ...PAGES, batching: { batch: { batchSize: 1, batchInterval: 300 } } }
  }, { onError: 'continueRegularOutput', credentials: { facebookGraphApi: { name: 'Facebook Graph account' } } });
  W.node('Map Meta Rows', 'n8n-nodes-base.code', 2, [1320, Y], { jsCode: `${META_ERROR}
const cfg = ${CFG}, accounts = $('Meta Run Context').all().map(x => x.json);
const offset = Number(cfg.meta_currency_offset) || 100;
const types = v => String(v || '').split(',').map(x => x.trim()).filter(Boolean);
const resultTypes = types(cfg.meta_result_action_types), valueTypes = types(cfg.meta_value_action_types);
const toMap = list => Object.fromEntries((list || []).map(a => [a.action_type, Number(a.value) || 0]));
const sum = (m, keys) => keys.reduce((s, k) => s + (m[k] || 0), 0);
// จับคู่คำตอบกับคำขอ (บัญชี + ชุดข้อมูล) · ที่ดึงไม่ได้ไม่ทำให้ชุดอื่นล้มตาม แต่ต้องรายงานว่ารอบนี้ไม่ครบ
const reqs = $('Build Meta Requests').all().map(x => x.json);
// ต้องอ่านจาก $('Fetch Meta Data') ไม่ใช่ $input: n8n เขียน pairedItem ของข้อมูลขาเข้าใหม่เป็นลำดับของ node นี้เอง
const errors = [], got = $('Fetch Meta Data').all().map(x => {
  const p = Array.isArray(x.pairedItem) ? x.pairedItem[0] : x.pairedItem, q = reqs[typeof p === 'number' ? p : p?.item];
  if (!q) throw new Error('จับคู่คำตอบของ Meta กับบัญชีไม่ได้');
  // กันยอดลงผิดบัญชี: เลขบัญชีในคำตอบต้องตรงกับที่ถาม
  const wrong = (Array.isArray(x.json.data) ? x.json.data : []).find(r => r.account_id && String(r.account_id) !== q.account_id);
  if (wrong) throw new Error('คำตอบของ Meta เป็นของบัญชี ' + wrong.account_id + ' แต่ถามบัญชี ' + q.account_id + ' (หยุดไว้ก่อน ไม่ส่งเข้าเว็บ)');
  const e = x.json.error;
  if (e) errors.push(q.account_id + ' ' + q.kind + ': ' + metaError(e).slice(0, 140));
  return { ...q, data: e ? [] : x.json.data || [] };
});
const of = kind => got.filter(g => g.kind === kind).flatMap(g => g.data);
const info = new Map(of('adsets').map(a => {
  const own = a.daily_budget !== undefined, camp = a.campaign?.daily_budget !== undefined;
  const raw = own ? a.daily_budget : camp ? a.campaign.daily_budget : null;
  return [String(a.id), { status: a.effective_status || null, daily_budget: raw === null ? null : Number(raw) / offset, budget_level: own ? 'adset' : camp ? 'campaign' : a.lifetime_budget || a.campaign?.lifetime_budget ? 'lifetime' : 'none' }];
}));
// การตั้งค่าของแคมเปญและกลุ่ม → เก็บคู่กับยอด (หน้าเว็บใช้ค่าล่าสุด)
const campSet = new Map(of('campaigns').map(c => [String(c.id), c])), adsetSet = new Map(of('adset_setup').map(a => [String(a.id), a]));
const names = l => (l || []).map(x => x.name || x.key || x).filter(Boolean);
const audience = t => {
  if (!t) return null;
  const g = t.geo_locations || {}, sex = (t.genders || []).length === 1 ? (t.genders[0] === 1 ? 'ชาย' : 'หญิง') : null;
  const places = [...names(g.countries), ...names(g.regions), ...names(g.cities)], picks = (t.flexible_spec || []).flatMap(s => Object.values(s).flatMap(names));
  const cut = (l, k) => l.slice(0, k).join(', ') + (l.length > k ? ' +' + (l.length - k) : '');
  return [t.age_min ? 'อายุ ' + t.age_min + '–' + (t.age_max || 65) : null, sex, places.length ? cut(places, 4) : null, picks.length ? 'สนใจ ' + cut(picks, 4) : null, (t.custom_audiences || []).length ? 'กลุ่มที่กำหนดเอง ' + t.custom_audiences.length : null, t.targeting_automation?.advantage_audience ? 'ให้ Meta ขยายกลุ่มเอง' : null].filter(Boolean).join(' · ') || null;
};
const setupOf = r => {
  const c = campSet.get(String(r.campaign_id)), a = adsetSet.get(String(r.adset_id)), o = {};
  if (c) Object.assign(o, { objective: c.objective || null, campaign_bid_strategy: c.bid_strategy || null, campaign_status: c.effective_status || null });
  if (a) Object.assign(o, { optimization_goal: a.optimization_goal || null, bid_strategy: a.bid_strategy || c?.bid_strategy || null, destination_type: a.destination_type || null, learning: a.learning_stage_info?.status || null, audience: audience(a.targeting) });
  return o;
};
const byAccount = new Map();
for (const r of of('insights')) {
  const actions = toMap(r.actions), extra = info.get(String(r.adset_id)) || { status: null, daily_budget: null, budget_level: null };
  const row = { date: r.date_start, campaign_id: r.campaign_id, campaign_name: r.campaign_name, adset_id: r.adset_id, adset_name: r.adset_name, ...extra,
    impressions: Number(r.impressions) || 0, reach: Number(r.reach) || 0, clicks: Number(r.clicks) || 0, link_clicks: Number(r.inline_link_clicks) || 0,
    spend: Number(r.spend) || 0, results: sum(actions, resultTypes), results_value: sum(toMap(r.action_values), valueTypes), account_name: r.account_name || null, actions, ...setupOf(r) };
  if (!byAccount.has(r.account_id)) byAccount.set(r.account_id, []);
  byAccount.get(r.account_id).push(row);
}
const out = [];
for (const [account_id, rows] of byAccount) for (let i = 0; i < rows.length; i += 2000) out.push({ json: { platform: 'meta', account_id, rows: rows.slice(i, i + 2000), errors } });
return out.length ? out : [{ json: { platform: 'meta', account_id: accounts[0].account_id, rows: [], errors } }];` });
  W.sb('Send Meta Rows', [1540, Y], 'POST', 'ingest/meta/adsets', '={{ JSON.stringify({ platform: $json.platform, account_id: $json.account_id, rows: $json.rows }) }}');
  W.node('Map Meta Details', 'n8n-nodes-base.code', 2, [1760, Y], { jsCode: `${META_ERROR}
const resultTypes = String(${CFG}.meta_result_action_types || '').split(',').map(x => x.trim()).filter(Boolean);
const reqs = $('Build Meta Requests').all().map(x => x.json);
const got = $('Fetch Meta Data').all().map(x => { const p = Array.isArray(x.pairedItem) ? x.pairedItem[0] : x.pairedItem; const e = x.json.error; return { ...reqs[typeof p === 'number' ? p : p?.item], error: e ? metaError(e).slice(0, 200) : null, data: e ? [] : x.json.data || [] }; });
// ข้อความ ลิงก์ และปุ่มของโฆษณา อยู่คนละที่ตามชนิด (รูป/ลิงก์, วิดีโอ, สไลด์, แบบให้ Meta ผสมเอง)
const creative = c => {
  if (!c) return {};
  const s = c.object_story_spec || {}, l = s.link_data || {}, v = s.video_data || {}, f = c.asset_feed_spec || {}, first = x => (x || []).map(y => y.text || y.website_url).find(Boolean);
  const cta = l.call_to_action || v.call_to_action || s.photo_data?.call_to_action || {}, slides = (l.child_attachments || []).length;
  return { title: l.name || v.title || first(f.titles) || null, body: l.message || v.message || s.photo_data?.caption || first(f.bodies) || null, link_url: l.link || cta.value?.link || first(f.link_urls) || null,
    cta: c.call_to_action_type || cta.type || (f.call_to_action_types || [])[0] || null, post_id: c.effective_object_story_id || null,
    format: slides > 1 ? 'CAROUSEL' : (f.videos || []).length || (f.images || []).length ? 'DYNAMIC' : v.video_id ? 'VIDEO' : s.photo_data ? 'PHOTO' : c.object_type || null };
};
const stat = r => ({ impressions: Number(r.impressions) || 0, clicks: Number(r.clicks) || 0, cost: Number(r.spend) || 0, link_clicks: Number(r.inline_link_clicks) || 0, conversions: (r.actions || []).filter(a => resultTypes.includes(a.action_type)).reduce((s, a) => s + (Number(a.value) || 0), 0) });
const total = list => (list || []).reduce((s, a) => s + (Number(a.value) || 0), 0);
const LABEL = {
  age_gender: r => (r.age || 'unknown') + ' · ' + (r.gender || 'unknown'),
  placement: r => (r.publisher_platform || 'unknown') + ' · ' + (r.platform_position || 'unknown'),
  region: r => r.region || 'unknown',
  hour: r => String(r.hourly_stats_aggregated_by_advertiser_time_zone || 'unknown')
};
const out = [];
for (const account_id of [...new Set(reqs.map(r => r.account_id))]) {
  const of = kind => got.filter(g => g.account_id === account_id && g.kind === kind).flatMap(g => g.data);
  const video = new Map(of('ad_video').map(r => [r.ad_id + '|' + r.date_start, { video_plays: total(r.video_play_actions), video_p25: total(r.video_p25_watched_actions), video_p50: total(r.video_p50_watched_actions), video_p75: total(r.video_p75_watched_actions), video_p100: total(r.video_p100_watched_actions), video_thruplay: total(r.video_thruplay_watched_actions) }]));
  const ad_rows = of('ad_insights').map(r => ({ ad_id: r.ad_id, date: r.date_start, ...stat(r), ...(video.get(r.ad_id + '|' + r.date_start) || {}) }));
  // ข้อมูลโฆษณา: เฉพาะชิ้นที่มียอดในช่วงนี้
  const meta = new Map(of('ads').map(a => [a.id, a])), made = new Map(of('ad_creative').map(a => [a.id, creative(a.creative)])), rank = new Map(of('ad_quality').map(r => [r.ad_id, r]));
  const known = v => (v && v !== 'UNKNOWN' ? v : null);
  const ads = [...new Map(of('ad_insights').map(r => [r.ad_id, r])).values()].map(r => { const a = meta.get(r.ad_id), q = rank.get(r.ad_id), m = made.get(r.ad_id) || {}; return { ad_id: r.ad_id, name: r.ad_name || a?.name || null, campaign_id: r.campaign_id || null, campaign_name: r.campaign_name || null, adset_name: r.adset_name || null, status: a?.effective_status || null, title: a?.creative?.title || m.title || null, body: a?.creative?.body || m.body || null, format: m.format || null, cta: m.cta || null, link_url: m.link_url || null, post_id: m.post_id || null, thumbnail_url: a?.creative?.thumbnail_url || null, quality_ranking: known(q?.quality_ranking), engagement_ranking: known(q?.engagement_rate_ranking), conversion_ranking: known(q?.conversion_rate_ranking) }; });
  const breakdowns = Object.entries(LABEL).flatMap(([kind, label]) => of(kind).map(r => ({ date: r.date_start, kind, value: label(r), ...stat(r) })));
  const reach = got.filter(g => g.account_id === account_id && g.kind === 'reach').flatMap(g => g.data.map(r => ({ level: g.level, entity_id: r[g.level + '_id'], days: g.days, date_to: g.date_to, reach: Number(r.reach) || 0, frequency: Number(r.frequency) || 0 })));
  for (let i = 0; i < Math.max(ads.length, ad_rows.length, breakdowns.length, reach.length); i += 2000) out.push({ json: { account_id, ads: ads.slice(i, i + 2000), ad_rows: ad_rows.slice(i, i + 2000), breakdowns: breakdowns.slice(i, i + 2000), reach: reach.slice(i, i + 2000) } });
}
if (!out.length) out.push({ json: { account_id: reqs[0].account_id, ads: [], ad_rows: [], breakdowns: [], reach: [] } });
// ---------- ตรวจว่าข้อมูลไหนได้จริง ----------
// นับเฉพาะแคมเปญ/กลุ่ม/โฆษณาที่มียอดในช่วงนี้ · total 0 = ไม่มีอะไรให้ตรวจ · error = Meta ปฏิเสธชุดนั้น
const all = kind => got.filter(g => g.kind === kind).flatMap(g => g.data);
const ins = all('insights'), used = k => new Set(ins.map(r => String(r[k])));
const C = all('campaigns').filter(c => used('campaign_id').has(String(c.id))), A = all('adset_setup').filter(a => used('adset_id').has(String(a.id)));
const adIds = new Set(all('ad_insights').map(r => String(r.ad_id))), D = all('ad_creative').filter(a => adIds.has(String(a.id))).map(a => creative(a.creative)), O = all('ads').filter(a => adIds.has(String(a.id))), Q = all('ad_quality');
const V = all('ad_video'), R = kind => all(kind), hasChat = r => (r.actions || []).some(a => resultTypes.includes(a.action_type)), rk = f => r => r[f] && r[f] !== 'UNKNOWN';
const checks = [
  ['แคมเปญ', 'เป้าหมายแคมเปญ (objective)', 'campaigns', C, c => c.objective], ['แคมเปญ', 'วิธีประมูล', 'campaigns', C, c => c.bid_strategy || A.some(a => a.bid_strategy)],
  ['แคมเปญ', 'จำนวนคนที่เห็นและความถี่', 'reach', got.filter(g => g.kind === 'reach' && g.level === 'campaign').flatMap(g => g.data), r => Number(r.reach) > 0],
  ['กลุ่มโฆษณา', 'หาคนแบบไหน (optimization goal)', 'adset_setup', A, a => a.optimization_goal], ['กลุ่มโฆษณา', 'สถานะเรียนรู้', 'adset_setup', A, a => a.learning_stage_info?.status], ['กลุ่มโฆษณา', 'กลุ่มเป้าหมาย', 'adset_setup', A, a => a.targeting], ['กลุ่มโฆษณา', 'พาคนไปที่ไหน (destination)', 'adset_setup', A, a => a.destination_type && a.destination_type !== 'UNDEFINED'],
  ['โฆษณา', 'รูปตัวอย่าง', 'ads', O, a => a.creative?.thumbnail_url], ['โฆษณา', 'หัวข้อ', 'ad_creative', D, d => d.title], ['โฆษณา', 'ข้อความ', 'ad_creative', D, d => d.body], ['โฆษณา', 'รูปแบบ (รูป / วิดีโอ / สไลด์)', 'ad_creative', D, d => d.format], ['โฆษณา', 'ปุ่ม (call to action)', 'ad_creative', D, d => d.cta], ['โฆษณา', 'ลิงก์ปลายทาง', 'ad_creative', D, d => d.link_url], ['โฆษณา', 'โพสต์ต้นทาง', 'ad_creative', D, d => d.post_id],
  ['โฆษณา', 'คะแนนคุณภาพ', 'ad_quality', Q, rk('quality_ranking')], ['โฆษณา', 'คะแนนความน่าสนใจ', 'ad_quality', Q, rk('engagement_rate_ranking')], ['โฆษณา', 'คะแนนทำให้เกิดผล', 'ad_quality', Q, rk('conversion_rate_ranking')], ['โฆษณา', 'การดูวิดีโอ', 'ad_video', V, r => total(r.video_play_actions) > 0],
  ['ยอด', 'คลิกลิงก์', 'insights', ins, r => Number(r.inline_link_clicks) > 0], ['ยอด', 'มูลค่าเป็นเงิน (ใช้คิด ROAS)', 'insights', ins, r => (r.action_values || []).length],
  ['แชทแยกตาม', 'อายุและเพศ', 'age_gender', R('age_gender'), hasChat], ['แชทแยกตาม', 'ตำแหน่งที่แสดง', 'placement', R('placement'), hasChat], ['แชทแยกตาม', 'จังหวัด', 'region', R('region'), hasChat], ['แชทแยกตาม', 'ช่วงเวลา', 'hour', R('hour'), hasChat]
];
out[0].json.coverage = checks.map(([group, label, kind, rows, ok]) => ({ group, label, have: rows.filter(ok).length, total: rows.length, error: got.find(g => g.kind === kind && g.error)?.error || null }));
return out;` }, { executeOnce: true });
  W.sb('Send Meta Details', [1980, Y], 'POST', 'ingest/meta/details', '={{ JSON.stringify($json) }}');
  W.node('Summarize Meta Sync', 'n8n-nodes-base.code', 2, [2200, Y], { jsCode: `const sent = $('Map Meta Rows').all().map(x => x.json), ctx = $('Meta Run Context').first().json, errors = sent[0]?.errors || [];
// ทุกคำขอพลาดด้วยเหตุเดียวกัน (เช่น Meta ปิดกั้นแอป) → บอกครั้งเดียว ไม่ไล่ทีละชุด
const why = [...new Set(errors.map(x => x.slice(x.indexOf(': ') + 2)))], allFailed = errors.length === $('Build Meta Requests').all().length && why.length === 1;
const text = allFailed ? 'Meta ปฏิเสธทุกคำขอ (' + errors.length + ' ชุด): ' + why[0] + (/access blocked/i.test(why[0]) ? ' · Meta ปิดกั้นแอปหรือ token ให้ดูแจ้งเตือนใน App Dashboard ก่อนรันใหม่' : '') : 'ดึงไม่ครบ ' + errors.length + ' ชุด · ' + errors.slice(0, 6).join(' | ');
return [{ json: { platform: 'meta', account_id: '', from: ctx.from, to: ctx.to, status: errors.length ? 'failed' : 'success', error: errors.length ? text : null, rows_upserted: sent.reduce((s, x) => s + x.rows.length, 0) } }];` }, { executeOnce: true });
  W.sb('Complete Meta Sync', [2420, Y], 'POST', 'ingest/complete', '={{ JSON.stringify($json) }}');
  W.link('Manual Run (Meta)', 'Workflow Config'); W.link('Daily 07:30 (Meta)', 'Workflow Config');
  W.chain('Workflow Config', 'Meta Run Context', 'Meta Enabled?');
  W.link('Meta Enabled?', 'Build Meta Requests', 0); W.link('Meta Enabled?', 'Meta Disabled', 1);
  W.chain('Build Meta Requests', 'Fetch Meta Data', 'Map Meta Rows', 'Send Meta Rows', 'Map Meta Details', 'Send Meta Details', 'Summarize Meta Sync', 'Complete Meta Sync');
  W.sticky('Note Meta', [-40, -160], 2640, 320, 4, `## ⚙️ W7 Meta Sync · บัญชีจริง อ่านอย่างเดียว (ทุกคำขอไป Meta เป็น GET ห้ามเปลี่ยนเป็น POST)
ก่อนรัน: 1) credential **Facebook Graph account** (Facebook Graph API) ใส่ System User token ที่มีแค่ **ads_read** 2) **meta_ad_account_ids** = เลขบัญชีคั่นด้วยจุลภาค (ใส่ใน n8n เท่านั้น ไม่เขียนลง repo) 3) ตั้ง Error Workflow เป็น W5
- **meta_result_action_types** = action ที่นับเป็น Results (ค่าเริ่มต้น: เริ่มแชท) · ดูชื่อ action จริงได้ที่หน้าเว็บ ข้อมูลโฆษณา → Meta
- **enable_meta_details** = ดึงการตั้งค่าแคมเปญ โฆษณาแต่ละชิ้น จำนวนคนที่เห็น อายุ/เพศ ตำแหน่ง จังหวัด ช่วงเวลา คุณภาพ วิดีโอ ด้วย (ปิดได้ถ้าช้าหรือชน rate limit)
- ชุดไหนหรือบัญชีไหนดึงไม่ได้ ที่เหลือยังเข้าเว็บ และรอบนั้นขึ้นว่าไม่สำเร็จพร้อมชื่อชุด · ปิดงานด้วย **enable_meta** = false`);
  built.w7 = W.done('w7-meta.json');
  // คำตอบแบบแบ่งหน้าของ Meta อาจมี access token อยู่ในลิงก์หน้าถัดไป จึงไม่เก็บข้อมูลของรอบที่สำเร็จไว้ใน n8n
  built.w7.settings.saveDataSuccessExecution = 'none';
  fs.writeFileSync(path.join(SEPARATE_DIR, 'w7-meta.json'), JSON.stringify(built.w7, null, 2) + '\n');
}

// =====================================================================
// W8 Meta Weekly AI — วง AI เดียวกับ W3 แต่ข้อมูล prompt และกฎเป็นของ Meta · ไม่ต่อ Meta เลย (อ่านจากเว็บ ส่งการ์ดเข้าเว็บ)
// =====================================================================
{
  const W = workflow('wf21-w8', 'Smartboss Ads 2.1 - W8 Meta Weekly AI');
  const M = require('./code/w8-meta-proposals.js'), str = { type: 'string' };
  const code = CODE_HEAD('w3-proposals.js + w8-meta-proposals.js') + moduleCode('w3-proposals.js') + '\n' + moduleCode('w8-meta-proposals.js').replace(/^const \{[^}]*\} = require\('\.\/w3-proposals\.js'\);\r?\n/m, '');
  if (/require\(/.test(code)) throw new Error('W8: โค้ดยังมี require (Code node ใช้ไม่ได้)');
  const Y = 300;
  W.node('Manual Run (Meta AI)', 'n8n-nodes-base.manualTrigger', 1, [0, 200], {});
  W.node('Weekly Monday 08:30 (Meta)', 'n8n-nodes-base.scheduleTrigger', 1.2, [0, 400], { rule: { interval: [{ field: 'weeks', weeksInterval: 1, triggerAtDay: [1], triggerAtHour: 8, triggerAtMinute: 30 }] } });
  W.node('Workflow Config', 'n8n-nodes-base.set', 3.4, [220, Y], config([
    ['smartboss_base_url', BASE_URL, 'string'],
    // 30 วันเต็มถึงเมื่อวาน · ถ้าเปลี่ยนเป็นค่าอื่นนอกจาก 7 / 30 / 90 จะไม่มีค่า "เห็นซ้ำกี่ครั้ง" (Meta ให้มาเป็นช่วงตายตัว)
    ['analysis_days', 30, 'number'],
    ['enable_meta_ai', true, 'boolean'],
    ['meta_write_mode', 'simulate', 'string'],
    ['max_revisions', 2, 'number'],
    ['star_score', 80, 'number'],
    ['min_score', 50, 'number'],
    ['max_change_pct', 30, 'number'],
    ['min_clicks', 30, 'number'],
    ['max_cards', 10, 'number']
  ]));
  W.node('Get Meta Report', 'n8n-nodes-base.httpRequest', 4.4, [440, Y], {
    method: 'GET', url: `={{ ${CFG}.smartboss_base_url }}/api/agent/ads/report?platform=meta&from={{ $now.setZone('Asia/Bangkok').minus({ days: ${CFG}.analysis_days }).toFormat('yyyy-MM-dd') }}&to={{ $now.setZone('Asia/Bangkok').minus({ days: 1 }).toFormat('yyyy-MM-dd') }}`, ...SB, options: {}
  }, SB_CRED);
  W.node('Get Meta Compare', 'n8n-nodes-base.httpRequest', 4.4, [660, Y], {
    method: 'GET', url: `={{ ${CFG}.smartboss_base_url }}/api/agent/ads/compare?platform=meta`, ...SB, options: {}
  }, SB_CRED);
  W.node('Build AI Input', 'n8n-nodes-base.code', 2, [880, Y], { jsCode: `${code}
const cfg = ${CFG};
const out = buildMetaInput($('Get Meta Report').first().json, $('Get Meta Compare').first().json, { max_change_pct: cfg.max_change_pct });
if (cfg.enable_meta_ai === false || String(cfg.enable_meta_ai) === 'false') out.skip_reason = 'ปิด AI ของ Meta ไว้ใน Workflow Config (enable_meta_ai = false)';
return [{ json: out }];` });
  W.node('Enough Data?', 'n8n-nodes-base.if', 2.2, [1100, Y], IF('go', '={{ !$json.skip_reason }}'));
  W.sb('Post Skip Message', [1320, Y + 520], 'POST', 'messages', `={{ JSON.stringify({ text: '🤖 AI รายสัปดาห์ของ Meta ไม่ได้ทำงาน: ' + $json.skip_reason }) }}`);
  W.link('Manual Run (Meta AI)', 'Workflow Config'); W.link('Weekly Monday 08:30 (Meta)', 'Workflow Config');
  W.chain('Workflow Config', 'Get Meta Report', 'Get Meta Compare', 'Build AI Input', 'Enough Data?');
  W.link('Enough Data?', 'Post Skip Message', 1);
  aiLoop(W, Y, { code, prompts: { analyst: 'meta-analyst.md', optimizer: 'meta-optimizer.md' }, checkFn: 'checkMetaProposals',
    optSchema: optimizerSchema(M.META_TYPES, M.META_REF_SOURCES, { campaign_id: str, adset_id: str, ad_id: str, proposed_amount: { type: 'number' } }) });

  const C2 = Y - 20, S2 = Y + 260;
  W.node('Split Cards', 'n8n-nodes-base.splitOut', 1, [3160, C2], { fieldToSplitOut: 'cards', options: {} });
  W.sb('Create Approval Card', [3380, C2], 'POST', 'proposals', `={{ JSON.stringify({ ...$json, simulated: ${CFG}.meta_write_mode !== 'live', validated_by_google: false, evidence: [...($json.evidence || []), ...(${CFG}.meta_write_mode !== 'live' ? [{ label: '🧪 จำลอง', value: 'ยังไม่ได้ส่งคำสั่งให้ Meta ตรวจ กดอนุมัติแล้วยังไม่แก้จริง' }] : [])] }) }}`, { onError: 'continueRegularOutput' });
  W.node('Build Summary', 'n8n-nodes-base.code', 2, [3160, S2], { jsCode: `// บทสรุปรายสัปดาห์ของ Meta
const r = $input.first().json, input = $('Build AI Input').first().json;
const ran = n => { try { return $(n).isExecuted ? $(n).all().map(i => i.json) : []; } catch (e) { return []; } };
const made = ran('Create Approval Card'), created = made.filter(x => x.ok), refused = made.filter(x => !x.ok);
const line = c => \`• \${c.target_name || c.campaign_name || ''} (คะแนน \${c.score})\`;
const body = [
  r.analyst_summary ? 'ภาพรวม: ' + r.analyst_summary : null,
  input.ai_input.rules.can_propose ? \`ส่งการ์ดขออนุมัติ \${created.length} ใบ\` + (${CFG}.meta_write_mode === 'live' ? '' : ' · ยังไม่แก้ Meta จริง (โหมดจำลอง)') : 'ไม่มีโฆษณา Meta ที่เปิดอยู่ จึงไม่มีอะไรให้เสนอปรับ',
  input.stale_accounts ? \`ไม่ได้วิเคราะห์ \${input.stale_accounts} บัญชี เพราะ W7 ดึงข้อมูลไม่ได้มาเกิน 3 วัน\` : null,
  refused.length ? \`เว็บไม่รับการ์ด \${refused.length} ใบ (เช่น มีคำขอเดิมค้างอยู่)\` : null,
  r.discarded.length ? \`ไม่ส่ง (คะแนนต่ำ/เกินจำนวน) \${r.discarded.length} ข้อ\\n\` + r.discarded.map(line).join('\\n') : null,
  r.rejected.length ? \`ตีกลับเพราะผิดกฎ \${r.rejected.length} ข้อ\\n\` + r.rejected.map(x => \`• \${x.reason}\`).join('\\n') : null,
  \`AI ทำ \${r.rounds} รอบ\${r.max_revisions_reached ? ' (ครบเพดานแล้ว)' : ''}\`
].filter(Boolean).join('\\n\\n');
const p = input.ai_input.period || {};
return [{ json: { platform: 'meta', customer_id: '', period_from: p.from, period_to: p.to, title: '🤖 สรุป AI รายสัปดาห์ · Meta', body, notify: true, highlights: [] } }];` });
  W.sb('Post Weekly Summary', [3380, S2], 'POST', 'summaries', '={{ JSON.stringify($json) }}');
  W.node('Max Revisions Reached?', 'n8n-nodes-base.if', 2.2, [3160, S2 + 240], IF('mr', '={{ !!$json.max_revisions_reached }}'));
  W.sb('Post Max Revisions Alert', [3380, S2 + 240], 'POST', 'messages', "={{ JSON.stringify({ text: ('⚠️ Meta: AI แก้ข้อเสนอครบ ' + $json.max_revisions + ' รอบแล้ว แต่ยังไม่ผ่าน Reviewer ' + ($json.reviewer_failed || []).length + ' ข้อ\\n' + ($json.reviewer_failed || []).map(f => '• ' + f.comment).join('\\n')).slice(0, 3900) }) }}");
  W.link('Check Proposals', 'Split Cards'); W.link('Split Cards', 'Create Approval Card');
  W.link('Check Proposals', 'Build Summary'); W.link('Build Summary', 'Post Weekly Summary');
  W.link('Check Proposals', 'Max Revisions Reached?'); W.link('Max Revisions Reached?', 'Post Max Revisions Alert', 0);
  W.sticky('Note Config', [-40, -60], 660, 230, 4, `## ⚙️ W8 Meta Weekly AI
- ใช้ข้อมูลที่ W7 ดึงไว้บนเว็บ **ไม่ต่อ Meta เอง** จึงไม่ต้องใส่เลขบัญชีหรือ token ที่นี่
- ข้อมูลเก่าเกิน 3 วัน = ไม่เรียก AI · ผูก credential OpenAI ที่ node OpenAI Model ทั้ง 3 ตัว
- **enable_meta_ai** = false เพื่อหยุดงานนี้ · ค่าอื่นความหมายเดียวกับ W3`);
  W.sticky('Note AI Zone', [1260, -60], 1440, 700, 6, `## 🟪 วง AI เดียวกับ Google (W3) · อ่านอย่างเดียว ไม่มี tool
ต่างกันที่ prompt: ผลลัพธ์ของ Meta คือ **คนเริ่มแชท** ไม่ใช่ลูกค้า และชุดที่ไม่ได้ตั้งให้หาคนทักแชท ห้ามตัดสินจากราคาต่อแชท`);
  W.sticky('Note Check', [2880, -100], 760, 740, 3, `## 🟥 ไม่มี AI: ตรวจกฎ → การ์ด (ไม่แก้ Meta)
เสนอได้ 4 แบบ: ปรับงบแคมเปญ / ปรับงบชุดโฆษณา (±30%) / หยุดชุดโฆษณา / หยุดโฆษณา · เฉพาะที่เปิดอยู่
คะแนนหักเหมือน Google + หัก 20 ถ้าชุดไม่ได้ตั้งหาแชท (คำขอหยุด) หรือ Meta ยังเรียนรู้อยู่ (คำขอปรับงบ) · ทุกใบต้องกดอนุมัติ แล้ว **W4** รับช่วงต่อ`);
  built.w8 = W.done('w8-meta-ai.json');
}

// =====================================================================
// W9 AI ตัวแนะนำรวม — อ่านผลของ W3 + W8 จากเว็บ → AI 1 ตัว → โค้ดตรวจ → ข้อความเข้าแชท
// ไม่สร้างการ์ด ไม่ต่อ Google / Meta
// =====================================================================
{
  const W = workflow('wf21-w9', 'Smartboss Ads 2.1 - W9 Weekly Advisor');
  const code = CODE_HEAD('w9-advisor.js') + moduleCode('w9-advisor.js'), Y = 300, str = { type: 'string' };
  const day = d => `{{ $now.setZone('Asia/Bangkok').minus({ days: ${d} }).toFormat('yyyy-MM-dd') }}`;
  W.node('Manual Run (Advisor)', 'n8n-nodes-base.manualTrigger', 1, [0, 200], {});
  W.node('Weekly Monday 09:00 (Advisor)', 'n8n-nodes-base.scheduleTrigger', 1.2, [0, 400], { rule: { interval: [{ field: 'weeks', weeksInterval: 1, triggerAtDay: [1], triggerAtHour: 9 }] } });
  W.node('Workflow Config', 'n8n-nodes-base.set', 3.4, [220, Y], config([
    ['smartboss_base_url', BASE_URL, 'string'],
    ['customer_id', '', 'string'],
    ['analysis_days', 30, 'number'],
    ['enable_advisor', true, 'boolean']
  ]));
  W.node('Get Weekly Review', 'n8n-nodes-base.httpRequest', 4.4, [440, Y], {
    method: 'GET', url: `={{ ${CFG}.smartboss_base_url }}/api/agent/ads/weekly-review?customer_id={{ String(${CFG}.customer_id || '').replace(/-/g, '') }}&from=${day(CFG + '.analysis_days')}&to=${day(1)}`, ...SB, options: {}
  }, SB_CRED);
  W.node('Build Advisor Input', 'n8n-nodes-base.code', 2, [660, Y], { jsCode: `${code}
const cfg = ${CFG};
const out = buildAdvisorInput($input.first().json);
if (cfg.enable_advisor === false || String(cfg.enable_advisor) === 'false') out.skip_reason = 'ปิดไว้ใน Workflow Config (enable_advisor = false)';
return [{ json: out }];` });
  W.node('Anything To Review?', 'n8n-nodes-base.if', 2.2, [880, Y], IF('go', '={{ !$json.skip_reason }}'));
  W.sb('Post Nothing To Review', [1100, Y + 520], 'POST', 'messages', `={{ JSON.stringify({ text: '🧭 ไม่มีภาพรวมสัปดาห์นี้: ' + $json.skip_reason }) }}`);
  // AI ล้ม → ไปต่อ แล้ว Check Advice เขียนข้อความจากตัวเลขจริงแทน
  W.node('AI Advisor', '@n8n/n8n-nodes-langchain.chainLlm', 1.9, [1100, Y], { promptType: 'define', text: '=' + prompt('advisor.md') + '\n\nข้อมูล (JSON):\n{{ JSON.stringify($json.ai_input) }}', hasOutputParser: true, batching: {} }, { retryOnFail: true, maxTries: 2, waitBetweenTries: 3000, onError: 'continueRegularOutput' });
  W.node('OpenAI Model (Advisor)', '@n8n/n8n-nodes-langchain.lmChatOpenAi', 1.3, [1040, Y + 240], { model: { __rl: true, mode: 'id', value: AI_MODEL }, responsesApiEnabled: false, options: {} });
  W.node('Advisor JSON Schema', '@n8n/n8n-nodes-langchain.outputParserStructured', 1.3, [1260, Y + 240], { schemaType: 'manual', autoFix: false, inputSchema: JSON.stringify({ type: 'object', properties: { google_th: str, meta_th: str,
    do_first: { type: 'array', maxItems: 3, items: { type: 'object', properties: { text_th: str, card_ref: { type: ['integer', 'null'] } }, required: ['text_th', 'card_ref'] } },
    unclear_th: { type: 'array', maxItems: 1, items: str } }, required: ['google_th', 'meta_th', 'do_first', 'unclear_th'] }, null, 2) });
  W.node('Check Advice', 'n8n-nodes-base.code', 2, [1480, Y], { jsCode: `${code}
const r = checkAdvice($('Build Advisor Input').first().json.ai_input, $input.first().json.output);
return [{ json: { ...r.summary, dropped: r.dropped } }];` });
  W.sb('Post Weekly Advice', [1700, Y], 'POST', 'summaries', '={{ JSON.stringify($json) }}');
  W.link('Manual Run (Advisor)', 'Workflow Config'); W.link('Weekly Monday 09:00 (Advisor)', 'Workflow Config');
  W.chain('Workflow Config', 'Get Weekly Review', 'Build Advisor Input', 'Anything To Review?', 'AI Advisor', 'Check Advice', 'Post Weekly Advice');
  W.link('Anything To Review?', 'Post Nothing To Review', 1);
  W.link('OpenAI Model (Advisor)', 'AI Advisor', 0, 'ai_languageModel'); W.link('Advisor JSON Schema', 'AI Advisor', 0, 'ai_outputParser');
  W.sticky('Note Advisor', [420, -100], 1500, 260, 6, `## 🧭 แถว 7 · AI ตัวแนะนำรวม (อ่านอย่างเดียว)
อ่านผลของ AI Google (08:00) และ AI Meta (08:30) แล้วส่งคำแนะนำ **1 ข้อความ** เข้าแชททุกวันจันทร์ 09:00
- **ไม่สร้างการ์ด ไม่แตะโฆษณา** ไม่ต่อ Google / Meta เลย
- โค้ดตรวจทุกตัวเลขและทุกการ์ดที่อ้าง ส่วนที่ไม่ผ่านใช้ข้อความจากตัวเลขจริงแทน
- ห้ามบอกว่าฝั่งไหนคุ้มกว่า หรือให้ย้ายงบข้ามฝั่ง เพราะนับผลคนละแบบ
- ปิดด้วย **enable_advisor** = false`);
  built.w9 = W.done('w9-advisor.json');
}

// เว็บแผนฟรีหลับเมื่อไม่มีคนใช้ 15 นาที แล้วตอบ 502/503 ระหว่างตื่น · ปลุกให้ตื่นก่อนเริ่มงาน ไม่งั้นงานตั้งเวลาล้มทุกรอบ
const WAKE = { jsCode: `const url = ${CFG}.smartboss_base_url + '/health', stop = Date.now() + 150000;
while (true) {
  try { const r = await this.helpers.httpRequest({ method: 'GET', url, json: true, timeout: 60000 }); if (r && r.ok) break; } catch (e) {}
  // ปลุกไม่ขึ้นก็ปล่อยให้งานทำต่อ จะได้เห็น error จริงที่ node ที่ส่งข้อมูล
  if (Date.now() > stop) break;
  await new Promise(done => setTimeout(done, 5000));
}
return $input.all();` };

// =====================================================================
// ไฟล์หลัก — ทุกงานในไฟล์เดียว (import ครั้งเดียว) · W5 ต้องแยกเพราะเป็น Error Workflow
// ทุก trigger → Workflow Config (จุดตั้งค่าจุดเดียว) → Wake Web (ปลุกเว็บ) → Route Job (ดูว่า trigger ไหนทำงาน) → แถวของงานนั้น
// ชื่อ node ที่ซ้ำกันเติมชื่อโซน แล้วแก้ $('ชื่อ') ให้ตาม
// =====================================================================
const ZONES = [['w1', 'Sync', 'Google Sync'], ['w3', 'AI', 'Google AI'], ['w7', 'Meta Sync', 'Meta Sync'], ['w8', 'Meta', 'Meta AI'], ['w6', 'GA4', 'GA4'], ['w4', 'Execute', 'Approval'], ['w9', 'Advisor', 'Advisor']];
const renameMaps = {};
{
  const uid = n => crypto.createHash('md5').update('wf21-all:' + n).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*/, '$1-$2-$3-$4-$5');
  const CONFIG = 'Workflow Config', isSticky = n => n.type.includes('stickyNote');
  const isTrigger = n => /Trigger$|\.webhook$/.test(n.type);
  const owners = {};
  for (const [k] of ZONES) for (const n of built[k].nodes) (owners[n.name] = owners[n.name] || []).push(k);
  // ซ้ำเฉพาะ W3 กับ W8: W3 ใช้ชื่อเดิม เติม (Meta) ที่ W8
  const clash = (k, name) => name !== CONFIG && owners[name].length > 1 && !(k === 'w3' && owners[name].every(o => o === 'w3' || o === 'w8'));
  for (const [k, zone] of ZONES) renameMaps[k] = Object.fromEntries(built[k].nodes.filter(n => clash(k, n.name)).map(n => [n.name, `${n.name} (${zone})`]));
  const fixRefs = (v, map) => {
    if (typeof v === 'string') { for (const [a, b] of Object.entries(map)) for (const [l, r] of [["$('", "')"], ['$("', '")'], ["ran('", "')"]]) v = v.split(l + a + r).join(l + b + r); return v; }
    if (Array.isArray(v)) return v.map(x => fixRefs(x, map));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([key, x]) => [key, fixRefs(x, map)]));
    return v;
  };
  const top = n => n.position[1], bottom = n => n.position[1] + (isSticky(n) ? n.parameters.height : 120);
  const nodes = [], connections = {}, hub = [], routes = [], settings = new Map();
  let y0 = 0;
  for (const [k, , label] of ZONES) {
    const wf = JSON.parse(JSON.stringify(built[k])), map = renameMaps[k], to = n => map[n] || n;
    // n8n ให้มี Manual Trigger ได้ 1 ตัวต่อ workflow ตอน import จะทิ้งตัวที่เกินเงียบๆ → ไฟล์หลักไม่ใช้เลย กดรันเองจาก node ตั้งเวลาของแต่ละแถวได้
    const manual = new Set(wf.nodes.filter(n => n.type.endsWith('.manualTrigger')).map(n => n.name));
    wf.nodes = wf.nodes.filter(n => !manual.has(n.name.replace(/^Note: /, '')));
    for (const m of manual) delete wf.connections[m];
    for (const a of wf.nodes.find(n => n.name === CONFIG).parameters.assignments.assignments) {
      const old = settings.get(a.name);
      if (old && String(old.value) !== String(a.value)) throw new Error(`ค่า ${a.name} ของ ${k} ไม่ตรงกับงานอื่น รวมเป็นจุดเดียวไม่ได้`);
      settings.set(a.name, a);
    }
    // node ก่อนถึง Config (trigger, ตรวจลายเซ็น) ย้ายไปรวมซ้ายมือ · Config ของแต่ละงานตัดทิ้ง
    const before = new Set(wf.nodes.filter(isTrigger).map(n => n.name));
    const nextOf = n => (wf.connections[n]?.main || []).flat().map(t => t.node);
    for (const n of before) for (const t of nextOf(n)) if (t !== CONFIG) before.add(t);
    const start = nextOf(CONFIG);
    if (start.length !== 1) throw new Error(`${k}: ต่อจาก Workflow Config ต้องมี node เดียว`);
    routes.push({ label, start: to(start[0]), from: Object.keys(wf.connections).filter(n => nextOf(n).includes(CONFIG)).map(to) });
    const inHub = n => before.has(n.name.replace(/^Note: /, ''));
    const drop = n => n.name === CONFIG || n.name === 'Note: ' + CONFIG || n.name === 'Note Config';
    const row = wf.nodes.filter(n => !inHub(n) && !drop(n));
    const minY = Math.min(...row.map(top)), maxY = Math.max(...row.map(bottom));
    for (const n of row) nodes.push({ ...fixRefs(n, map), id: uid(k + ':' + n.name), name: to(n.name), position: [n.position[0], n.position[1] + y0 - minY] });
    const lane = wf.nodes.filter(n => before.has(n.name));
    const laneOf = n => [n, ...nextOf(n.name).filter(t => t !== CONFIG).flatMap(t => laneOf(lane.find(x => x.name === t)))];
    for (const n of lane.filter(isTrigger)) hub.push(laneOf(n).map(x => ({ ...fixRefs(x, map), id: uid(k + ':' + x.name), name: to(x.name), text: wf.nodes.find(s => s.name === 'Note: ' + x.name).parameters.content })));
    for (const [from, c] of Object.entries(wf.connections)) {
      if (from === CONFIG) continue;
      connections[to(from)] = Object.fromEntries(Object.entries(c).map(([t, outs]) => [t, outs.map(o => o.map(x => ({ ...x, node: to(x.node) })))]));
    }
    y0 += maxY - minY + 360;
  }
  // ---------- ซ้ายมือ: trigger ทั้งหมด → Config → Route ----------
  const STEP = 260, hubTop = Math.round(y0 / 2 - hub.length * STEP / 2), mid = hubTop + Math.round((hub.length - 1) * STEP / 2);
  const note = (n, content, color) => nodes.push({ id: uid('note:' + n.name), name: 'Note: ' + n.name, type: 'n8n-nodes-base.stickyNote', typeVersion: 1, position: [n.position[0] - 10, n.position[1] + 130], parameters: { content, width: 210, height: 100, color } });
  hub.forEach((line, i) => line.forEach(({ text, ...n }, j) => { const x = { ...n, position: [-1840 + (j - Math.max(0, line.length - 2)) * 240, hubTop + i * STEP] }; nodes.push(x); note(x, text, 5); }));
  const FIRST = ['smartboss_base_url', 'customer_id', 'login_customer_id', 'meta_ad_account_ids', 'ga4_property_id', 'gtm_container_id', 'google_write_mode', 'meta_write_mode', 'meta_allowed_account_ids', 'kill_switch', 'enable_sync', 'enable_ai', 'enable_meta', 'enable_meta_ai', 'enable_ga4', 'enable_advisor'];
  for (const f of FIRST) if (!settings.has(f)) throw new Error('ไม่มีค่า ' + f);
  const cfg = { id: uid(CONFIG), name: CONFIG, type: 'n8n-nodes-base.set', typeVersion: 3.4, position: [-1240, mid], parameters: config([...new Set([...FIRST, ...settings.keys()])].map(k => { const a = settings.get(k); return [k, a.value, a.type]; }).concat([['started_by', '={{ $prevNode.name }}', 'string']])) };
  const route = { id: uid('Route Job'), name: 'Route Job', type: 'n8n-nodes-base.switch', typeVersion: 3.2, position: [-720, mid], parameters: { mode: 'rules', rules: { values: routes.map((r, i) => ({ ...IF('rt' + i, `={{ ${JSON.stringify(r.from).replace(/"/g, "'")}.includes($json.started_by) }}`), options: undefined, renameOutput: true, outputKey: r.label })) }, options: {} } };
  const wake = { id: uid('Wake Web'), name: 'Wake Web', type: 'n8n-nodes-base.code', typeVersion: 2, position: [-980, mid], parameters: WAKE };
  nodes.push(cfg, wake, route);
  note(wake, NODE_NOTES['Wake Web'], 4);
  note(cfg, '⚙️ ตั้งค่าทุกอย่างที่นี่ที่เดียว ใช้ร่วมกันทุกงาน', 4); note(route, '🔀 ดูว่าใครเรียก แล้วส่งไปแถวของงานนั้น', 4);
  connections[CONFIG] = { main: [[{ node: 'Wake Web', type: 'main', index: 0 }]] };
  connections['Wake Web'] = { main: [[{ node: 'Route Job', type: 'main', index: 0 }]] };
  connections['Route Job'] = { main: routes.map(r => [{ node: r.start, type: 'main', index: 0 }]) };
  nodes.push({ id: uid('Note All'), name: 'Note All In One', type: 'n8n-nodes-base.stickyNote', typeVersion: 1, position: [-1900, hubTop - 700],
    parameters: { color: 4, width: 1160, height: 640, content: `## 📦 Smartboss Ads 2.1 · ไฟล์หลัก (Google + Meta + GA4)
**ใส่ค่าที่ Workflow Config ที่เดียว**
1. **smartboss_base_url** ลิงก์หน้าเว็บ ไม่มี / ท้าย
2. **customer_id** เลขบัญชี Google Ads 10 หลัก · **login_customer_id** ใส่เมื่อเข้าผ่าน MCC
3. **meta_ad_account_ids** เลขบัญชี Meta คั่นด้วย , · **ga4_property_id** · **gtm_container_id** (ไม่มีเว้นว่างได้)

**กดรันเอง:** กดปุ่ม Execute ที่ node ตั้งเวลาของแถวที่ต้องการ (เช่น Daily 06:00) · ห้ามแก้ช่อง **started_by** (ใช้เลือกแถว)

**ปิดทีละงาน** (ห้ามใช้ปิด node แทน): enable_sync · enable_ai · enable_meta · enable_meta_ai · enable_ga4 · enable_advisor · **kill_switch** = true หยุดปุ่มอนุมัติทั้งหมด

**7 แถวจากบนลงล่าง:** Google ดึงข้อมูล → Google AI → Meta ดึงข้อมูล → Meta AI → GA4 → กดอนุมัติ → AI แนะนำรวม
- **google_write_mode** = simulate ยังไม่แก้โฆษณาจริง · จุดเดียวที่แก้ Google ได้คือ **Mutate Google Ads** ไม่มีเส้นจาก AI
- **meta_write_mode** = simulate เช่นกัน · จุดเดียวที่แก้ Meta ได้คือ **Write Meta Ads** ต้องใส่บัญชีใน meta_allowed_account_ids ก่อน
- **Settings ของ workflow → Timezone ต้องเป็น Asia/Bangkok** (วาง/import ลง workflow เดิมแล้วค่านี้ไม่ตามมา งานจะรันผิดเวลา)
- **Compute Signature** ต้องเลือก credential ชนิด **Crypto** (Hmac Secret = SMARTBOSS_WEBHOOK_SECRET ของเว็บ)
- ไม่เก็บ log ของรอบที่สำเร็จ เพราะคำตอบของ Meta อาจมี token ติดมา (ผลทุกคำขอดูได้ในหน้าเว็บ)
- **W5 Error import แยก** แล้วตั้งเป็น Error Workflow ใน Settings ของไฟล์นี้
- สร้างด้วย build.js ถ้าแก้ใน n8n ต้องกลับมาแก้ที่ build.js ด้วย` } });
  const wf = JSON.parse(JSON.stringify({ name: 'Smartboss Ads 2.1 - All in one (Google + Meta + GA4)', nodes, connections, active: false, settings: { executionOrder: 'v1', timezone: 'Asia/Bangkok', saveDataSuccessExecution: 'none' }, pinData: {}, meta: { templateCredsSetupCompleted: false }, tags: [] }));
  fs.writeFileSync(path.join(OUT_DIR, 'w-all-in-one.json'), JSON.stringify(wf, null, 2) + '\n');
  built.all = wf;
}
// node ของงาน Sync ให้ W5 รู้ว่าเป็นการ sync ที่ล้ม แม้ชื่อ workflow ไม่มีคำว่า W1 Sync
// Workflow Config ใช้ร่วมกันทุกงานในไฟล์หลัก จึงไม่นับ (ไม่งั้นงานอื่นล้มที่นี่จะกลายเป็น sync ล้ม)
const SYNC_NODE_NAMES = built.w1.nodes.filter(n => !n.type.includes('stickyNote') && n.name !== 'Workflow Config' && !/Change History$/.test(n.name)).map(n => renameMaps.w1[n.name] || n.name);

// =====================================================================
// W5 Error — error workflow ของ W1 / W3 / W4
// =====================================================================
{
  const W = workflow('wf21-w5', 'Smartboss Ads 2.1 - W5 Error');
  const Y = 300;
  W.node('Error Trigger', 'n8n-nodes-base.errorTrigger', 1, [0, Y], {});
  W.node('Workflow Config', 'n8n-nodes-base.set', 3.4, [220, Y], config([['smartboss_base_url', BASE_URL, 'string']]));
  W.node('Wake Web', 'n8n-nodes-base.code', 2, [440, Y], WAKE);
  W.node('Format Error', 'n8n-nodes-base.code', 2, [660, Y], { jsCode: `const e = $('Error Trigger').first().json;
const wf = e.workflow?.name || 'workflow';
const node = e.execution?.lastNodeExecuted || e.trigger?.error?.node?.name || '-';
const message = String(e.execution?.error?.message || e.trigger?.error?.message || 'ไม่ทราบสาเหตุ').slice(0, 500);
// sync ล้ม = workflow ชื่อ W1 Sync หรือ node ที่ล้มเป็นของงาน Sync (ไฟล์รวม)
const SYNC_NODES = new Set(${JSON.stringify(SYNC_NODE_NAMES)});
return [{ json: { workflow: wf, node, message, is_sync: /W1 Sync/.test(wf) || SYNC_NODES.has(node), text: \`⚠️ \${wf} ล้มเหลวที่ node "\${node}"\\n\${message}\${e.execution?.id ? '\\nexecution ' + e.execution.id : ''}\` } }];` });
  W.node('Sync Workflow?', 'n8n-nodes-base.if', 2.2, [880, Y], IF('sy', '={{ $json.is_sync }}'));
  W.sb('Mark Sync Failed', [1100, Y - 120], 'POST', 'ingest/complete', "={{ JSON.stringify({ platform: 'google', status: 'failed', error: $json.node + ': ' + $json.message }) }}");
  W.sb('Post Error In Chat', [1100, Y + 120], 'POST', 'messages', '={{ JSON.stringify({ text: $json.text }) }}');
  W.chain('Error Trigger', 'Workflow Config', 'Wake Web', 'Format Error', 'Sync Workflow?');
  W.link('Sync Workflow?', 'Mark Sync Failed', 0); W.link('Sync Workflow?', 'Post Error In Chat', 1);
  W.sticky('Note Error', [-40, -60], 1340, 280, 2, `## 🟧 W5 Error: แจ้งเมื่อ W1 / W3 / W4 ล้มเหลว
ตั้ง workflow นี้เป็น **Error Workflow** ใน Settings ของไฟล์หลัก (All in one)
- W1 Sync ล้ม → \`/ingest/complete\` status failed (เว็บบันทึกรอบที่ล้มและโพสต์ ⚠️ เข้าแชทเอง)
- อื่นๆ → โพสต์ข้อความเข้าแชท (ชื่อ workflow, node, สาเหตุ)`);
  built.w5 = W.done('w5-error.json');
}

// ---------- ตรวจกติกา ----------
const problems = [];
for (const [k, wf] of Object.entries(built)) {
  const inbound = {};
  for (const c of Object.values(wf.connections)) for (const outs of c.main || []) for (const t of outs) inbound[t.node] = (inbound[t.node] || 0) + 1;
  for (const [n, c] of Object.entries(inbound)) if (c > 3 && n !== 'Workflow Config') problems.push(`${k}: ${n} รับเส้นเข้า ${c} เส้น`);
  const names = new Set(wf.nodes.map(n => n.name));
  for (const [from, c] of Object.entries(wf.connections)) {
    if (!names.has(from)) problems.push(`${k}: เส้นจาก node ที่ไม่มี ${from}`);
    for (const outs of Object.values(c)) for (const o of outs) for (const t of o) if (!names.has(t.node)) problems.push(`${k}: เส้นไป node ที่ไม่มี ${t.node}`);
  }
  for (const n of wf.nodes) {
    const s = JSON.stringify(n.parameters);
    // Meta เป็นบัญชีจริง: อ่านได้อย่างเดียว ยกเว้น Write Meta Ads ในแถวอนุมัติ ที่เข้าได้ทางเดียวคือ Send To Meta?
    const metaWrite = (k === 'w4' || k === 'all') && n.name === 'Write Meta Ads' && n.parameters.method === 'POST' && n.parameters.url.endsWith('/{{ $json.send.object_id }}') && n.parameters.jsonBody === '={{ JSON.stringify($json.send.body) }}'
      && JSON.stringify(Object.entries(wf.connections).filter(([, c]) => (c.main || []).flat().some(t => t.node === n.name)).map(([f]) => f)) === '["Send To Meta?"]';
    if (!metaWrite && !n.type.includes('stickyNote') && (/graph\.facebook\.com/.test(s) || n.parameters?.nodeCredentialType === 'facebookGraphApi') && (n.parameters.method !== 'GET' || n.parameters.sendBody || /[?&]method=/.test(s))) problems.push(`${k}: ${n.name} เรียก Meta ที่ไม่ใช่ GET`);
    if ((k === 'w8' || k === 'w9') && n.type.endsWith('.httpRequest') && !n.parameters.url.includes('.smartboss_base_url }}/api/agent/ads/')) problems.push(`${k}: ${n.name} เรียกที่อื่นนอกจากเว็บของเรา`);
    if (!s.includes(':mutate')) continue;
    const ok = ((k === 'w4' || k === 'all') && n.name === 'Mutate Google Ads') || ((k === 'w3' || k === 'all') && n.name === 'Validate With Google' && /validateOnly: true \}\) \}\}$/.test(n.parameters.jsonBody));
    if (!ok) problems.push(`${k}: ${n.name} เรียก :mutate (กฎเหล็กข้อ 2)`);
  }
  const hasAi = wf.nodes.some(n => n.type.includes('langchain'));
  if (hasAi && !['w3', 'w8', 'w9', 'all'].includes(k)) problems.push(`${k}: มี node AI ในงานที่ห้ามมี AI`);
  // AI ห้ามมีเส้นทางไปถึง Mutate Google Ads (กฎเหล็กข้อ 2)
  const next = n => Object.values(wf.connections[n] || {}).flat(2).map(t => t.node);
  for (const start of wf.nodes.filter(n => n.type.includes('chainLlm')).map(n => n.name)) {
    const seen = new Set([start]), q = [start];
    while (q.length) for (const t of next(q.shift())) if (!seen.has(t)) { seen.add(t); q.push(t); }
    if (start === 'AI Advisor' && [...seen].some(n => /proposals/.test(wf.nodes.find(x => x.name === n)?.parameters?.url || ''))) problems.push(`${k}: AI Advisor มีเส้นทางไปสร้างการ์ด`);
    for (const x of ['Mutate Google Ads', 'Write Meta Ads']) if (seen.has(x)) problems.push(`${k}: ${start} มีเส้นทางไปถึง ${x}`);
  }
  // $('ชื่อ node') ทุกตัวต้องมีอยู่จริง (สำคัญกับไฟล์รวมที่เปลี่ยนชื่อ)
  const names2 = new Set(wf.nodes.map(n => n.name));
  for (const m of JSON.stringify(wf.nodes.map(n => n.parameters)).matchAll(/\$\(\\?'([^'\\]+)\\?'\)/g)) if (!names2.has(m[1])) problems.push(`${k}: อ้าง node ที่ไม่มี $('${m[1]}')`);
  if (wf.nodes.filter(n => n.type.endsWith('.manualTrigger')).length > 1) problems.push(`${k}: มี Manual Trigger เกิน 1 ตัว (n8n ทิ้งตัวที่เกินตอน import)`);
  const dup = wf.nodes.map(n => n.name).filter((x, i, arr) => arr.indexOf(x) !== i);
  if (dup.length) problems.push(`${k}: ชื่อ node ซ้ำ ${dup.join(', ')}`);
}
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
// ชุดวางเพิ่ม: คนที่ import ไฟล์หลักไปแล้ว copy ไฟล์นี้ไปวางบนผัง n8n แล้วลากเส้นจาก Complete Sync มาต่อ (ไม่ต้อง import ใหม่ทั้งไฟล์)
{
  const mine = n => /Change History$/.test(n), wf = built.all;
  fs.writeFileSync(path.join(SEPARATE_DIR, 'paste-google-change-history.json'), JSON.stringify({ nodes: wf.nodes.filter(n => mine(n.name)), connections: Object.fromEntries(Object.entries(wf.connections).filter(([n]) => mine(n))) }, null, 2) + '\n');
}
for (const [k, wf] of Object.entries(built)) console.log(`${k}: ${wf.name} · ${wf.nodes.filter(n => !n.type.includes('sticky')).length} nodes`);
