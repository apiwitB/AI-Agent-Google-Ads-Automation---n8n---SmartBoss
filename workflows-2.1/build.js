// สร้าง workflow n8n ของ workflows 2.1 (แบบ v8: 1 workflow = 1 งาน)
//   W1 Sync       ดึง Google Ads (อ่านอย่างเดียว) → เว็บ /ingest/* → /ingest/complete (เว็บเปรียบเทียบ 7/14/30 วันและแจ้งแชทเอง)
//   W3 Weekly AI  AI วิเคราะห์ → AI เสนอ → AI ตรวจ (แก้ได้ ≤ max_revisions รอบ) → โค้ดตรวจกฎ + คะแนน → Google validateOnly → การ์ดขออนุมัติ
//   W4 Execute    webhook ปุ่มอนุมัติ → claim → อ่านค่าจริง → เทียบ before → Mutate Google Ads (node เดียวที่เขียนได้) → /result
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
const IF = (id, left, op = 'true') => ({ conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 }, conditions: [{ id, leftValue: left, rightValue: true, operator: { type: 'boolean', operation: op, singleValue: true } }], combinator: 'and' }, options: {} });
const config = list => ({ assignments: { assignments: list.map(([name, value, type], i) => ({ id: 'cfg' + i, name, value, type })) }, includeOtherFields: true, options: {} });
const ADS_HEADERS = `={{ JSON.stringify(${CFG}.login_customer_id ? { 'login-customer-id': String(${CFG}.login_customer_id).replace(/-/g, '') } : {}) }}`;

function workflow(seed, name) {
  const nodes = [], connections = {};
  const id = n => crypto.createHash('md5').update(seed + ':' + n).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*/, '$1-$2-$3-$4-$5');
  const W = {
    id,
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
      const ZONE_COLOR = { w1: 5, w3: 6, w4: 3, w5: 2 };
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
      fs.writeFileSync(path.join(OUT_DIR, file), JSON.stringify(wf, null, 2) + '\n');
      return wf;
    }
  };
  return W;
}

fs.mkdirSync(OUT_DIR, { recursive: true });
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
  W.node('Run Context', 'n8n-nodes-base.code', 2, [440, 300], { jsCode: `// ช่วงวันที่ (เวลาไทย นับถึงเมื่อวาน) · หน้าเปรียบเทียบต้องมีข้อมูลย้อนหลังอย่างน้อย 31 วัน
const cfg = ${CFG};
const customer_id = String(cfg.customer_id || '').replace(/-/g, '');
if (!/^\\d{10}$/.test(customer_id)) throw new Error('ใส่ customer_id 10 หลักใน Workflow Config ก่อน');
const days = Math.max(31, Number(cfg.sync_days) || 35);
const today = $now.setZone('Asia/Bangkok').startOf('day');
const hdays = Math.max(days, Number(cfg.history_days) || 180);
return [{ json: { customer_id, login_customer_id: String(cfg.login_customer_id || '').replace(/-/g, ''), history_from: today.minus({ days: hdays }).toFormat('yyyy-MM-dd'), sync_from: today.minus({ days }).toFormat('yyyy-MM-dd'), sync_to: today.minus({ days: 1 }).toFormat('yyyy-MM-dd'), started_at: $now.toISO() } }];` });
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
    jsonBody: `={{ JSON.stringify({ query: ${JSON.stringify(query.replace(/\s+/g, ' ').trim())}.replace('{HFROM}', ${CTX}.history_from).replace('{FROM}', ${CTX}.sync_from).replace('{TO}', ${CTX}.sync_to) }) }}`, options: {}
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
  W.link('Sync Enabled?', 'Fetch Account', 0);
  W.chain('Fetch Account', 'Map Account', 'Send Account', 'Fetch Campaign Daily', 'Map Campaign Rows', 'Send Campaign Rows', 'Fetch Ad Group Daily', 'Map Ad Group Rows', 'Send Ad Group Rows',
    'Fetch Keyword Daily', 'Map Keyword Rows', 'Send Keyword Rows', 'Fetch Search Terms Daily', 'Map Search Term Rows', 'Send Search Term Rows', 'Fetch Ad Daily', 'Map Ad Rows', 'Send Ad Rows', 'Summarize Sync', 'Complete Sync');

  W.sticky('Note Config', [-40, -120], 680, 260, 4, `## ⚙️ ตั้งค่า W1 Sync
- **customer_id** เลขบัญชี 10 หลัก (ห้ามว่าง) · **login_customer_id** ใส่เมื่อเข้าผ่าน MCC
- **smartboss_base_url** = \`${BASE_URL}\` (เว็บ workflows 2.1 · n8n ที่ออกเน็ตต้องเป็น URL จริง เช่น Render)
- **sync_days** ย้อนหลังที่ดึง (ขั้นต่ำ 31 เพราะหน้าเปรียบเทียบใช้ 30 วัน + วันล่าสุด) · ดึงซ้ำได้ (upsert)
- **enable_sync** = false เพื่อหยุดงานนี้ (อย่าใช้ปิด node แทน)`);
  W.sticky('Note Sync Row', [860, -120], 4420, 220, 5, `## 🟦 W1 Sync: อ่าน Google Ads อย่างเดียว → เว็บ workflows 2.1 (Postgres) · ไม่มี AI · ไม่มี mutate
accounts → campaigns → ad-groups → keywords → search-terms → ads (โฆษณา) → **/ingest/complete** · พอเรียก complete เว็บจะเทียบวันล่าสุดกับค่าเฉลี่ย 7/14/30 วัน แล้วโพสต์แจ้งเตือนเข้าแชทเอง (ไม่ต้องมี workflow เปรียบเทียบแยก)
ถ้า Google ตอบ error workflow หยุดตรงนั้น → W5 Error ตั้ง sync failed และแจ้งแชท · credential: Google (googleApi) + Smartboss Ads API (Header Auth)`);
  built.w1 = W.done('w1-sync.json');
}

