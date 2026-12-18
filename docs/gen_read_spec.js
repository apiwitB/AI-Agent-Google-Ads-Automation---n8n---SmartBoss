// Build docs/google-ads-read-data.openapi.json from Connection Test outputs.
// usage: node gen_read_spec.js <resultDir> <workflow.json> <out.json>
const fs = require('fs');
const path = require('path');
const [dir, wfFile, outFile] = process.argv.slice(2);

const RANGE = 'LAST_30_DAYS';
const wf = JSON.parse(fs.readFileSync(wfFile, 'utf8'));
const gaql = {};
for (const n of wf.nodes) {
  const b = n.parameters?.jsonBody;
  if (!n.name.startsWith('Fetch') || !b) continue;
  const $ = () => ({ first: () => ({ json: { ads_date_range: RANGE } }) });
  // วันที่ใน GAQL แสดงเป็น D-n (n วันก่อนวันที่รัน)
  const $now = { setZone: () => ({ minus: ({ days }) => ({ toFormat: () => `D-${days}` }) }) }; // eslint-disable-line no-unused-vars
  gaql[n.name] = JSON.parse(eval(b.slice(3, -2))).query; // eslint-disable-line no-eval
}

// ---------- load files, identify each by its fieldMask (file names may be wrong)
const loaded = [];
for (const f of fs.readdirSync(dir)) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    loaded.push({ file: f, ...(Array.isArray(j) ? j[0] : j) });
  } catch (e) { console.error('skip', f, e.message); }
}
const sig = {
  campaigns: (m) => m.includes('campaignBudget.amountMicros'),
  ad_groups: (m) => m.includes('adGroup.cpcBidMicros'),
  ads: (m) => m.includes('adGroupAd.ad.type'),
  ad_assets: (m) => m.includes('adGroupAdAssetView'),
  campaign_assets: (m) => m.includes('campaignAsset.fieldType'),
  keywords: (m) => m.includes('effectiveCpcBidMicros'),
  negative_campaign: (m) => m.includes('campaignCriterion.keyword'),
  negative_ad_group: (m) => m.includes('adGroupCriterion.keyword.text') && !m.includes('metrics') && !m.includes('qualityInfo'),
  quality_score: (m) => m.includes('qualityInfo'),
  optimization_score: (m) => m.includes('optimizationScore'),
  search_terms: (m) => m.includes('searchTermView'),
  daily_90: (m) => m.includes('segments.date') && m.includes('campaign.name') && !m.includes('adGroup'),
};
const data = {};
for (const [k, test] of Object.entries(sig)) {
  const hits = loaded.filter((l) => test(l.fieldMask ?? ''));
  data[k] = hits[0] ?? null;
  data[k + '_files'] = hits.map((h) => h.file);
}

// ---------- helpers
const baht = (m) => Number(m ?? 0) / 1e6;
const fmt = (n, d = 2) => Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const int = (n) => Number(n).toLocaleString('en-US');
const pct = (a, b) => (b ? (a / b * 100).toFixed(1) + '%' : '');
const count = (a, f) => a.reduce((m, x) => { const v = f(x) ?? '(ไม่มีค่า)'; m[v] = (m[v] || 0) + 1; return m; }, {});
const table = (head, rows) => ['| ' + head.join(' | ') + ' |', '| ' + head.map(() => '---').join(' | ') + ' |',
  ...rows.map((r) => '| ' + r.map((c) => String(c ?? '').replace(/\|/g, '/')).join(' | ') + ' |')].join('\n');
const countTable = (label, obj) => table([label, 'จำนวน'], Object.entries(obj).sort((a, b) => b[1] - a[1]));
const R = (k) => data[k]?.results ?? [];

// ---------- field descriptions (Thai) for schemas
const DESC = {
  'campaign.id': 'ID แคมเปญ', 'campaign.name': 'ชื่อแคมเปญ', 'campaign.status': 'ENABLED / PAUSED',
  'campaign.advertisingChannelType': 'ชนิดแคมเปญ เช่น SEARCH, PERFORMANCE_MAX',
  'campaign.biddingStrategyType': 'กลยุทธ์บิด', 'campaign.optimizationScore': 'Optimization Score ของแคมเปญ 0–1 (ไม่มีค่า = Google ไม่คำนวณ เช่น แคมเปญหยุด)',
  'campaignBudget.amountMicros': 'งบต่อวัน (micros ÷ 1,000,000 = บาท)',
  'adGroup.id': 'ID กลุ่มโฆษณา', 'adGroup.name': 'ชื่อกลุ่มโฆษณา', 'adGroup.status': 'ENABLED / PAUSED', 'adGroup.type': 'ชนิดกลุ่ม',
  'adGroup.cpcBidMicros': 'บิด CPC ของกลุ่ม (micros) ไม่ถูกใช้เมื่อเป็น Maximize Conversions',
  'adGroupAd.ad.id': 'ID โฆษณา', 'adGroupAd.ad.name': 'ชื่อโฆษณา (RSA มักไม่มี)', 'adGroupAd.ad.type': 'ชนิดโฆษณา',
  'adGroupAd.status': 'ENABLED / PAUSED', 'adGroupAd.adStrength': 'Ad Strength: EXCELLENT / GOOD / AVERAGE / POOR / PENDING',
  'adGroupAd.policySummary.approvalStatus': 'สถานะอนุมัตินโยบาย', 'adGroupAd.ad.finalUrls': 'URL ปลายทาง',
  'adGroupAd.ad.responsiveSearchAd.headlines': 'headline ของ RSA พร้อม assetPerformanceLabel และสถานะนโยบายรายตัว',
  'adGroupAd.ad.responsiveSearchAd.descriptions': 'description ของ RSA',
  'campaignAsset.fieldType': 'ตำแหน่งที่ใช้ asset เช่น SITELINK, CALLOUT, LOGO', 'campaignAsset.status': 'สถานะการผูก asset',
  'asset.id': 'ID asset', 'asset.type': 'ชนิด asset', 'asset.name': 'ชื่อ asset (รูป/โลโก้)', 'asset.sitelinkAsset.linkText': 'ข้อความ sitelink',
  'asset.calloutAsset.calloutText': 'ข้อความ callout', 'asset.structuredSnippetAsset.header': 'หัวข้อ structured snippet',
  'asset.textAsset.text': 'ข้อความ asset', 'adGroupAdAssetView.fieldType': 'HEADLINE / DESCRIPTION', 'adGroupAdAssetView.pinnedField': 'ตำแหน่งที่ปักหมุด',
  'adGroupAdAssetView.enabled': 'เปิดใช้อยู่หรือไม่',
  'adGroupCriterion.criterionId': 'ID คีย์เวิร์ด', 'adGroupCriterion.keyword.text': 'คีย์เวิร์ด', 'adGroupCriterion.keyword.matchType': 'EXACT / PHRASE / BROAD',
  'adGroupCriterion.status': 'ENABLED / PAUSED', 'adGroupCriterion.cpcBidMicros': 'บิดระดับคีย์เวิร์ด (micros) ไม่มี = ใช้ของกลุ่ม',
  'adGroupCriterion.effectiveCpcBidMicros': 'บิดที่มีผลจริง (micros)',
  'adGroupCriterion.qualityInfo.qualityScore': 'Quality Score 1–10 (ไม่มีค่า = impressions ไม่พอให้ Google คำนวณ)',
  'adGroupCriterion.qualityInfo.creativeQualityScore': 'Ad relevance: BELOW_AVERAGE / AVERAGE / ABOVE_AVERAGE',
  'adGroupCriterion.qualityInfo.postClickQualityScore': 'Landing page experience', 'adGroupCriterion.qualityInfo.searchPredictedCtr': 'Expected CTR',
  'campaignCriterion.criterionId': 'ID negative', 'campaignCriterion.keyword.text': 'negative keyword', 'campaignCriterion.keyword.matchType': 'EXACT / PHRASE / BROAD',
  'customer.optimizationScore': 'Optimization Score ทั้งบัญชี 0–1', 'customer.optimizationScoreWeight': 'น้ำหนักที่ใช้รวมคะแนนหลายบัญชี (ใน MCC)',
  'searchTermView.searchTerm': 'คำที่ผู้ใช้พิมพ์ค้นจริง', 'searchTermView.status': 'ADDED = เพิ่มเป็นคีย์เวิร์ดแล้ว · EXCLUDED = เป็น negative · NONE = ยังไม่ทำอะไร',
  'segments.keyword.info.text': 'คีย์เวิร์ดที่ match คำค้นนี้', 'segments.keyword.info.matchType': 'match type ของคีย์เวิร์ดนั้น',
  'metrics.impressions': 'จำนวนการแสดงผล (int64 มาเป็น string)', 'metrics.clicks': 'จำนวนคลิก (string)',
  'metrics.costMicros': 'ค่าใช้จ่าย (micros string ÷ 1,000,000 = บาท)', 'metrics.conversions': 'conversion (ทศนิยมได้ เพราะแบ่งเครดิต)',
  'metrics.conversionsValue': 'มูลค่า conversion (บาท)',
};