// =====================================================================
// W3 Weekly AI — มี AI แต่เขียน Google Ads ไม่ได้ (validateOnly เท่านั้น) · ทุกข้อเสนอต้องกดอนุมัติ
// =====================================================================
{
  const W = workflow('wf21-w3', 'Smartboss Ads 2.1 - W3 Weekly AI');
  const code = moduleCode('w3-proposals.js');
  const HEAD = '// โค้ดสร้างจาก workflows-2.1/code/w3-proposals.js ด้วย workflows-2.1/build.js ห้ามแก้ตรงนี้ ให้แก้ที่ไฟล์ต้นทางแล้ว build ใหม่\n';
  const ANALYST_SCHEMA = { type: 'object', properties: { summary_th: { type: 'string' }, findings: { type: 'array', items: { type: 'object', properties: { issue_th: { type: 'string' }, campaign_id: { type: 'string' }, evidence: { type: 'array', items: { type: 'object', properties: { metric: { type: 'string' }, value: { type: ['number', 'string'] } }, required: ['metric', 'value'] } } }, required: ['issue_th', 'campaign_id', 'evidence'] } } }, required: ['summary_th', 'findings'] };
  const OPT_SCHEMA = { type: 'object', properties: { proposals: { type: 'array', items: { type: 'object', properties: { type: { type: 'string', enum: require('./code/w3-proposals.js').ALLOWED_TYPES }, campaign_id: { type: 'string' }, ad_group_id: { type: 'string' }, criterion_id: { type: 'string' }, ad_id: { type: 'string' }, keywords: { type: 'array', items: { type: 'string' } }, proposed_amount: { type: 'number' }, proposed_bid: { type: 'number' }, plan_th: { type: 'string' }, reason_th: { type: 'string' }, references: { type: 'array', minItems: 1, items: { type: 'object', properties: { source: { type: 'string', enum: Object.keys(require('./code/w3-proposals.js').REF_SOURCES) } }, required: ['source'] } }, follow_up_th: { type: 'string' } }, required: ['type', 'campaign_id', 'plan_th', 'reason_th', 'references'] } } }, required: ['proposals'] };
  const REVIEW_SCHEMA = { type: 'object', properties: { reviews: { type: 'array', items: { type: 'object', properties: { index: { type: 'integer' }, pass: { type: 'boolean' }, score: { type: 'integer', minimum: 0, maximum: 100 }, comment_th: { type: 'string' } }, required: ['index', 'pass', 'score', 'comment_th'] } } }, required: ['reviews'] };
  const ai = (n, pos, text, schema, label) => {
    W.node(n, '@n8n/n8n-nodes-langchain.chainLlm', 1.9, pos, { promptType: 'define', text, hasOutputParser: true, batching: {} }, { retryOnFail: true, maxTries: 2, waitBetweenTries: 3000 });
    W.node(`OpenAI Model (${label})`, '@n8n/n8n-nodes-langchain.lmChatOpenAi', 1.3, [pos[0] - 60, pos[1] + 240], { model: { __rl: true, mode: 'id', value: AI_MODEL }, responsesApiEnabled: false, options: {} });
    W.node(`${label} JSON Schema`, '@n8n/n8n-nodes-langchain.outputParserStructured', 1.3, [pos[0] + 120, pos[1] + 240], { schemaType: 'manual', inputSchema: JSON.stringify(schema, null, 2), autoFix: false });
    W.link(`OpenAI Model (${label})`, n, 0, 'ai_languageModel'); W.link(`${label} JSON Schema`, n, 0, 'ai_outputParser');
  };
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

  ai('AI Analyst', [1320, Y], '=' + prompt('analyst.md') + '\n\nข้อมูล (JSON):\n{{ JSON.stringify($json.ai_input) }}', ANALYST_SCHEMA, 'Analyst');
  W.node('Build Optimizer Input', 'n8n-nodes-base.code', 2, [1640, Y], { jsCode: `// ส่งต่อข้อมูล + ผลวิเคราะห์ให้ Optimizer (รอบแรก ไม่มี feedback)
const a = $input.first().json.output;
if (!a || !Array.isArray(a.findings)) throw new Error('AI Analyst ตอบไม่ตรง schema (กฎเหล็กข้อ 5: ทิ้งรอบนี้)');
return [{ json: { ai_input: $('Build AI Input').first().json.ai_input, findings: a.findings, analyst_summary: a.summary_th || '', feedback: [], previous_proposals: [], round: 0 } }];` });
  ai('AI Optimizer', [1860, Y], '=' + prompt('optimizer.md') + '\n\nข้อมูล (JSON):\n{{ JSON.stringify($json.ai_input) }}\n\nผลวิเคราะห์ (findings):\n{{ JSON.stringify($json.findings) }}\n\nข้อเสนอรอบก่อน:\n{{ JSON.stringify($json.previous_proposals || []) }}\n\nfeedback จาก Reviewer:\n{{ JSON.stringify($json.feedback || []) }}', OPT_SCHEMA, 'Optimizer');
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
  W.node('Check Proposals', 'n8n-nodes-base.code', 2, [2940, Y], { jsCode: `${HEAD}${code}
// ไม่ใช้ AI: ตรวจชนิด/ไอดี/เพดาน ±30%/ตัวเลขในเหตุผล แล้วคิดคะแนน → ⭐ แนะนำ / การ์ดปกติ / ไม่ส่ง
const cfg = ${CFG};
const c = $input.first().json;
const r = checkProposals($('Build AI Input').first().json, c.proposals, c.reviews, { star_score: cfg.star_score, min_score: cfg.min_score, max_change_pct: cfg.max_change_pct, min_clicks: cfg.min_clicks, max_cards: cfg.max_cards });
const reviewer_failed = (c.failed || []).map(f => ({ index: f.index, type: f.proposal?.type || null, campaign_id: f.proposal?.campaign_id || null, comment: f.review ? f.review.comment_th : 'Reviewer ไม่ได้ตรวจข้อนี้' }));
return [{ json: { ...r, rounds: c.round + 1, max_revisions: c.max_revisions ?? Number(cfg.max_revisions ?? 2), max_revisions_reached: !!c.max_revisions_reached, reviewer_failed, analyst_summary: $('Build Optimizer Input').first().json.analyst_summary } }];` });
  W.chain('Enough Data?', 'AI Analyst', 'Build Optimizer Input', 'AI Optimizer', 'AI Reviewer', 'Collect Review', 'Revise?');
  W.link('Revise?', 'Prepare Revision', 0); W.link('Prepare Revision', 'AI Optimizer');
  W.link('Revise?', 'Check Proposals', 1);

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
return [{ json: { customer_id: cid, period_from: p.from, period_to: p.to, title: '🤖 สรุป AI รายสัปดาห์', body, notify: true, highlights: r.cards.map(c => c.reason).slice(0, 5) } }];` });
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
  W.node('Smartboss Webhook', 'n8n-nodes-base.webhook', 2.1, [0, Y], { httpMethod: 'POST', path: WEBHOOK_PATH, options: { rawBody: true } }, { webhookId: W.id('webhook') });
  W.node('Verify Signature', 'n8n-nodes-base.code', 2, [220, Y], fromV7('Verify Signature'), { notes: 'HMAC-SHA256 บน "<timestamp>.<raw body>" ด้วย $env.SMARTBOSS_WEBHOOK_SECRET · เก่าเกิน 5 นาทีไม่รับ' });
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
    ['guard_auto_apply', false, 'boolean']
  ]));
  W.node('Approved Event?', 'n8n-nodes-base.if', 2.2, [660, Y], { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 }, conditions: [{ id: 'ev', leftValue: '={{ $json.event }}', rightValue: 'proposal.approved', operator: { type: 'string', operation: 'equals' } }], combinator: 'and' }, options: {} });
  W.node('Other Event', 'n8n-nodes-base.noOp', 1, [880, Y + 300], {}, { notes: 'proposal.rejected / bot.message / ping: เว็บอัปเดตสถานะเองแล้ว ไม่ต้องทำอะไร' });
  W.node('Kill Switch Off?', 'n8n-nodes-base.if', 2.2, [880, Y], IF('ks', `={{ ${CFG}.kill_switch }}`, 'false'));
  W.sb('Post Kill Switch Notice', [1100, Y + 300], 'POST', 'messages', "={{ JSON.stringify({ text: '⛔ ระบบปิดการแก้ Google Ads ชั่วคราว (kill_switch) คำขอ ' + ($('Workflow Config').first().json.data.code || $('Workflow Config').first().json.data.id) + ' ยังอนุมัติค้างไว้ ไม่มีอะไรเปลี่ยน' }) }}");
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
  W.node('Read Current Value', 'n8n-nodes-base.httpRequest', 4.4, [1760, Y], read, { retryOnFail: true, maxTries: 3, waitBetweenTries: 2000 });
  W.node('Check Current Value', 'n8n-nodes-base.code', 2, [1980, Y], patchCode(fromV7('Check Current Value'), [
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
    ["['campaignBudgets', 'adGroupCriteria', 'campaignCriteria', 'campaigns']", "['campaignBudgets', 'adGroupCriteria', 'campaignCriteria', 'campaigns', 'adGroups', 'adGroupAds']"]
  ]), { notes: 'เทียบค่าจริงกับ before · สร้าง body ให้ Mutate Google Ads · ยิงจริงเฉพาะ execute_mode = live และบัญชีอยู่ใน allowed_customer_ids · ห้าม remove' });
  W.node('Value Still Matches?', 'n8n-nodes-base.if', 2.2, [2200, Y], IF('vm', '={{ $json.matches }}'));
  const mut = fromV7('Apply Change'); mut.jsonHeaders = ADS_HEADERS;
  W.node('Simulate Google Write?', 'n8n-nodes-base.if', 2.2, [2420, Y], IF('sim', `={{ ${CFG}.google_write_mode !== 'google' }}`), { notes: 'google_write_mode = simulate → ไม่ยิง Mutate Google Ads' });
  W.node('Result: Simulated', 'n8n-nodes-base.code', 2, [2640, Y - 340], { mode: 'runOnceForEachItem', jsCode: `// 🧪 จำลอง: อ่านค่าจริงแล้วตรงกับ before แต่ไม่ได้ยิง Mutate Google Ads (บัญชีมีสิทธิ์อ่านอย่างเดียว)
// เก็บคำสั่งที่จะยิงไว้ใน request ให้ตรวจดูได้ · ต่อยอด: ตั้ง google_write_mode = google แล้วทางนี้จะไม่ทำงาน
const c = $json;
return { json: { proposal_id: c.proposal_id, status: 'simulated', error: null, result: { simulated: true, before: c.before_value || c.before_amount, current_value: c.current_value || c.current_amount, after: c.after_value || c.new_amount, request: c.mutate, dry_run: true } } };` });
  W.sb('Report Simulated', [2860, Y - 340], 'POST', 'proposals/{{ $json.proposal_id }}/result', '={{ JSON.stringify({ status: $json.status, error: null, result: $json.result }) }}', { retryOnFail: true, maxTries: 3, waitBetweenTries: 2000 });
  W.node('Mutate Google Ads', 'n8n-nodes-base.httpRequest', 4.4, [2640, Y], mut, { onError: 'continueErrorOutput', notes: 'node เดียวในชุด 2.1 ที่เขียน Google Ads ได้ (กฎเหล็กข้อ 2)' });
  const back = fromV7('Read Back Value'); back.jsonHeaders = ADS_HEADERS;
  W.node('Read Back Value', 'n8n-nodes-base.httpRequest', 4.4, [2860, Y - 160], back, { retryOnFail: true, maxTries: 3, waitBetweenTries: 2000 });
  const applied = patchCode(fromV7('Result: Applied'), [["['Apply Change']", "['Mutate Google Ads']"], ["} else if (type === 'add_negative_keywords') {", `} else if (type === 'add_keywords') {
  const have = new Set(rows.map((r) => String(r.adGroupCriterion?.keyword?.text ?? '').toLowerCase() + '|' + String(r.adGroupCriterion?.keyword?.matchType ?? '').toUpperCase()));
  const missing = (c.negatives || []).filter((x) => !have.has(String(x.text).toLowerCase() + '|' + String(x.match_type).toUpperCase()));
  ok = (c.negatives || []).length > 0 && missing.length === 0;
  if (!ok) error = 'อ่านค่ากลับแล้วไม่พบคีย์เวิร์ด ' + missing.length + ' คำ';
} else if (type === 'pause_ad_group' || type === 'pause_ad') {
  after_value = (type === 'pause_ad' ? rows[0]?.adGroupAd?.status : rows[0]?.adGroup?.status) ?? '';
  ok = after_value === 'PAUSED';
  if (!ok) error = 'อ่านสถานะกลับมาไม่ใช่ PAUSED (' + (after_value || 'ไม่พบ') + ')';
} else if (type === 'add_negative_keywords') {`]]);
  W.node('Result: Applied', 'n8n-nodes-base.code', 2, [3080, Y - 160], applied);
  W.node('Result: Failed', 'n8n-nodes-base.set', 3.4, [3080, Y], fromV7('Result: Failed'));
  W.node('Result: Stale', 'n8n-nodes-base.set', 3.4, [3080, Y + 160], fromV7('Result: Stale'));
  W.sb('Report Result', [3300, Y], 'POST', 'proposals/{{ $json.proposal_id }}/result',
    "={{ JSON.stringify({ status: $json.status, error: $json.status === 'applied' ? null : $json.error, result: { resource_names: $json.resource_names, before: $json.before_value || $json.before_amount, after: $json.after_value || $json.after_amount, request: $('Check Current Value').item.json.mutate ?? null, dry_run: $('Check Current Value').item.json.dry_run } }) }}",
    { retryOnFail: true, maxTries: 3, waitBetweenTries: 2000 });
  W.chain('Smartboss Webhook', 'Verify Signature', 'Workflow Config', 'Approved Event?');
  W.link('Approved Event?', 'Kill Switch Off?', 0); W.link('Approved Event?', 'Other Event', 1);
  W.link('Kill Switch Off?', 'Claim Proposal', 0); W.link('Kill Switch Off?', 'Post Kill Switch Notice', 1);
  W.link('Claim Proposal', 'Prepare Approved Change', 0); W.link('Claim Proposal', 'Claim Refused', 1);
  W.chain('Prepare Approved Change', 'Build Read Request', 'Read Current Value', 'Check Current Value', 'Value Still Matches?');
  W.link('Value Still Matches?', 'Simulate Google Write?', 0);
  W.link('Simulate Google Write?', 'Result: Simulated', 0); W.link('Simulate Google Write?', 'Mutate Google Ads', 1);
  W.link('Result: Simulated', 'Report Simulated'); W.link('Value Still Matches?', 'Result: Stale', 1);
  W.link('Mutate Google Ads', 'Read Back Value', 0); W.link('Mutate Google Ads', 'Result: Failed', 1);
  W.link('Read Back Value', 'Result: Applied');
  for (const r of ['Result: Applied', 'Result: Failed', 'Result: Stale']) W.link(r, 'Report Result');

  W.sticky('Note Config', [-40, -120], 660, 280, 4, `## ⚙️ ตั้งค่า W4 Execute
- webhook path \`${WEBHOOK_PATH}\` → ตั้งที่หน้าตั้งค่าของเว็บ: \`http://n8n:5678/webhook/${WEBHOOK_PATH}\`
- **google_write_mode** = \`simulate\` (ค่าเริ่มต้น ตอนนี้สิทธิ์อ่านอย่างเดียว) ไม่ยิง Mutate เลย · \`google\` = ใช้ execute_mode
- **execute_mode** = \`validate_only\` (ค่าเริ่มต้น: Google แค่ตรวจ ไม่แก้จริง) · \`live\` = แก้จริง เฉพาะบัญชีใน **allowed_customer_ids** (คั่นด้วย ,) · ช่วงเดโมใช้ test account เท่านั้น
- **kill_switch** = true → ไม่ claim ไม่แตะ Google Ads (อย่าใช้ปิด node แทน)
- n8n ต้องตั้ง \`SMARTBOSS_WEBHOOK_SECRET\` และ \`NODE_FUNCTION_ALLOW_BUILTIN=crypto\``);
  W.sticky('Note Simulate W4', [2380, -820], 720, 300, 2, `## 🧪 โหมดจำลอง (google_write_mode)
ตอนนี้ service account มี**สิทธิ์อ่านอย่างเดียว** เขียน Google Ads ไม่ได้ (แม้ validateOnly จะได้ 403 ACTION_NOT_PERMITTED)
- \`simulate\` (ค่าเริ่มต้น) = ข้าม node ที่เขียน Google ทั้งหมด ผลติดป้าย 🧪 ในเว็บ/แชท
- \`google\` = ใช้ Google จริง → ต้องได้สิทธิ์ Standard ขึ้นไปใน Google Ads (Admin → Access and security) ก่อน
ต่อยอด: ได้สิทธิ์เขียนแล้ว เปลี่ยนค่านี้เป็น \`google\` ใน build.js แล้ว build ใหม่ (หรือแก้ใน Workflow Config)`);
  W.sticky('Note Red Zone', [1060, -480], 2440, 1080, 3, `## 🟥 แตะ Google Ads · ไม่มี AI · มีทางเข้าทางเดียวคือปุ่มอนุมัติ (webhook ที่เซ็น HMAC)
1. **Claim Proposal** จองคำขอ (คนแรกชนะ · หมดอายุ/ถูกจองแล้ว = หยุด) 2. **Read Current Value** อ่านค่าจริงจาก Google 3. **Check Current Value** เทียบกับ before ไม่ตรง → stale ไม่ยิง
4. **Simulate Google Write?** โหมดจำลอง → **Result: Simulated** (ไม่ยิง) · โหมด google → **Mutate Google Ads** node เดียวที่เขียนได้ (ห้าม remove) 5. **Read Back Value** อ่านกลับยืนยัน 6. **Report Result** ส่งผล + request ที่ยิงไปเก็บที่เว็บ (Postgres) แล้วเว็บตอบในแชท`);
  built.w4 = W.done('w4-execute.json');
}