function typeOf(v) {
  if (Array.isArray(v)) return { type: 'array', items: { type: 'object', additionalProperties: true } };
  if (typeof v === 'number') return { type: 'number' };
  if (typeof v === 'boolean') return { type: 'boolean' };
  return { type: 'string' };
}
function getPath(o, p) { return p.split('.').reduce((x, k) => x?.[k], o); }
function schemaFor(mask, rows) {
  const root = { type: 'object', properties: {} };
  for (const f of mask.split(',')) {
    const parts = f.split('.');
    let node = root;
    parts.forEach((p, i) => {
      if (i === parts.length - 1) {
        const sample = rows.map((r) => getPath(r, f)).find((v) => v !== undefined);
        node.properties[p] = { ...typeOf(sample), description: DESC[f] ?? f };
      } else {
        node.properties[p] ??= { type: 'object', properties: {} };
        node = node.properties[p];
      }
    });
  }
  // resourceName ทุก object
  for (const v of Object.values(root.properties)) if (v.properties) v.properties.resourceName ??= { type: 'string', description: 'resource name ใช้อ้างอิงตอน mutate' };
  return root;
}
const shrink = (row) => JSON.parse(JSON.stringify(row, (k, v) => (Array.isArray(v) && v.length > 3 ? v.slice(0, 3) : v)));

// ---------- per-operation summaries (markdown, real numbers only)
const S = {};
{
  const rows = R('campaigns');
  const live = rows.filter((r) => +r.metrics.impressions);
  const t = live.reduce((a, r) => ({ c: a.c + baht(r.metrics.costMicros), v: a.v + r.metrics.conversions, cl: a.cl + +r.metrics.clicks, i: a.i + +r.metrics.impressions }), { c: 0, v: 0, cl: 0, i: 0 });
  S.campaigns = `**${rows.length} แคมเปญ** มียอด ${live.length} แคมเปญ ใช้ไป ฿${fmt(t.c)} ได้ ${fmt(t.v, 1)} conversion (CPA ฿${fmt(t.c / t.v)}, CTR ${pct(t.cl, t.i)})\n\n` +
    table(['แคมเปญ', 'สถานะ', 'ชนิด', 'งบ/วัน ฿', 'คลิก', 'CTR', 'ค่าใช้จ่าย ฿', 'Conv.', 'CPA ฿'],
      rows.sort((a, b) => b.metrics.costMicros - a.metrics.costMicros).map((r) => [r.campaign.name, r.campaign.status, r.campaign.advertisingChannelType,
        r.campaignBudget?.amountMicros ? int(baht(r.campaignBudget.amountMicros)) : '-', int(r.metrics.clicks), pct(+r.metrics.clicks, +r.metrics.impressions),
        fmt(baht(r.metrics.costMicros)), fmt(r.metrics.conversions, 1), r.metrics.conversions ? fmt(baht(r.metrics.costMicros) / r.metrics.conversions) : '']));
}
{
  const rows = R('ad_groups');
  const live = rows.filter((r) => +r.metrics.impressions).sort((a, b) => b.metrics.costMicros - a.metrics.costMicros);
  S.ad_groups = `**${rows.length} กลุ่ม** มียอด ${live.length} กลุ่ม (เรียงตามค่าใช้จ่าย)\n\n` +
    table(['แคมเปญ', 'กลุ่ม', 'คลิก', 'CTR', 'ค่าใช้จ่าย ฿', 'Conv.', 'CPA ฿'], live.map((r) => [r.campaign.name, r.adGroup.name, int(r.metrics.clicks),
      pct(+r.metrics.clicks, +r.metrics.impressions), fmt(baht(r.metrics.costMicros)), fmt(r.metrics.conversions, 1),
      r.metrics.conversions ? fmt(baht(r.metrics.costMicros) / r.metrics.conversions, 0) : '']));
}
{
  const rows = R('ads');
  S.ads = `**${rows.length} โฆษณา** ทั้งหมดเป็น RSA\n\n` + countTable('สถานะ / Ad Strength', count(rows, (r) => `${r.adGroupAd.status} / ${r.adGroupAd.adStrength}`)) +
    '\n\n' + countTable('สถานะนโยบาย', count(rows, (r) => r.adGroupAd.policySummary?.approvalStatus)) +
    '\n\nโฆษณา ENABLED ที่ Ad Strength = POOR:\n\n' +
    table(['แคมเปญ', 'กลุ่ม', 'headline', 'description'], rows.filter((r) => r.adGroupAd.status === 'ENABLED' && r.adGroupAd.adStrength === 'POOR')
      .map((r) => [r.campaign.name, r.adGroup.name, r.adGroupAd.ad.responsiveSearchAd?.headlines?.length ?? 0, r.adGroupAd.ad.responsiveSearchAd?.descriptions?.length ?? 0]));
}
{
  const rows = R('ad_assets');
  const agName = Object.fromEntries(R('ad_groups').map((r) => [r.adGroup.id, r.adGroup.name]));
  const on = rows.filter((r) => r.adGroupAdAssetView.enabled);
  const byText = {};
  for (const r of on) {
    const k = r.adGroupAdAssetView.fieldType + '§' + (r.asset.textAsset?.text ?? r.asset.id);
    byText[k] ??= { imp: 0, clk: 0, n: 0 };
    byText[k].imp += +r.metrics.impressions; byText[k].clk += +r.metrics.clicks; byText[k].n++;
  }
  const top = Object.entries(byText).sort((a, b) => b[1].clk - a[1].clk);
  S.ad_assets_full = rows.length ? `**${rows.length} แถว** (asset × โฆษณา) เปิดอยู่ ${on.length} · asset ไม่ซ้ำ ${Object.keys(byText).length} ข้อความ\n\n` +
    table(['ชนิด', 'เปิด', 'ปิด', 'ปักหมุด'], ['HEADLINE', 'DESCRIPTION'].map((t) => {
      const x = rows.filter((r) => r.adGroupAdAssetView.fieldType === t);
      return [t, x.filter((r) => r.adGroupAdAssetView.enabled).length, x.filter((r) => !r.adGroupAdAssetView.enabled).length,
        x.filter((r) => r.adGroupAdAssetView.pinnedField && r.adGroupAdAssetView.pinnedField !== 'UNSPECIFIED').length];
    })) +
    '\n\nข้อความที่ได้คลิกมากสุด 15 อันดับ (รวมทุกโฆษณาที่ใช้):\n\n' + table(['ชนิด', 'ข้อความ', 'ใช้ในโฆษณา', 'Impr.', 'คลิก', 'CTR'],
      top.slice(0, 15).map(([k, v]) => [...k.split('§'), v.n, int(v.imp), int(v.clk), pct(v.clk, v.imp)])) +
    `\n\nกลุ่มโฆษณาที่มี asset: ${[...new Set(rows.map((r) => agName[r.adGroup.id] ?? r.adGroup.id))].join(', ')}` : null;
}
S.ad_assets = S.ad_assets_full ? S.ad_assets_full :'**ยังไม่มีผลลัพธ์** ไม่มีไฟล์ไหนเป็น output ของ `Fetch Ad Assets` (Ads.txt เป็นสำเนาของ Ad Groups, Ad-Assets.txt เป็นผลของ Fetch Ads) ต้องคัด output ของ node นี้มาใหม่';
{
  const rows = R('campaign_assets');
  S.campaign_assets = `**${rows.length} asset** ที่ผูกกับแคมเปญ\n\n` + table(['แคมเปญ', 'ชนิด (fieldType)', 'จำนวน'],
    Object.entries(count(rows, (r) => r.campaign.name + '§' + r.campaignAsset.fieldType)).sort().map(([k, v]) => [...k.split('§'), v]));
}
{
  const rows = R('keywords');
  const live = rows.filter((r) => +r.metrics.costMicros).sort((a, b) => b.metrics.costMicros - a.metrics.costMicros);
  const zero = rows.filter((r) => +r.metrics.costMicros > 0 && !r.metrics.conversions);
  S.keywords = `**${rows.length} คีย์เวิร์ด** มีค่าใช้จ่าย ${live.length} ตัว · ใช้เงินแต่ไม่มี conversion ${zero.length} ตัว รวม ฿${fmt(zero.reduce((a, r) => a + baht(r.metrics.costMicros), 0))}\n\n` +
    countTable('สถานะ / match type', count(rows, (r) => `${r.adGroupCriterion.status} / ${r.adGroupCriterion.keyword.matchType}`)) +
    '\n\nค่าใช้จ่ายสูงสุด 15 อันดับ:\n\n' + table(['คีย์เวิร์ด', 'match', 'กลุ่ม', 'คลิก', 'ค่าใช้จ่าย ฿', 'Conv.', 'CPA ฿'],
      live.slice(0, 15).map((r) => [r.adGroupCriterion.keyword.text, r.adGroupCriterion.keyword.matchType, r.adGroup.name, int(r.metrics.clicks),
        fmt(baht(r.metrics.costMicros)), fmt(r.metrics.conversions, 1), r.metrics.conversions ? fmt(baht(r.metrics.costMicros) / r.metrics.conversions, 0) : '']));
}
{
  const rows = R('negative_campaign');
  S.negative_campaign = `**${rows.length} negative** ระดับแคมเปญ (ไม่รวม negative list ที่แชร์)\n\n` + table(['แคมเปญ', 'BROAD', 'PHRASE', 'EXACT', 'รวม'],
    Object.entries(count(rows, (r) => r.campaign.name)).sort((a, b) => b[1] - a[1]).map(([c, n]) => {
      const m = count(rows.filter((r) => r.campaign.name === c), (r) => r.campaignCriterion.keyword.matchType);
      return [c, m.BROAD ?? 0, m.PHRASE ?? 0, m.EXACT ?? 0, n];
    }));
}
{
  const rows = R('negative_ad_group');
  S.negative_ad_group = `**${rows.length} negative** ระดับกลุ่มโฆษณา\n\n` + table(['แคมเปญ', 'กลุ่ม', 'BROAD', 'PHRASE', 'EXACT', 'รวม'],
    Object.entries(count(rows, (r) => r.campaign.name + '§' + r.adGroup.name)).sort((a, b) => b[1] - a[1]).map(([k, n]) => {
      const m = count(rows.filter((r) => r.campaign.name + '§' + r.adGroup.name === k), (r) => r.adGroupCriterion.keyword.matchType);
      return [...k.split('§'), m.BROAD ?? 0, m.PHRASE ?? 0, m.EXACT ?? 0, n];
    }));
}
{
  const rows = R('quality_score');
  const q = rows.map((r) => r.adGroupCriterion.qualityInfo ?? {});
  const has = q.filter((x) => x.qualityScore != null);
  const comp = (k) => count(has, (x) => x[k]);
  const lvl = ['ABOVE_AVERAGE', 'AVERAGE', 'BELOW_AVERAGE'];
  S.quality_score = `**${rows.length} คีย์เวิร์ด** มี Quality Score ${has.length} ตัว (อีก ${rows.length - has.length} ตัวไม่มีค่า เพราะ impressions ไม่พอ) · QS เฉลี่ย ${fmt(has.reduce((a, x) => a + x.qualityScore, 0) / has.length, 1)}\n\n` +
    table(['Quality Score', 'จำนวน'], Array.from({ length: 10 }, (_, i) => [10 - i, count(has, (x) => x.qualityScore)[10 - i] ?? 0])) +
    '\n\nองค์ประกอบคะแนน (เฉพาะตัวที่มี QS):\n\n' +
    table(['องค์ประกอบ', ...lvl], [['Expected CTR', 'searchPredictedCtr'], ['Ad relevance', 'creativeQualityScore'], ['Landing page experience', 'postClickQualityScore']]
      .map(([n, k]) => [n, ...lvl.map((l) => comp(k)[l] ?? 0)])) +
    '\n\nQS ต่ำ (≤ 4):\n\n' + table(['คีย์เวิร์ด', 'match', 'กลุ่ม', 'QS', 'CTR', 'Ad rel.', 'Landing'],
      rows.filter((r) => (r.adGroupCriterion.qualityInfo?.qualityScore ?? 99) <= 4).map((r) => {
        const x = r.adGroupCriterion.qualityInfo;
        return [r.adGroupCriterion.keyword.text, r.adGroupCriterion.keyword.matchType, r.adGroup.name, x.qualityScore, x.searchPredictedCtr, x.creativeQualityScore, x.postClickQualityScore];
      }));
}
{
  const rows = R('optimization_score');
  const acc = rows[0]?.customer?.optimizationScore;
  S.optimization_score = `**ทั้งบัญชี ${acc != null ? (acc * 100).toFixed(1) + '%' : '-'}**\n\n` +
    table(['แคมเปญ', 'Optimization Score'], rows.map((r) => [r.campaign.name, r.campaign.optimizationScore != null ? (r.campaign.optimizationScore * 100).toFixed(1) + '%' : 'ไม่มีค่า']));
}
{
  const rows = R('search_terms');
  const byCost = [...rows].sort((a, b) => b.metrics.costMicros - a.metrics.costMicros);
  const waste = rows.filter((r) => +r.metrics.costMicros > 0 && !r.metrics.conversions).sort((a, b) => b.metrics.costMicros - a.metrics.costMicros);
  S.search_terms = `**${rows.length} คำค้นหา**${rows.length >= 1000 ? ' (ชนเพดาน LIMIT 1000 ใน query อาจมีมากกว่านี้)' : ''} · ใช้เงินแต่ไม่มี conversion ${waste.length} คำ รวม ฿${fmt(waste.reduce((a, r) => a + baht(r.metrics.costMicros), 0))}\n\n` +
    countTable('สถานะ', count(rows, (r) => r.searchTermView.status)) +
    '\n\nค่าใช้จ่ายสูงสุด 15 อันดับ:\n\n' + table(['คำค้นหา', 'คีย์เวิร์ดที่ match', 'คลิก', 'ค่าใช้จ่าย ฿', 'Conv.', 'สถานะ'],
      byCost.slice(0, 15).map((r) => [r.searchTermView.searchTerm, `${r.segments?.keyword?.info?.text ?? ''} [${r.segments?.keyword?.info?.matchType ?? ''}]`, int(r.metrics.clicks), fmt(baht(r.metrics.costMicros)), fmt(r.metrics.conversions, 1), r.searchTermView.status])) +
    '\n\nใช้เงินแต่ไม่มี conversion 15 อันดับ (ตัวเลือกทำ negative):\n\n' + table(['คำค้นหา', 'คลิก', 'ค่าใช้จ่าย ฿', 'สถานะ'],
      waste.slice(0, 15).map((r) => [r.searchTermView.searchTerm, int(r.metrics.clicks), fmt(baht(r.metrics.costMicros)), r.searchTermView.status]));
}