// =====================================================================
// All-in-one — W1 + W3 + W4 ในไฟล์เดียว (import ครั้งเดียว) · W5 ต้องแยกเพราะเป็น Error Workflow
// ชื่อ node ที่ซ้ำกันเปลี่ยนตามโซน (Workflow Config → Sync / AI / Execute Config) แล้วแก้ $('ชื่อ') ให้ตาม
// =====================================================================
const ZONES = [['w1', 'Sync'], ['w3', 'AI'], ['w4', 'Execute']];
const renameMaps = {};
{
  const count = {};
  for (const [k] of ZONES) for (const n of built[k].nodes) count[n.name] = (count[n.name] || 0) + 1;
  for (const [k, zone] of ZONES) renameMaps[k] = Object.fromEntries(built[k].nodes.filter(n => count[n.name] > 1).map(n => [n.name, n.name === 'Workflow Config' ? zone + ' Config' : `${n.name} (${zone})`]));
  const fixRefs = (v, map) => {
    if (typeof v === 'string') { for (const [a, b] of Object.entries(map)) v = v.split(`$('${a}')`).join(`$('${b}')`).split(`$("${a}")`).join(`$("${b}")`); return v; }
    if (Array.isArray(v)) return v.map(x => fixRefs(x, map));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([key, x]) => [key, fixRefs(x, map)]));
    return v;
  };
  const top = n => n.position[1], bottom = n => n.position[1] + (n.type.includes('stickyNote') ? n.parameters.height : 120);
  const nodes = [], connections = {};
  let y0 = 0;
  for (const [k] of ZONES) {
    const wf = JSON.parse(JSON.stringify(built[k])), map = renameMaps[k];
    const minY = Math.min(...wf.nodes.map(top)), maxY = Math.max(...wf.nodes.map(bottom));
    const dy = y0 - minY;
    for (const n of wf.nodes) nodes.push({ ...fixRefs(n, map), name: map[n.name] || n.name, position: [n.position[0], n.position[1] + dy] });
    for (const [from, c] of Object.entries(wf.connections)) {
      connections[map[from] || from] = Object.fromEntries(Object.entries(c).map(([t, outs]) => [t, outs.map(o => o.map(x => ({ ...x, node: map[x.node] || x.node })))]));
    }
    y0 += maxY - minY + 360;
  }
  nodes.push({ id: crypto.createHash('md5').update('wf21-all:Note All').digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*/, '$1-$2-$3-$4-$5'), name: 'Note All In One', type: 'n8n-nodes-base.stickyNote', typeVersion: 1, position: [-40, -620],
    parameters: { color: 4, width: 1500, height: 300, content: `## 📦 Smartboss Ads 2.1 รวมไฟล์เดียว (W1 Sync + W3 Weekly AI + W4 Execute)
3 แถว 3 โซน: 🟦 Sync ไม่มี AI · 🟪 Weekly AI ไม่เขียน Ads · 🟥 Execute จุดเดียวที่เขียน Google Ads (**Mutate Google Ads**) ไม่มีเส้นจาก AI
- ตั้งค่าแยกต่อโซน: **Sync Config** / **AI Config** / **Execute Config** (customer_id ใส่ทั้ง Sync และ AI)
- ปิดทีละงานด้วยสวิตช์: \`enable_sync\` · \`enable_ai\` · \`kill_switch\` (ห้ามใช้ปิด node แทน)
- **W5 Error ต้อง import แยก** แล้วตั้งเป็น Error Workflow ใน Settings ของไฟล์นี้
- ไฟล์นี้สร้างด้วย \`node workflows-2.1/build.js\` อย่าแก้ใน n8n แล้วลืมกลับมาแก้ build.js` } });
  const W = workflow('wf21-all', 'Smartboss Ads 2.1 - All in one (Sync + Weekly AI + Execute)');
  const wf = { name: 'Smartboss Ads 2.1 - All in one (Sync + Weekly AI + Execute)', nodes, connections, active: false, settings: { executionOrder: 'v1', timezone: 'Asia/Bangkok' }, pinData: {}, meta: { templateCredsSetupCompleted: false }, tags: [] };
  void W;
  fs.writeFileSync(path.join(OUT_DIR, 'w-all-in-one.json'), JSON.stringify(wf, null, 2) + '\n');
  built.all = wf;
}
// node ของงาน Sync (ทั้งไฟล์แยกและไฟล์รวม) ให้ W5 รู้ว่าเป็นการ sync ที่ล้ม แม้ชื่อ workflow ไม่มีคำว่า W1 Sync
// ชื่อที่ซ้ำกับงานอื่น (เช่น Workflow Config) ใช้ชื่อใหม่ในไฟล์รวมเท่านั้น ไม่งั้น W3/W4 ล้มที่ node ชื่อเดียวกันจะถูกนับเป็น sync
const SYNC_NODE_NAMES = built.w1.nodes.filter(n => !n.type.includes('stickyNote')).map(n => renameMaps.w1[n.name] || n.name);