{
  const rows = R('daily_90');
  if (!rows.length) {
    S.daily_90 = '**ยังไม่มีผลลัพธ์** ต้องรัน node `Fetch Daily 90 Days` แล้วคัด output มาเก็บเป็นไฟล์ (เช่น `Daily-90-Days.txt`) ในโฟลเดอร์ผลลัพธ์';
  } else {
    // ช่วงนับถอยหลังจากวันล่าสุดในข้อมูล (= เมื่อวานของวันที่ดึง)
    const last = rows.map((r) => r.segments.date).sort().at(-1);
    const fromOf = (d) => { const t = new Date(last + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() - d + 1); return t.toISOString().slice(0, 10); };
    const sum = (x) => x.reduce((a, r) => ({ i: a.i + +r.metrics.impressions, c: a.c + +r.metrics.clicks, m: a.m + baht(r.metrics.costMicros), v: a.v + r.metrics.conversions, cv: a.cv + (r.metrics.conversionsValue ?? 0) }), { i: 0, c: 0, m: 0, v: 0, cv: 0 });
    const W = [7, 30, 90].map((d) => ({ d, from: fromOf(d), rows: rows.filter((r) => r.segments.date >= fromOf(d)) }));
    const days = new Set(rows.map((r) => r.segments.date)).size;
    const camps = [...new Set(rows.map((r) => r.campaign.name))];
    S.daily_90 = `**${rows.length} แถว** (แคมเปญ × วัน) ข้อมูลถึง ${last} มีวันที่มียอด ${days} วัน · Google ส่งเฉพาะวันที่มี impressions\n\n` +
      table(['ช่วง', 'ตั้งแต่', 'Impr.', 'คลิก', 'CTR', 'ค่าใช้จ่าย ฿', 'ค่าใช้จ่ายเฉลี่ย/วัน ฿', 'Conv.', 'CPA ฿', 'มูลค่า conv. ฿'],
        W.map(({ d, from, rows: x }) => { const t = sum(x); return [`${d} วัน`, from, int(t.i), int(t.c), pct(t.c, t.i), fmt(t.m), fmt(t.m / d), fmt(t.v, 1), t.v ? fmt(t.m / t.v) : '', fmt(t.cv)]; })) +
      '\n\nรายแคมเปญ:\n\n' + table(['แคมเปญ', 'ค่าใช้จ่าย 7 วัน ฿', 'Conv. 7', 'CPA 7 ฿', 'ค่าใช้จ่าย 30 วัน ฿', 'Conv. 30', 'CPA 30 ฿', 'ค่าใช้จ่าย 90 วัน ฿', 'Conv. 90', 'CPA 90 ฿'],
        camps.map((c) => [c, ...W.flatMap(({ rows: x }) => { const t = sum(x.filter((r) => r.campaign.name === c)); return [fmt(t.m), fmt(t.v, 1), t.v ? fmt(t.m / t.v, 0) : '']; })])
          .sort((a, b) => Number(String(b[7]).replace(/,/g, '')) - Number(String(a[7]).replace(/,/g, ''))));
  }
}

// ---------- operations
const OPS = [
  ['campaigns', 'Fetch Campaigns', '1. แคมเปญและกลุ่มโฆษณา', 'แคมเปญ + งบ + metrics'],
  ['ad_groups', 'Fetch Ad Groups', '1. แคมเปญและกลุ่มโฆษณา', 'กลุ่มโฆษณา + metrics'],
  ['ads', 'Fetch Ads', '2. โฆษณาและ assets', 'โฆษณา (RSA) + Ad Strength + สถานะอนุมัติ'],
  ['ad_assets', 'Fetch Ad Assets', '2. โฆษณาและ assets', 'headline / description รายตัวในโฆษณา'],
  ['campaign_assets', 'Fetch Campaign Assets', '2. โฆษณาและ assets', 'sitelink / callout / snippet / รูป ที่ผูกกับแคมเปญ'],
  ['keywords', 'Fetch Keywords', '3. คีย์เวิร์ดและ negative', 'คีย์เวิร์ด + บิด + metrics'],
  ['negative_campaign', 'Fetch Negative Keywords Campaign', '3. คีย์เวิร์ดและ negative', 'negative keyword ระดับแคมเปญ'],
  ['negative_ad_group', 'Fetch Negative Keywords Ad Group', '3. คีย์เวิร์ดและ negative', 'negative keyword ระดับกลุ่มโฆษณา'],
  ['quality_score', 'Fetch Quality Score', '4. คะแนน', 'Quality Score + องค์ประกอบ 3 ตัว'],
  ['optimization_score', 'Fetch Optimization Score', '4. คะแนน', 'Optimization Score บัญชีและแคมเปญ'],
  ['search_terms', 'Fetch Search Terms', '5. คำค้นหา', 'คำค้นหาจริง + คีย์เวิร์ดที่ match'],
  ['daily_90', 'Fetch Daily 90 Days', '6. รายงาน 7 / 30 / 90 วัน', 'ยอดรายวันรายแคมเปญ 90 วัน ตัดเป็นรายงาน 7 / 30 / 90 วัน'],
];