// =====================================================================
// W5 Error — error workflow ของ W1 / W3 / W4
// =====================================================================
{
  const W = workflow('wf21-w5', 'Smartboss Ads 2.1 - W5 Error');
  const Y = 300;
  W.node('Error Trigger', 'n8n-nodes-base.errorTrigger', 1, [0, Y], {});
  W.node('Workflow Config', 'n8n-nodes-base.set', 3.4, [220, Y], config([['smartboss_base_url', BASE_URL, 'string']]));
  W.node('Format Error', 'n8n-nodes-base.code', 2, [440, Y], { jsCode: `const e = $('Error Trigger').first().json;
const wf = e.workflow?.name || 'workflow';
const node = e.execution?.lastNodeExecuted || e.trigger?.error?.node?.name || '-';
const message = String(e.execution?.error?.message || e.trigger?.error?.message || 'ไม่ทราบสาเหตุ').slice(0, 500);
// sync ล้ม = workflow ชื่อ W1 Sync หรือ node ที่ล้มเป็นของงาน Sync (ไฟล์รวม)
const SYNC_NODES = new Set(${JSON.stringify(SYNC_NODE_NAMES)});
return [{ json: { workflow: wf, node, message, is_sync: /W1 Sync/.test(wf) || SYNC_NODES.has(node), text: \`⚠️ \${wf} ล้มเหลวที่ node "\${node}"\\n\${message}\${e.execution?.id ? '\\nexecution ' + e.execution.id : ''}\` } }];` });
  W.node('Sync Workflow?', 'n8n-nodes-base.if', 2.2, [660, Y], IF('sy', '={{ $json.is_sync }}'));
  W.sb('Mark Sync Failed', [880, Y - 120], 'POST', 'ingest/complete', "={{ JSON.stringify({ platform: 'google', status: 'failed', error: $json.node + ': ' + $json.message }) }}");
  W.sb('Post Error In Chat', [880, Y + 120], 'POST', 'messages', '={{ JSON.stringify({ text: $json.text }) }}');
  W.chain('Error Trigger', 'Workflow Config', 'Format Error', 'Sync Workflow?');
  W.link('Sync Workflow?', 'Mark Sync Failed', 0); W.link('Sync Workflow?', 'Post Error In Chat', 1);
  W.sticky('Note Error', [-40, -60], 1120, 280, 2, `## 🟧 W5 Error: แจ้งเมื่อ W1 / W3 / W4 ล้มเหลว
ตั้ง workflow นี้เป็น **Error Workflow** ใน Settings ของ W1, W3, W4 (หรือของไฟล์รวม All in one)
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
    if (!s.includes(':mutate')) continue;
    const ok = ((k === 'w4' || k === 'all') && n.name === 'Mutate Google Ads') || ((k === 'w3' || k === 'all') && n.name === 'Validate With Google' && /validateOnly: true \}\) \}\}$/.test(n.parameters.jsonBody));
    if (!ok) problems.push(`${k}: ${n.name} เรียก :mutate (กฎเหล็กข้อ 2)`);
  }
  const hasAi = wf.nodes.some(n => n.type.includes('langchain'));
  if (hasAi && k !== 'w3' && k !== 'all') problems.push(`${k}: มี node AI ในงานที่ห้ามมี AI`);
  // AI ห้ามมีเส้นทางไปถึง Mutate Google Ads (กฎเหล็กข้อ 2)
  const next = n => Object.values(wf.connections[n] || {}).flat(2).map(t => t.node);
  for (const start of wf.nodes.filter(n => n.type.includes('chainLlm')).map(n => n.name)) {
    const seen = new Set([start]), q = [start];
    while (q.length) for (const t of next(q.shift())) if (!seen.has(t)) { seen.add(t); q.push(t); }
    if (seen.has('Mutate Google Ads')) problems.push(`${k}: ${start} มีเส้นทางไปถึง Mutate Google Ads`);
  }
  // $('ชื่อ node') ทุกตัวต้องมีอยู่จริง (สำคัญกับไฟล์รวมที่เปลี่ยนชื่อ)
  const names2 = new Set(wf.nodes.map(n => n.name));
  for (const m of JSON.stringify(wf.nodes.map(n => n.parameters)).matchAll(/\$\(\\?'([^'\\]+)\\?'\)/g)) if (!names2.has(m[1])) problems.push(`${k}: อ้าง node ที่ไม่มี $('${m[1]}')`);
  const dup = wf.nodes.map(n => n.name).filter((x, i, arr) => arr.indexOf(x) !== i);
  if (dup.length) problems.push(`${k}: ชื่อ node ซ้ำ ${dup.join(', ')}`);
}
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
for (const [k, wf] of Object.entries(built)) console.log(`${k}: ${wf.name} · ${wf.nodes.filter(n => !n.type.includes('sticky')).length} nodes`);