const paths = {};
for (const [key, node, tag, summary] of OPS) {
  const d = data[key];
  const rows = d?.results ?? [];
  const files = data[key + '_files'];
  const src = files.length ? `ไฟล์ผลลัพธ์: \`${files.join('`, `')}\`` : 'ไม่มีไฟล์ผลลัพธ์';
  paths[`/read/${key}`] = {
    post: {
      tags: [tag],
      summary: `${node} — ${summary}`,
      operationId: key,
      description: `**เรียกจริง:** \`POST /customers/{customerId}/googleAds:search\` (path ในหน้านี้แยกตาม node เท่านั้น)\n\n${src}\n\n${S[key]}`,
      parameters: [{ $ref: '#/components/parameters/CustomerId' }, { $ref: '#/components/parameters/LoginCustomerId' }],
      requestBody: { required: true, content: { 'application/json': {
        schema: { type: 'object', required: ['query'], properties: { query: { type: 'string', description: 'GAQL (snake_case)' } } },
        example: { query: gaql[node] ?? '' } } } },
      responses: {
        200: { description: d ? `สำเร็จ · ${rows.length} แถว · ตัวอย่าง 2 แถวแรกจากผลจริง (array ยาวตัดเหลือ 3)` : 'ยังไม่มีผลจริง',
          content: { 'application/json': {
            schema: { type: 'object', properties: {
              results: { type: 'array', items: d ? schemaFor(d.fieldMask, rows) : { type: 'object' } },
              fieldMask: { type: 'string' }, queryResourceConsumption: { type: 'string' }, nextPageToken: { type: 'string', description: 'มีเมื่อเกิน 10,000 แถว' } } },
            ...(d ? { example: { results: rows.slice(0, 2).map(shrink), fieldMask: d.fieldMask, queryResourceConsumption: d.queryResourceConsumption } } : {}) } } },
        default: { $ref: '#/components/responses/GoogleError' },
      },
    },
  };
}

const customer = (R('campaigns')[0]?.campaign?.resourceName ?? '').split('/')[1] ?? '';
const spec = {
  openapi: '3.1.0',
  info: {
    title: 'Google Ads — ข้อมูลที่ดึงได้ (Connection Test)',
    version: 'v26',
    description: [
      `ผลจาก workflow **Smartboss Ads - Connection Test (read-only)** ดึงเมื่อ 2026-12-11 ช่วงวันที่ \`${RANGE}\` บัญชี \`${customer}\``,
      '',
      customer === '1234567890' ? '> ⚠️ บัญชี 123-456-7890 เป็น**บัญชีจริง** (CLAUDE.md) การดึงครั้งนี้อ่านอย่างเดียว ไม่มีการแก้ค่า' : '',
      '',
      '- ทุก operation คือ `POST https://googleads.googleapis.com/v26/customers/{customerId}/googleAds:search` ต่างกันแค่ GAQL',
      '- credential ใน n8n: **Google Service Account API** (scope `https://www.googleapis.com/auth/adwords`)',
      '- เงินเป็น micros (÷ 1,000,000 = บาท) · int64 มาเป็น string · GAQL snake_case → JSON camelCase',
      '- ตารางในแต่ละ operation คำนวณจากผลจริง ไม่มีตัวเลขแต่งเพิ่ม',
    ].join('\n'),
  },
  servers: [{ url: 'https://googleads.googleapis.com/v26', description: 'path จริงคือ /customers/{customerId}/googleAds:search' }],
  security: [{ googleServiceAccount: [] }],
  tags: [...new Set(OPS.map((o) => o[2]))].map((name) => ({ name })),
  paths,
  components: {
    securitySchemes: { googleServiceAccount: { type: 'http', scheme: 'bearer', description: 'access token จาก service account (n8n ขอให้เอง)' } },
    parameters: {
      CustomerId: { name: 'customerId', in: 'path', required: true, description: '10 หลัก ไม่มีขีด', schema: { type: 'string', example: customer } },
      LoginCustomerId: { name: 'login-customer-id', in: 'header', required: false, description: 'เลข MCC เมื่อเข้าบัญชีลูกผ่าน manager', schema: { type: 'string' } },
    },
    responses: {
      GoogleError: { description: 'error ของ Google ดู `error.details[0].errors[0].errorCode` (เช่น `authorizationError: USER_PERMISSION_DENIED`)',
        content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } } },
    },
  },
};

fs.writeFileSync(outFile, JSON.stringify(spec, null, 2) + '\n');
console.log('wrote', outFile, fs.statSync(outFile).size, 'bytes');
for (const [k] of OPS) console.log(k.padEnd(20), data[k + '_files'].join(',') || '-', R(k).length);
