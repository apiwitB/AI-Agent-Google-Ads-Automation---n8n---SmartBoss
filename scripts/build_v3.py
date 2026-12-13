#!/usr/bin/env python
"""Build workflows/smartboss-ads-agent-v3.json from the LIVE v2 export.

Usage (run with isolated mode):
    python -I scripts/build_v3.py <v2-live.json> [out.json]

v2 (Nk4HLrDdbDySfY9Z) is never touched: this only reads its export and writes a
new workflow file with a NEW id. Contract: docs/ads-agent-v3-keyword-spec.md
(sections 2, 3, 4, 6).
"""
import copy
import json
import os
import re
import secrets
import string
import sys
import uuid

V2_ID = 'Nk4HLrDdbDySfY9Z'
MOCK_ID = 'wiF7S9j0QUFGkJgx'
SB_CRED = {'httpHeaderAuth': {'id': 'QI1Lcn4IpO46zCAH', 'name': 'Smartboss Ads API'}}
LLM_CRED = {'openAiApi': {'id': '11sDKfxzdK04osEV', 'name': 'OpenAI Mock'}}
NAME = 'Smartboss Ads Agent v3 - Budget + Keyword'

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SRC = sys.argv[1]
OUT = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, 'workflows', 'smartboss-ads-agent-v3.json')

w = json.load(open(SRC, encoding='utf-8'))
if isinstance(w, list):
    w = w[0]
assert w['id'] == V2_ID, 'source must be the v2 export'

# ---------------------------------------------------------------- identity
new_id = None
if os.path.exists(OUT):  # keep the id stable across rebuilds
    try:
        prev = json.load(open(OUT, encoding='utf-8'))
        prev = prev[0] if isinstance(prev, list) else prev
        new_id = prev.get('id')
    except Exception:
        new_id = None
if not new_id:
    new_id = ''.join(secrets.choice(string.ascii_letters + string.digits) for _ in range(16))
assert new_id not in (V2_ID, MOCK_ID), 'new id must differ from v2 / mock ids'

# ---------------------------------------------------------------- renames
RENAMES = {
    'Apply New Budget': 'Apply Change',
    'Read Current Budget': 'Read Current Value',
    'Read Back Budget': 'Read Back Value',
    'MOCK · Apply New Budget': 'MOCK · Apply Change',
    'MOCK · Read Current Budget': 'MOCK · Read Current Value',
    'MOCK · Read Back Budget': 'MOCK · Read Back Value',
}
raw = json.dumps(w, ensure_ascii=False)
for old, new in RENAMES.items():
    raw = raw.replace('"%s"' % old, '"%s"' % new)          # node names / connection keys / targets
    raw = raw.replace("$('%s')" % old, "$('%s')" % new)      # expression references
w = json.loads(raw)

nodes = w['nodes']
conns = w['connections']
by_name = {n['name']: n for n in nodes}


def N(name):
    return by_name[name]


def uid(seed=None):
    return str(uuid.uuid4())


def add(node):
    assert node['name'] not in by_name, 'duplicate node ' + node['name']
    nodes.append(node)
    by_name[node['name']] = node
    return node


def mk(name, typ, tv, pos, params, **extra):
    d = {'parameters': params, 'id': uid(), 'name': name, 'type': typ, 'typeVersion': tv, 'position': list(pos)}
    d.update(extra)
    return add(d)


def link(src, dst, out=0, kind='main'):
    c = conns.setdefault(src, {}).setdefault(kind, [])
    while len(c) <= out:
        c.append([])
    c[out].append({'node': dst, 'type': kind, 'index': 0})


def unlink_all(src):
    conns.pop(src, None)


def set_conn(src, outs, kind='main'):
    """outs: list (per output) of list of target names"""
    conns[src] = {kind: [[{'node': t, 'type': kind, 'index': 0} for t in o] for o in outs]}


WC = "$('Workflow Config').first().json"
ADS_URL_PREFIX = "=https://googleads.googleapis.com/{{ " + WC + ".ads_api_version }}/customers/"
LOGIN_HDR = ("={{ JSON.stringify(" + WC + ".login_customer_id ? { 'login-customer-id': String(" + WC +
             ".login_customer_id).replace(/-/g, '') } : {}) }}")
SB_BASE = ("{{ " + WC + ".debug_mode ? " + WC + ".mock_base_url + '/sb?scenario=' + " + WC +
           ".mock_scenario + '&ep=' : " + WC + ".smartboss_base_url }}")
MOCK_GADS = "={{ " + WC + ".mock_base_url }}/gads?scenario={{ " + WC + ".mock_scenario }}&op="

# ---------------------------------------------------------------- top level
w['id'] = new_id
w['name'] = NAME
w['active'] = False
w['description'] = ('v3 = v2 + เลน Keyword (หยุดคีย์เวิร์ดเปลืองเงิน / เพิ่มคำเชิงลบ) + เลนปรับค่าแบบทั่วไป '
                    '(Apply Change จุดเดียวที่เขียน Google Ads). ต้นแบบคือ v2 (Nk4HLrDdbDySfY9Z) ที่เก็บไว้เป็น backup')
for k in ('createdAt', 'updatedAt', 'versionId', 'activeVersionId', 'versionCounter', 'triggerCount',
          'sourceWorkflowId', 'shared', 'versionMetadata', 'isArchived'):
    w.pop(k, None)
w['tags'] = []
w['pinData'] = {}

wh = N('Smartboss Webhook')
wh['parameters']['path'] = 'smartboss-ads-agent-v3'
wh['webhookId'] = uid()

hb = N('Send Heartbeat')
hb['parameters']['jsonBody'] = '{ "version": "3.0", "workflow": "ads-agent-manager-v3" }'

# ---------------------------------------------------------------- Workflow Config (append only)
cfg = N('Workflow Config')['parameters']['assignments']['assignments']
assert len(cfg) == 14 and cfg[13]['name'] == 'mock_scenario'
for i, (k, v, t) in enumerate([
    ('kw_min_clicks', 30, 'number'),
    ('kw_min_cost', 1500, 'number'),
    ('st_min_clicks', 10, 'number'),
    ('st_min_cost', 300, 'number'),
    ('brand_terms', 'ซีบรีซ,seabreeze', 'string'),
    ('negative_match_type', 'EXACT', 'string'),
    ('max_negatives_per_proposal', 10, 'number'),
    ('kw_max_pauses_per_campaign', 2, 'number'),
    ('auto_apply_types', 'set_campaign_budget,pause_keyword,add_negative_keywords', 'string'),
]):
    cfg.append({'id': 'c%d' % (15 + i), 'name': k, 'value': v, 'type': t})

# ---------------------------------------------------------------- layout shift for the execute lane
def shift_x(x):
    d = 0
    if x >= 6864:
        d += 224
    if x >= 7392:
        d += 224
    if x >= 9952:
        d += 224
    return x + d


EXEC_NODES = [
    'Log Kill Switch Block', 'Debug Mode? (Read Current)', 'MOCK · Read Current Value', 'Read Current Value',
    'Value Still Matches?', 'Debug Mode? (Apply)', 'MOCK · Apply Change', 'Apply Change',
    'Debug Mode? (Read Back)', 'MOCK · Read Back Value', 'Read Back Value', 'Result: Stale',
    'Result: Applied', 'Result: Failed', 'Write Audit Log', 'Route Outcome', 'Report Result To Smartboss',
    'Post Auto Change In Chat', 'Offer Undo Card', 'Ask Human With New Value', 'Post Auto Failure In Chat',
]
for nm in EXEC_NODES:
    p = N(nm)['position']
    p[0] = shift_x(p[0])

# ---------------------------------------------------------------- generalized execute lane
# --- Prepare Auto Change / Prepare Approved Change: common change item
ZERO_FIELDS = [
    ('change_type', 'set_campaign_budget', 'string'), ('ad_group_id', '', 'string'), ('criterion_id', '', 'string'),
    ('keyword_text', '', 'string'), ('negatives', '={{ [] }}', 'array'), ('before_value', '', 'string'),
    ('after_value', '', 'string'), ('target_label', '', 'string'),
]
pa = N('Prepare Auto Change')['parameters']['assignments']['assignments']
for i, (k, v, t) in enumerate(ZERO_FIELDS):
    pa.append({'id': 'a%d' % (11 + i), 'name': k, 'value': v, 'type': t})

ap = N('Prepare Approved Change')['parameters']['assignments']['assignments']
P = '$json.proposal'
byname = {a['name']: a for a in ap}
byname['before_amount']['value'] = '={{ ' + P + '.before?.amount ?? 0 }}'
byname['new_amount']['value'] = '={{ ' + P + '.approved?.amount ?? ' + P + '.proposed?.amount ?? 0 }}'
NEGS = '(' + P + '.approved?.keywords ?? ' + P + '.proposed?.keywords ?? [])'
for i, (k, v, t) in enumerate([
    ('change_type', '={{ ' + P + '.type ?? \'set_campaign_budget\' }}', 'string'),
    ('ad_group_id', '={{ String(' + P + '.ad_group_id ?? \'\') }}', 'string'),
    ('criterion_id', '={{ String(' + P + '.target_id ?? \'\') }}', 'string'),
    ('keyword_text', '={{ ' + P + '.target_name ?? \'\' }}', 'string'),
    ('negatives', '={{ ' + NEGS + ' }}', 'array'),
    ('before_value', '={{ ' + P + '.type === \'set_campaign_budget\' ? \'\' : (' + P + '.before?.status ?? \'-\') }}', 'string'),
    ('after_value', '={{ ' + P + '.type === \'pause_keyword\' ? \'PAUSED\' : ' + P + '.type === \'enable_keyword\' ? \'ENABLED\' : ' + P +
     '.type === \'add_negative_keywords\' ? \'เพิ่มคำเชิงลบ \' + ' + NEGS + '.length + \' คำ\' : \'\' }}', 'string'),
    ('target_label', '={{ ' + P + '.type === \'add_negative_keywords\' ? \'คำเชิงลบ \' + ' + NEGS + '.length + \' คำ\' : ' + P +
     '.target_name ? \'คีย์เวิร์ด "\' + ' + P + '.target_name + \'"\' : \'\' }}', 'string'),
]):
    ap.append({'id': 'h%d' % (11 + i), 'name': k, 'value': v, 'type': t})

# --- Kill Switch Off? -> Build Read Request -> Debug Mode? (Read Current)
BUILD_READ = r'''// Builds the read query for the current change type (one query per item).
// Only numeric ids are allowed into GAQL strings.
const j = $json;
const type = j.change_type || 'set_campaign_budget';
const isId = (v) => /^\d+$/.test(String(v ?? ''));
if (!isId(j.campaign_id)) throw new Error('campaign_id ไม่ใช่ตัวเลข: ' + j.campaign_id);
let read_query;
if (type === 'set_campaign_budget') {
  read_query = 'SELECT campaign.id, campaign.campaign_budget, campaign_budget.amount_micros FROM campaign WHERE campaign.id = ' + j.campaign_id;
} else if (type === 'pause_keyword' || type === 'enable_keyword') {
  if (!isId(j.ad_group_id) || !isId(j.criterion_id)) throw new Error('ad_group_id / criterion_id ไม่ถูกต้อง');
  read_query = "SELECT ad_group.id, ad_group_criterion.criterion_id, ad_group_criterion.status, ad_group_criterion.keyword.text FROM ad_group_criterion WHERE ad_group.id = " + j.ad_group_id + " AND ad_group_criterion.type = 'KEYWORD' AND ad_group_criterion.negative = FALSE AND ad_group_criterion.status != 'REMOVED'";
} else if (type === 'add_negative_keywords') {
  read_query = "SELECT campaign.id, campaign_criterion.criterion_id, campaign_criterion.keyword.text, campaign_criterion.keyword.match_type FROM campaign_criterion WHERE campaign.id = " + j.campaign_id + " AND campaign_criterion.negative = TRUE AND campaign_criterion.type = 'KEYWORD'";
} else {
  throw new Error('ไม่รองรับชนิดคำขอ: ' + type);
}
return { json: { ...j, change_type: type, read_query } };'''
mk('Build Read Request', 'n8n-nodes-base.code', 2, (6864, 496),
   {'mode': 'runOnceForEachItem', 'jsCode': BUILD_READ},
   notes='Why Code: เลือก GAQL ตามชนิดคำขอ (งบ / คีย์เวิร์ด / คำเชิงลบ) และกันค่าที่ไม่ใช่ตัวเลขเข้า query')
set_conn('Kill Switch Off?', [['Build Read Request'], ['Log Kill Switch Block']])
set_conn('Build Read Request', [['Debug Mode? (Read Current)']])

# --- Read Current Value (real + mock)
rc = N('Read Current Value')
rc['parameters']['url'] = ADS_URL_PREFIX + '{{ $json.customer_id }}/googleAds:search'
rc['parameters']['jsonBody'] = '={{ JSON.stringify({ query: $json.read_query }) }}'
rc['notes'] = 'Why HTTP: the built-in Google Ads node cannot read budgets, keywords or negatives with GAQL.'
rc['position'] = [7328, 560]
mrc = N('MOCK · Read Current Value')
mrc['parameters']['jsonBody'] = '={{ JSON.stringify({ query: $json.read_query }) }}'
mrc['notes'] = 'MOCK: no OAuth. Scenario stale returns ฿1,650 instead of ฿1,500; kw_* scenarios return keyword / negative fixtures.'
mrc['position'] = [7328, 380]
N('Debug Mode? (Read Current)')['position'] = [7088, 400]

# --- Check Current Value
CHECK = r'''// Compare live value with the proposal's "before" and build the mutate body for the single write node.
const req = $('Build Read Request').item.json;
const res = $json;
const cfg = $('Workflow Config').first().json;
const type = req.change_type;
const rows = res.results ?? [];
const cid = String(req.customer_id).replace(/-/g, '');
const fmt = (n) => Number(n).toLocaleString('en-US');
const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

const out = { ...req };
delete out.read_query;
let matches = false;
let stale_error = '';
let current_amount = 0;
let current_value = '';
let resource_name = '';
let mutate = null;
let read_back_query = '';
let ops_count = 1;

if (type === 'set_campaign_budget') {
  current_amount = Number(rows[0]?.campaignBudget?.amountMicros ?? -1e12) / 1e6;
  matches = Math.abs(current_amount - Number(req.before_amount)) < 0.01;
  stale_error = 'งบรายวันใน Google ตอนนี้ ฿' + fmt(Number(rows[0]?.campaignBudget?.amountMicros ?? 0) / 1e6) + ' ไม่ใช่ ฿' + fmt(Number(req.before_amount)) + ' แบบตอนเสนอ';
  if (!matches) current_amount = Number(rows[0]?.campaignBudget?.amountMicros ?? 0) / 1e6;
  resource_name = rows[0]?.campaign?.campaignBudget ?? '';
  if (matches) {
    mutate = { collection: 'campaignBudgets', body: { operations: [{ update: { resourceName: resource_name, amountMicros: String(Math.round(Number(req.new_amount) * 1e6)) }, updateMask: 'amount_micros' }], validateOnly: false } };
  }
  read_back_query = 'SELECT campaign.id, campaign_budget.amount_micros FROM campaign WHERE campaign.id = ' + req.campaign_id;
} else if (type === 'pause_keyword' || type === 'enable_keyword') {
  const want = type === 'pause_keyword' ? 'PAUSED' : 'ENABLED';
  const from = type === 'pause_keyword' ? 'ENABLED' : 'PAUSED';
  const enabledCount = rows.filter((r) => r.adGroupCriterion?.status === 'ENABLED').length;
  const row = rows.find((r) => String(r.adGroupCriterion?.criterionId) === String(req.criterion_id));
  current_value = row?.adGroupCriterion?.status ?? '';
  if (!row) stale_error = 'ไม่พบคีย์เวิร์ดนี้แล้ว';
  else if (current_value !== from) stale_error = 'คีย์เวิร์ดนี้สถานะ ' + current_value + ' อยู่แล้ว ไม่ใช่ ' + from + ' แบบตอนเสนอ';
  else if (type === 'pause_keyword' && enabledCount < 2) stale_error = 'ถ้าหยุดคำนี้ กลุ่มโฆษณาจะไม่เหลือคีย์เวิร์ดที่เปิดอยู่';
  matches = stale_error === '';
  resource_name = 'customers/' + cid + '/adGroupCriteria/' + req.ad_group_id + '~' + req.criterion_id;
  if (matches) {
    mutate = { collection: 'adGroupCriteria', body: { operations: [{ update: { resourceName: resource_name, status: want }, updateMask: 'status' }], validateOnly: false } };
  }
  read_back_query = 'SELECT ad_group.id, ad_group_criterion.criterion_id, ad_group_criterion.status, ad_group_criterion.keyword.text FROM ad_group_criterion WHERE ad_group.id = ' + req.ad_group_id + ' AND ad_group_criterion.criterion_id = ' + req.criterion_id;
  out.expected_status = want;
} else if (type === 'add_negative_keywords') {
  const defMt = String(cfg.negative_match_type || 'EXACT').toUpperCase();
  const MT = ['EXACT', 'PHRASE', 'BROAD'];
  const want = [];
  const seen = new Set();
  for (const k of (req.negatives || [])) {
    const text = String(typeof k === 'string' ? k : (k.text ?? '')).trim();
    const mt0 = String((typeof k === 'object' && k.match_type) || defMt).toUpperCase();
    const mt = MT.includes(mt0) ? mt0 : defMt;
    const key = text.toLowerCase() + '|' + mt;
    if (!text || seen.has(key)) continue;
    seen.add(key);
    want.push({ text, matchType: mt });
  }
  const have = new Set(rows.map((r) => String(r.campaignCriterion?.keyword?.text ?? '').toLowerCase() + '|' + String(r.campaignCriterion?.keyword?.matchType ?? '').toUpperCase()));
  const toAdd = want.filter((x) => !have.has(x.text.toLowerCase() + '|' + x.matchType));
  matches = toAdd.length > 0;
  ops_count = toAdd.length;
  if (!matches) stale_error = want.length ? 'คำเชิงลบทั้งหมดมีอยู่แล้วในแคมเปญ' : 'ไม่มีคำเชิงลบให้เพิ่ม';
  resource_name = '';
  if (matches) {
    mutate = { collection: 'campaignCriteria', body: { operations: toAdd.map((x) => ({ create: { campaign: 'customers/' + cid + '/campaigns/' + req.campaign_id, negative: true, keyword: { text: x.text, matchType: x.matchType } } })), validateOnly: false } };
    out.after_value = 'เพิ่มคำเชิงลบ ' + toAdd.length + ' คำ';
    out.negatives = toAdd.map((x) => ({ text: x.text, match_type: x.matchType }));
  }
  read_back_query = "SELECT campaign.id, campaign_criterion.criterion_id, campaign_criterion.keyword.text, campaign_criterion.keyword.match_type FROM campaign_criterion WHERE campaign.id = " + req.campaign_id + " AND campaign_criterion.negative = TRUE AND campaign_criterion.type = 'KEYWORD' AND campaign_criterion.keyword.text IN (" + want.map((x) => "'" + esc(x.text) + "'").join(',') + ')';
} else {
  throw new Error('ไม่รองรับชนิดคำขอ: ' + type);
}

// Guard rails: the write node may only touch these collections and never "remove".
if (mutate) {
  if (!['campaignBudgets', 'adGroupCriteria', 'campaignCriteria'].includes(mutate.collection)) throw new Error('collection ไม่อยู่ในรายการที่อนุญาต: ' + mutate.collection);
  if (mutate.body.operations.some((o) => Object.prototype.hasOwnProperty.call(o, 'remove'))) throw new Error('ห้ามลบ (remove) ใน Google Ads ให้ใช้ pause แทน');
}
return { json: { ...out, matches, stale_error, current_amount, current_value, resource_name, ops_count, mutate, read_back_query } };'''
mk('Check Current Value', 'n8n-nodes-base.code', 2, (7552, 560),
   {'mode': 'runOnceForEachItem', 'jsCode': CHECK},
   notes='Why Code: เทียบค่าจริงกับค่าเดิมตามชนิดคำขอ แล้วสร้าง body สำหรับ Apply Change · ปฏิเสธ collection นอกรายการและ remove')
set_conn('Read Current Value', [['Check Current Value']])
set_conn('MOCK · Read Current Value', [['Check Current Value']])
set_conn('Check Current Value', [['Value Still Matches?']])

# --- Value Still Matches?
vsm = N('Value Still Matches?')
vsm['parameters']['conditions']['conditions'][0]['leftValue'] = '={{ $json.matches }}'

# --- Apply Change (single write node) + MOCK twin
ac = N('Apply Change')
ac['parameters']['url'] = ADS_URL_PREFIX + '{{ $json.customer_id }}/{{ $json.mutate.collection }}:mutate'
ac['parameters']['jsonBody'] = '={{ JSON.stringify($json.mutate.body) }}'
ac['notes'] = ('Why HTTP: the built-in Google Ads node has no mutate operation. '
               'The only node in this workflow that writes to Google Ads (budget, keyword status, negative keywords).')
mac = N('MOCK · Apply Change')
mac['parameters']['url'] = MOCK_GADS + 'mutate&collection={{ $json.mutate.collection }}'
mac['parameters']['jsonBody'] = '={{ JSON.stringify($json.mutate.body) }}'
mac['notes'] = 'MOCK: no OAuth. Never touches Google Ads. Remembers the change so the mock read-back can confirm it.'

# --- Read Back Value + MOCK twin
CHK = "$('Check Current Value').item.json"
rb = N('Read Back Value')
rb['parameters']['url'] = ADS_URL_PREFIX + '{{ ' + CHK + '.customer_id }}/googleAds:search'
rb['parameters']['jsonBody'] = '={{ JSON.stringify({ query: ' + CHK + '.read_back_query }) }}'
mrb = N('MOCK · Read Back Value')
mrb['parameters']['jsonBody'] = '={{ JSON.stringify({ query: ' + CHK + '.read_back_query }) }}'
mrb['notes'] = 'MOCK: no OAuth. Returns what the mock mutate stored.'

# --- Result: Applied (Code)
applied_old = N('Result: Applied')
nodes.remove(applied_old)
del by_name['Result: Applied']
RESULT_APPLIED = r'''// Read-back check -> status. Same output fields for every change type.
const c = $('Check Current Value').item.json;
const res = $json;
const rows = res.results ?? [];
let ap = {};
for (const n of ['Apply Change', 'MOCK · Apply Change']) {
  try { if ($(n).isExecuted) { ap = $(n).item.json; break; } } catch (e) { /* not on this path */ }
}
const type = c.change_type;
const names = (ap.results ?? []).map((r) => r.resourceName).filter(Boolean);
let ok = false;
let error = '';
let after_amount = 0;
let after_value = c.after_value ?? '';
if (type === 'set_campaign_budget') {
  after_amount = Number(rows[0]?.campaignBudget?.amountMicros ?? 0) / 1e6;
  ok = Math.abs(after_amount - Number(c.new_amount)) < 0.01;
  if (!ok) error = 'อ่านค่ากลับมาไม่ตรงกับค่าที่ตั้ง';
} else if (type === 'pause_keyword' || type === 'enable_keyword') {
  const st = rows[0]?.adGroupCriterion?.status ?? '';
  after_value = st;
  ok = st === c.expected_status;
  if (!ok) error = 'อ่านค่ากลับมาไม่ตรงกับค่าที่ตั้ง (สถานะ ' + (st || 'ไม่พบ') + ')';
} else if (type === 'add_negative_keywords') {
  const have = new Set(rows.map((r) => String(r.campaignCriterion?.keyword?.text ?? '').toLowerCase() + '|' + String(r.campaignCriterion?.keyword?.matchType ?? '').toUpperCase()));
  const missing = (c.negatives || []).filter((x) => !have.has(String(x.text).toLowerCase() + '|' + String(x.match_type).toUpperCase()));
  ok = (c.negatives || []).length > 0 && missing.length === 0;
  if (!ok) error = 'อ่านค่ากลับแล้วไม่พบคำเชิงลบ ' + missing.length + ' คำ';
}
const resource_names = names.length ? names : (c.resource_name ? [c.resource_name] : []);
return { json: {
  source: c.source, proposal_id: c.proposal_id, customer_id: c.customer_id,
  campaign_id: c.campaign_id, campaign_name: c.campaign_name,
  before_amount: c.before_amount, new_amount: c.new_amount, confidence: c.confidence, decided_by: c.decided_by,
  change_type: type, ad_group_id: c.ad_group_id, criterion_id: c.criterion_id, keyword_text: c.keyword_text,
  negatives: c.negatives, before_value: c.before_value, after_value, target_label: c.target_label,
  current_amount: c.current_amount, after_amount,
  status: ok ? 'applied' : 'failed', error,
  resource_name: resource_names[0] ?? '', resource_names,
} };'''
mk('Result: Applied', 'n8n-nodes-base.code', 2, (9296, 256),
   {'mode': 'runOnceForEachItem', 'jsCode': RESULT_APPLIED},
   notes='Why Code: ตรวจค่าที่อ่านกลับตามชนิดคำขอ (งบ / สถานะคีย์เวิร์ด / คำเชิงลบ) แล้วสรุป applied หรือ failed')

# --- Result: Stale / Failed (Set) -> context from Check Current Value
def result_set(name, status_expr, error_expr, after_amount_expr, after_value_expr, pos):
    n = N(name)
    ref = CHK
    A = []

    def s(k, expr, t='string'):
        A.append({'id': 'r%d' % (len(A) + 1), 'name': k, 'value': expr, 'type': t})
    for k in ['source', 'proposal_id', 'customer_id', 'campaign_id', 'campaign_name']:
        s(k, '={{ ' + ref + '.' + k + ' }}')
    s('before_amount', '={{ ' + ref + '.before_amount }}', 'number')
    s('new_amount', '={{ ' + ref + '.new_amount }}', 'number')
    s('confidence', '={{ ' + ref + '.confidence }}', 'number')
    s('decided_by', '={{ ' + ref + '.decided_by }}')
    s('change_type', '={{ ' + ref + '.change_type }}')
    for k in ['ad_group_id', 'criterion_id', 'keyword_text', 'before_value', 'target_label']:
        s(k, '={{ ' + ref + '.' + k + ' ?? \'\' }}')
    s('negatives', '={{ ' + ref + '.negatives ?? [] }}', 'array')
    s('current_amount', '={{ ' + ref + '.current_amount ?? 0 }}', 'number')
    s('after_amount', after_amount_expr, 'number')
    s('after_value', after_value_expr)
    s('status', status_expr)
    s('error', error_expr)
    s('resource_name', '')
    s('resource_names', '={{ [] }}', 'array')
    n['parameters']['assignments']['assignments'] = A
    n['position'] = pos


result_set('Result: Stale', 'stale', '={{ ' + CHK + '.stale_error }}',
           '={{ ' + CHK + '.current_amount ?? 0 }}', '={{ ' + CHK + '.current_value ?? \'\' }}', [9280, 784])
result_set('Result: Failed', 'failed', '={{ $json.error?.message ?? JSON.stringify($json.error ?? $json) }}',
           '={{ ' + CHK + '.before_amount }}', '={{ ' + CHK + '.before_value ?? \'\' }}', [9280, 528])

# --- connections of the execute lane (Debug Mode? stays, targets renamed already)
set_conn('Result: Applied', [['Write Audit Log', 'Route Outcome']])

# --- Write Audit Log
wal = N('Write Audit Log')['parameters']['columns']['value']
wal['event'] = "={{ $json.change_type === 'set_campaign_budget' ? 'budget_change' : 'keyword_change' }}"
wal['note'] = ("={{ $json.change_type === 'set_campaign_budget' ? ($json.error || $json.resource_name) : "
               "[$json.change_type, $json.target_label, $json.before_value + ' → ' + $json.after_value, "
               "$json.error || ($json.resource_names || []).join(', ')].join(' · ') }}")

# --- Route Outcome: output 2 = budget stale only, new output 4 = keyword stale
ro = N('Route Outcome')['parameters']['rules']['values']
ro[2]['conditions']['conditions'].append({
    'leftValue': '={{ $json.change_type }}', 'operator': {'type': 'string', 'operation': 'equals'},
    'rightValue': 'set_campaign_budget', 'id': str(uuid.uuid4())})
ro.append({
    'conditions': {
        'options': {'caseSensitive': True, 'leftValue': '', 'typeValidation': 'strict', 'version': 2},
        'conditions': [
            {'leftValue': "={{ $json.source + ':' + $json.status }}", 'operator': {'type': 'string', 'operation': 'equals'},
             'rightValue': 'auto:stale', 'id': str(uuid.uuid4())},
            {'leftValue': '={{ $json.change_type }}', 'operator': {'type': 'string', 'operation': 'notEquals'},
             'rightValue': 'set_campaign_budget', 'id': str(uuid.uuid4())},
        ],
        'combinator': 'and'},
    'renameOutput': True, 'outputKey': 'auto stale keyword'})
ro[2]['outputKey'] = 'auto stale budget'

# --- Report Result To Smartboss
N('Report Result To Smartboss')['parameters']['jsonBody'] = (
    "={{ JSON.stringify($json.status === 'applied' ? { status: 'applied', result: "
    "$json.change_type === 'set_campaign_budget' ? { resource_names: [$json.resource_name], before: $json.before_amount, after: $json.after_amount } "
    ": { resource_names: $json.resource_names, before: $json.before_value, after: $json.after_value } } "
    ": { status: $json.status, error: $json.error }) }}")

# --- Post Auto Change In Chat (per type)
N('Post Auto Change In Chat')['parameters']['jsonBody'] = (
    "={{ JSON.stringify({ text: $json.change_type === 'set_campaign_budget' "
    "? '✅ ปรับอัตโนมัติแล้ว (Manager มั่นใจ ' + $json.confidence + '%)\\nแคมเปญ ' + $json.campaign_name + '\\nงบรายวัน ฿' + $json.before_amount.toLocaleString('en-US') + ' → ฿' + $json.after_amount.toLocaleString('en-US') + '\\nถ้าต้องการย้อนกลับ กดอนุมัติการ์ด \"ย้อนกลับ\" ที่ส่งตามมา' "
    ": $json.change_type === 'pause_keyword' "
    "? '✅ หยุดคีย์เวิร์ดอัตโนมัติแล้ว (Manager มั่นใจ ' + $json.confidence + '%)\\nแคมเปญ ' + $json.campaign_name + '\\n' + $json.target_label + '\\nถ้าต้องการย้อนกลับ กดอนุมัติการ์ด \"ย้อนกลับ\" ที่ส่งตามมา' "
    ": '✅ เพิ่มคำเชิงลบอัตโนมัติแล้ว (Manager มั่นใจ ' + $json.confidence + '%)\\nแคมเปญ ' + $json.campaign_name + '\\n' + ($json.negatives || []).map(n => n.text).join(', ') + ' (' + ($json.negatives?.[0]?.match_type ?? '') + ')\\nย้อนกลับอัตโนมัติไม่ได้ ถ้าต้องการเอาออกให้ลบเองใน Google Ads (คำเชิงลบของแคมเปญ)' }) }}")

# --- Can Undo? + Offer Undo Card (budget undo or enable_keyword; none for negatives)
tmpl_if = N('Debug Mode? (Apply)')
can_undo = copy.deepcopy(tmpl_if)
can_undo['name'] = 'Can Undo?'
can_undo['id'] = uid()
can_undo['position'] = [10400, 560]
can_undo['parameters']['conditions']['conditions'][0] = {
    'leftValue': "={{ $('Route Outcome').item.json.change_type !== 'add_negative_keywords' }}",
    'operator': {'type': 'boolean', 'operation': 'true', 'singleValue': True}, 'rightValue': '',
    'id': str(uuid.uuid4())}
add(can_undo)
set_conn('Post Auto Change In Chat', [['Can Undo?']])
set_conn('Can Undo?', [['Offer Undo Card']])

R = "$('Route Outcome').item.json"
undo_budget = (
    "{ customer_id: " + R + ".customer_id, type: 'set_campaign_budget', campaign_id: " + R + ".campaign_id, campaign_name: " + R +
    ".campaign_name, before: { amount: " + R + ".after_amount }, proposed: { amount: " + R + ".before_amount }, reason: 'ย้อนกลับ: ระบบเพิ่งปรับงบอัตโนมัติจาก ฿' + " + R +
    ".before_amount + ' เป็น ฿' + " + R + ".after_amount + ' (Manager มั่นใจ ' + " + R +
    ".confidence + '%) อนุมัติการ์ดนี้ถ้าต้องการกลับไปค่าเดิม', evidence: [{ label: 'ปรับโดย', value: 'Manager Agent (GPT-6 Astra)' }], risk: 'low', expected_impact: 'กลับไปค่าเดิมก่อนปรับอัตโนมัติ', source: 'ai' }")
undo_kw = (
    "{ customer_id: " + R + ".customer_id, type: 'enable_keyword', campaign_id: " + R + ".campaign_id, campaign_name: " + R +
    ".campaign_name, ad_group_id: " + R + ".ad_group_id, target_id: " + R + ".criterion_id, target_name: " + R +
    ".keyword_text, before: { status: 'PAUSED' }, reason: 'ย้อนกลับ: ระบบเพิ่งหยุดคีย์เวิร์ด \"' + " + R +
    ".keyword_text + '\" อัตโนมัติ (Manager มั่นใจ ' + " + R +
    ".confidence + '%) อนุมัติการ์ดนี้ถ้าต้องการเปิดกลับ', evidence: [{ label: 'ปรับโดย', value: 'Keyword Manager Agent (GPT-6 Astra)' }], risk: 'low', expected_impact: 'กลับไปเปิดคีย์เวิร์ดเหมือนก่อนปรับอัตโนมัติ', source: 'ai' }")
N('Offer Undo Card')['parameters']['jsonBody'] = (
    "={{ JSON.stringify(" + R + ".change_type === 'set_campaign_budget' ? " + undo_budget + " : " + undo_kw + ") }}")
N('Offer Undo Card')['position'] = [10624, 560]

# --- Post Auto Failure In Chat (generalized) + new Post Auto Stale In Chat
N('Post Auto Failure In Chat')['parameters']['jsonBody'] = (
    "={{ JSON.stringify({ text: $json.change_type === 'set_campaign_budget' "
    "? '⚠️ ปรับงบอัตโนมัติไม่สำเร็จ\\nแคมเปญ ' + $json.campaign_name + ' (฿' + $json.before_amount + ' → ฿' + $json.new_amount + ')\\nสาเหตุ: ' + $json.error "
    ": '⚠️ ปรับคีย์เวิร์ดอัตโนมัติไม่สำเร็จ\\nแคมเปญ ' + $json.campaign_name + '\\n' + $json.target_label + ' (' + $json.before_value + ' → ' + $json.after_value + ')\\nสาเหตุ: ' + $json.error }) }}")
pas = copy.deepcopy(N('Post Auto Failure In Chat'))
pas['name'] = 'Post Auto Stale In Chat'
pas['id'] = uid()
pas['position'] = [10176, 1136]
pas['parameters']['jsonBody'] = (
    "={{ JSON.stringify({ text: '⚠️ ไม่ได้ปรับคีย์เวิร์ดอัตโนมัติ เพราะค่าใน Google เปลี่ยนไปแล้ว\\nแคมเปญ ' + $json.campaign_name + '\\n' + $json.target_label + '\\nสาเหตุ: ' + $json.error + '\\nระบบไม่ได้เปลี่ยนอะไรใน Google Ads' }) }}")
add(pas)
conns['Route Outcome']['main'].append([{'node': 'Post Auto Stale In Chat', 'type': 'main', 'index': 0}])

# ---------------------------------------------------------------- keyword lane
GAQL_KW = ("SELECT campaign.id, campaign.name, campaign.advertising_channel_type, campaign.bidding_strategy_type, ad_group.id, ad_group.name, "
           "ad_group.status, ad_group_criterion.criterion_id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, "
           "ad_group_criterion.status, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value "
           "FROM keyword_view WHERE segments.date DURING LAST_30_DAYS AND campaign.status = 'ENABLED' AND ad_group.status = 'ENABLED' "
           "AND ad_group_criterion.status IN ('ENABLED','PAUSED')")
GAQL_ST = ("SELECT campaign.id, campaign.name, ad_group.id, search_term_view.search_term, search_term_view.status, metrics.impressions, "
           "metrics.clicks, metrics.cost_micros, metrics.conversions FROM search_term_view WHERE segments.date DURING LAST_30_DAYS "
           "AND campaign.status = 'ENABLED' AND metrics.cost_micros > 0 ORDER BY metrics.cost_micros DESC LIMIT 1000")
CUST = "String(" + WC + ".customer_id).replace(/-/g, '')"


def debug_if(name, pos):
    n = copy.deepcopy(N('Debug Mode? (Fetch)'))
    n['name'] = name
    n['id'] = uid()
    n['position'] = list(pos)
    n['parameters']['conditions']['conditions'][0]['id'] = str(uuid.uuid4())
    return add(n)


def real_fetch(name, pos, gaql):
    n = copy.deepcopy(N('Fetch Campaign Metrics 30 Days'))
    n['name'] = name
    n['id'] = uid()
    n['position'] = list(pos)
    n['parameters']['url'] = ADS_URL_PREFIX.replace("{{ " + WC, "{{ " + WC) + "{{ " + CUST + " }}/googleAds:search"
    n['parameters']['jsonBody'] = '={{ JSON.stringify({ query: ' + json.dumps(gaql, ensure_ascii=False) + ' }) }}'
    n['notes'] = 'Why HTTP: the built-in Google Ads node cannot run GAQL on keyword_view / search_term_view.'
    return add(n)


def mock_fetch(name, pos, gaql, note):
    n = copy.deepcopy(N('MOCK · Fetch Campaign Metrics'))
    n['name'] = name
    n['id'] = uid()
    n['position'] = list(pos)
    n['parameters']['jsonBody'] = '={{ JSON.stringify({ query: ' + json.dumps(gaql, ensure_ascii=False) + ' }) }}'
    n['notes'] = note
    return add(n)


debug_if('Debug Mode? (Fetch Keywords)', (784, -960))
mock_fetch('MOCK · Fetch Keywords', (1008, -1120), GAQL_KW, 'MOCK: no OAuth. Keyword rows (30 days) from the Smartboss Ads - Mock API.')
real_fetch('Fetch Keywords 30 Days', (1008, -960), GAQL_KW)
debug_if('Debug Mode? (Fetch Search Terms)', (1232, -1040))
mock_fetch('MOCK · Fetch Search Terms', (1456, -1120), GAQL_ST, 'MOCK: no OAuth. Search-term rows (30 days) from the Smartboss Ads - Mock API.')
real_fetch('Fetch Search Terms 30 Days', (1456, -960), GAQL_ST)

set_conn('Debug Mode? (Fetch Keywords)', [['MOCK · Fetch Keywords'], ['Fetch Keywords 30 Days']])
set_conn('MOCK · Fetch Keywords', [['Debug Mode? (Fetch Search Terms)']])
set_conn('Fetch Keywords 30 Days', [['Debug Mode? (Fetch Search Terms)']])
set_conn('Debug Mode? (Fetch Search Terms)', [['MOCK · Fetch Search Terms'], ['Fetch Search Terms 30 Days']])
set_conn('MOCK · Fetch Search Terms', [['Build Keyword Candidates']])
set_conn('Fetch Search Terms 30 Days', [['Build Keyword Candidates']])
# Route Trigger output 0 (daily): second connection
conns['Route Trigger']['main'][0].append({'node': 'Debug Mode? (Fetch Keywords)', 'type': 'main', 'index': 0})

BUILD_CANDS = r'''// Screens keywords + search terms with fixed rules; the AI only chooses among these candidates.
const cfg = $('Workflow Config').first().json;
const num = (v) => Number(v ?? 0) || 0;
const r2 = (v) => Math.round(num(v) * 100) / 100;
let kwItems = [];
for (const n of ['MOCK · Fetch Keywords', 'Fetch Keywords 30 Days']) {
  try { if ($(n).isExecuted) { kwItems = $(n).all(); break; } } catch (e) { /* not on this path */ }
}
const kwRows = kwItems.flatMap((i) => i.json.results ?? []);
const stRows = $input.all().flatMap((i) => i.json.results ?? []);

const kwMinClicks = num(cfg.kw_min_clicks), kwMinCost = num(cfg.kw_min_cost);
const stMinClicks = num(cfg.st_min_clicks), stMinCost = num(cfg.st_min_cost);
const maxNeg = num(cfg.max_negatives_per_proposal), maxPause = num(cfg.kw_max_pauses_per_campaign);
const brandTerms = String(cfg.brand_terms ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const isBrand = (t) => { const x = String(t ?? '').toLowerCase(); return brandTerms.some((b) => x.includes(b)); };

const camps = new Map();
const getC = (id, name) => {
  const k = String(id);
  if (!camps.has(k)) camps.set(k, { campaign_id: k, campaign_name: name ?? '', channel_type: '', kws: [], terms: new Map() });
  const c = camps.get(k);
  if (name && !c.campaign_name) c.campaign_name = name;
  return c;
};
for (const r of kwRows) {
  const c = getC(r.campaign?.id, r.campaign?.name);
  c.channel_type = r.campaign?.advertisingChannelType ?? c.channel_type;
  c.kws.push({
    criterion_id: String(r.adGroupCriterion?.criterionId ?? ''), ad_group_id: String(r.adGroup?.id ?? ''), ad_group_name: r.adGroup?.name ?? '',
    text: r.adGroupCriterion?.keyword?.text ?? '', match_type: r.adGroupCriterion?.keyword?.matchType ?? '', status: r.adGroupCriterion?.status ?? '',
    impressions: num(r.metrics?.impressions), clicks: num(r.metrics?.clicks), cost: r2(num(r.metrics?.costMicros) / 1e6), conversions: r2(r.metrics?.conversions),
  });
}
for (const r of stRows) {
  const c = getC(r.campaign?.id, r.campaign?.name);
  const term = String(r.searchTermView?.searchTerm ?? '').trim();
  if (!term) continue;
  const key = term.toLowerCase();
  const t = c.terms.get(key) ?? { search_term: term, impressions: 0, clicks: 0, cost: 0, conversions: 0, excluded: false };
  t.impressions += num(r.metrics?.impressions); t.clicks += num(r.metrics?.clicks);
  t.cost += num(r.metrics?.costMicros) / 1e6; t.conversions += num(r.metrics?.conversions);
  if (['ADDED', 'EXCLUDED', 'ADDED_EXCLUDED'].includes(r.searchTermView?.status)) t.excluded = true;
  c.terms.set(key, t);
}

const out = [];
for (const c of camps.values()) {
  const remaining = {};
  for (const k of c.kws) if (k.status === 'ENABLED') remaining[k.ad_group_id] = (remaining[k.ad_group_id] ?? 0) + 1;
  const protectedList = [];
  const pool = [];
  for (const k of c.kws) {
    if (k.status !== 'ENABLED' || k.clicks < kwMinClicks || k.cost < kwMinCost) continue;
    if (isBrand(k.text)) protectedList.push({ kind: 'brand', text: k.text });
    else if (k.conversions > 0) protectedList.push({ kind: 'has_conversions', text: k.text });
    else pool.push(k);
  }
  pool.sort((a, b) => b.cost - a.cost);
  const pauses = [];
  const blocked = [];
  for (const k of pool) {
    if (pauses.length >= maxPause) break;
    const left = remaining[k.ad_group_id] ?? 0;
    if (left >= 2) {
      pauses.push({ criterion_id: k.criterion_id, ad_group_id: k.ad_group_id, ad_group_name: k.ad_group_name, text: k.text, match_type: k.match_type,
        impressions: k.impressions, clicks: k.clicks, cost: k.cost, conversions: k.conversions, enabled_in_ad_group: left });
      remaining[k.ad_group_id] = left - 1;
    } else {
      blocked.push({ criterion_id: k.criterion_id, ad_group_id: k.ad_group_id, ad_group_name: k.ad_group_name, text: k.text, match_type: k.match_type,
        clicks: k.clicks, cost: k.cost, conversions: k.conversions, enabled_in_ad_group: left });
    }
  }
  const existing = new Set(c.kws.map((k) => String(k.text).toLowerCase()));
  const negs = [];
  if (c.channel_type === 'SEARCH') {
    const terms = [...c.terms.values()].sort((a, b) => b.cost - a.cost);
    for (const t of terms) {
      if (t.excluded || t.clicks < stMinClicks || t.cost < stMinCost) continue;
      if (isBrand(t.search_term)) { protectedList.push({ kind: 'brand', text: t.search_term }); continue; }
      if (t.conversions > 0) { protectedList.push({ kind: 'has_conversions', text: t.search_term }); continue; }
      if (existing.has(t.search_term.toLowerCase())) continue;
      if (negs.length < maxNeg) negs.push({ search_term: t.search_term, impressions: t.impressions, clicks: t.clicks, cost: r2(t.cost), conversions: r2(t.conversions) });
    }
  }
  if (!pauses.length && !negs.length) continue;
  out.push({ json: {
    campaign_id: c.campaign_id, campaign_name: c.campaign_name, channel_type: c.channel_type,
    pause_candidates: pauses, negative_candidates: negs, protected: protectedList.slice(0, 20), blocked_last_enabled: blocked,
    pause_candidates_count: pauses.length, negative_candidates_count: negs.length,
    thresholds: { kw_min_clicks: kwMinClicks, kw_min_cost: kwMinCost, st_min_clicks: stMinClicks, st_min_cost: stMinCost, period: 'LAST_30_DAYS' },
  }, pairedItem: { item: 0 } });
}
return out;'''
mk('Build Keyword Candidates', 'n8n-nodes-base.code', 2, (1680, -1040),
   {'mode': 'runOnceForAllItems', 'jsCode': BUILD_CANDS},
   notes='Why Code: จัดกลุ่มคีย์เวิร์ด/คำค้นหาต่อแคมเปญและคัดตามกฎ (ขั้นต่ำคลิก/ค่าใช้จ่าย, conversion = 0, ไม่ใช่แบรนด์, ไม่หยุดคำสุดท้ายของกลุ่ม) หลาย item พร้อมกัน')

# --- Keyword Agent + sub-nodes
KW_SYS = ("คุณคือผู้เชี่ยวชาญคีย์เวิร์ด Google Ads ของ SmartBoss ตรวจรายการที่ระบบคัดกรองตามกฎมาแล้วของแคมเปญเดียว และเสนอการเปลี่ยนแปลงที่คุ้มที่สุด\n"
          "- เลือกได้เฉพาะจาก pause_candidates (action = pause_keyword ใช้ criterion_id ของรายการนั้น และ search_terms = []) "
          "และ negative_candidates (action = add_negative_keywords รวมเป็นข้อเสนอเดียวต่อแคมเปญ criterion_id = '' และ search_terms = คำค้นที่ตรงตามตัวอักษร)\n"
          "- ข้ามรายการที่ยังเข้ากับธุรกิจได้ ถ้าไม่มีอะไรควรปรับให้ proposals = []\n"
          "- ห้ามแตะรายการใน protected และ blocked_last_enabled\n"
          "- ตัวเลขใน reason/evidence ต้องมาจากข้อมูลที่ให้เท่านั้น ห้ามแต่งตัวเลข\n"
          "- reason และ expected_impact ภาษาไทย สั้น กระชับ\n"
          "- ตอบเป็น JSON ตาม schema เท่านั้น ห้ามห่อด้วย markdown code block")
mk('Keyword Agent', '@n8n/n8n-nodes-langchain.agent', 3.1, (1904, -1040), {
    'promptType': 'define',
    'text': "=ข้อมูลคีย์เวิร์ดและคำค้นหา 30 วัน (คัดกรองตามกฎแล้ว):\n{{ JSON.stringify($json, null, 2) }}",
    'hasOutputParser': True,
    'options': {'systemMessage': KW_SYS, 'maxIterations': 5}})


def llm(name, model, temp, pos):
    return mk(name, '@n8n/n8n-nodes-langchain.lmChatOpenAi', 1.3, pos,
              {'model': {'__rl': True, 'mode': 'id', 'value': model}, 'responsesApiEnabled': False, 'options': {'temperature': temp}},
              credentials=copy.deepcopy(LLM_CRED))


llm('GPT-6.1 Sol (Keyword)', 'gpt-6.1-sol', 0.2, (1872, -816))
KW_SCHEMA = json.dumps({
    'type': 'object', 'required': ['summary', 'proposals'],
    'properties': {
        'summary': {'type': 'string'},
        'proposals': {'type': 'array', 'maxItems': 5, 'items': {
            'type': 'object',
            'required': ['action', 'criterion_id', 'search_terms', 'reason', 'evidence', 'expected_impact', 'risk'],
            'properties': {
                'action': {'type': 'string', 'enum': ['pause_keyword', 'add_negative_keywords']},
                'criterion_id': {'type': 'string', 'description': "'' สำหรับ add_negative_keywords"},
                'search_terms': {'type': 'array', 'items': {'type': 'string'}, 'description': '[] สำหรับ pause_keyword'},
                'reason': {'type': 'string'},
                'evidence': {'type': 'array', 'items': {'type': 'object', 'required': ['label', 'value'],
                                                        'properties': {'label': {'type': 'string'}, 'value': {'type': 'string'}}}},
                'expected_impact': {'type': 'string'},
                'risk': {'type': 'string', 'enum': ['low', 'medium', 'high']}}}}}}, ensure_ascii=False, indent=2)
mk('Keyword Proposal JSON Schema', '@n8n/n8n-nodes-langchain.outputParserStructured', 1.3, (2000, -816),
   {'schemaType': 'manual', 'inputSchema': KW_SCHEMA, 'autoFix': True})
llm('JSON Fixer (Keyword)', 'gpt-6.1-sol', 0, (2080, -640))
set_conn('Build Keyword Candidates', [['Keyword Agent']])
conns['GPT-6.1 Sol (Keyword)'] = {'ai_languageModel': [[{'node': 'Keyword Agent', 'type': 'ai_languageModel', 'index': 0}]]}
conns['Keyword Proposal JSON Schema'] = {'ai_outputParser': [[{'node': 'Keyword Agent', 'type': 'ai_outputParser', 'index': 0}]]}
conns['JSON Fixer (Keyword)'] = {'ai_languageModel': [[{'node': 'Keyword Proposal JSON Schema', 'type': 'ai_languageModel', 'index': 0}]]}
set_conn('Keyword Agent', [['Validate Keyword Proposals']])

# --- Validate Keyword Proposals
VALIDATE = r'''// Never trust the AI's numbers: metrics, ids and terms are copied from the screened candidates.
const cands = $('Build Keyword Candidates').all();
const cfg = $('Workflow Config').first().json;
const num = (v) => Number(v ?? 0) || 0;
const r2 = (v) => Math.round(num(v) * 100) / 100;
const fmt = (n) => Number(n).toLocaleString('en-US');
const brandTerms = String(cfg.brand_terms ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const isBrand = (t) => { const x = String(t ?? '').toLowerCase(); return brandTerms.some((b) => x.includes(b)); };
const maxNeg = num(cfg.max_negatives_per_proposal);
const matchType = String(cfg.negative_match_type || 'EXACT').toUpperCase();
const out = [];
const usedKeys = new Set();
$input.all().forEach((it, k) => {
  const p0 = it.pairedItem;
  const idx = typeof p0 === 'number' ? p0 : (Array.isArray(p0) ? (p0[0]?.item ?? k) : (p0?.item ?? k));
  const c = cands[idx]?.json;
  if (!c) return;
  const o = it.json.output ?? {};
  for (const p of (o.proposals ?? [])) {
    const base = {
      valid: false, invalid_reason: '', change_type: p.action, campaign_id: c.campaign_id, campaign_name: c.campaign_name, channel_type: c.channel_type,
      ad_group_id: '', ad_group_name: '', criterion_id: '', keyword_text: '', match_type: '', is_brand: false, enabled_in_ad_group: 0,
      metrics: { clicks: 0, cost: 0, conversions: 0, impressions: 0 }, negatives: [], negatives_count: 0,
      before_value: '-', after_value: '', target_label: '', entity_key: '', reason: p.reason, evidence: [], expected_impact: p.expected_impact,
      risk: p.risk, agent_summary: o.summary ?? '',
    };
    const ai = Array.isArray(p.evidence) ? p.evidence : [];
    if (p.action === 'pause_keyword') {
      const cand = (c.pause_candidates || []).find((x) => String(x.criterion_id) === String(p.criterion_id));
      if (!cand) { base.invalid_reason = 'criterion_id ไม่อยู่ในรายการคัดกรอง: ' + p.criterion_id; out.push({ json: base, pairedItem: { item: k } }); continue; }
      const key = 'kw-' + cand.ad_group_id + '~' + cand.criterion_id;
      Object.assign(base, {
        ad_group_id: cand.ad_group_id, ad_group_name: cand.ad_group_name, criterion_id: cand.criterion_id, keyword_text: cand.text,
        match_type: cand.match_type, is_brand: isBrand(cand.text), enabled_in_ad_group: cand.enabled_in_ad_group,
        metrics: { clicks: cand.clicks, cost: cand.cost, conversions: cand.conversions, impressions: cand.impressions },
        before_value: 'ENABLED', after_value: 'PAUSED', target_label: 'คีย์เวิร์ด "' + cand.text + '" [' + cand.match_type + '] · ' + cand.ad_group_name,
        entity_key: key,
        evidence: [
          { label: 'คลิก 30 วัน', value: fmt(cand.clicks) }, { label: 'ค่าใช้จ่าย 30 วัน', value: '฿' + fmt(cand.cost) },
          { label: 'Conversion 30 วัน', value: String(cand.conversions) }, { label: 'คีย์เวิร์ดที่เปิดในกลุ่ม', value: String(cand.enabled_in_ad_group) },
          ...ai],
      });
      if (usedKeys.has(key)) base.invalid_reason = 'ซ้ำกับข้อเสนอก่อนหน้า';
      else { usedKeys.add(key); base.valid = true; }
    } else if (p.action === 'add_negative_keywords') {
      const key = 'neg-' + c.campaign_id;
      const byText = new Map((c.negative_candidates || []).map((x) => [x.search_term, x]));
      const picked = [];
      for (const t of (p.search_terms || [])) {
        const cand = byText.get(t);
        if (cand && !picked.includes(cand)) picked.push(cand);
      }
      const chosen = picked.slice(0, maxNeg);
      if (!chosen.length) base.invalid_reason = 'ไม่มีคำค้นที่ตรงกับรายการคัดกรอง';
      else if (usedKeys.has(key)) base.invalid_reason = 'มีข้อเสนอคำเชิงลบของแคมเปญนี้แล้ว';
      else {
        usedKeys.add(key);
        const sum = (f) => chosen.reduce((s, x) => s + num(x[f]), 0);
        Object.assign(base, {
          match_type: matchType, is_brand: chosen.some((x) => isBrand(x.search_term)),
          metrics: { clicks: sum('clicks'), cost: r2(sum('cost')), conversions: r2(sum('conversions')), impressions: sum('impressions') },
          negatives: chosen.map((x) => ({ text: x.search_term, match_type: matchType, clicks: x.clicks, cost: x.cost, conversions: x.conversions })),
          negatives_count: chosen.length, before_value: '-', after_value: 'เพิ่มคำเชิงลบ ' + chosen.length + ' คำ',
          target_label: 'คำเชิงลบ ' + chosen.length + ' คำ · ' + c.campaign_name, entity_key: key,
          evidence: [
            { label: 'คำค้นหา', value: chosen.map((x) => x.search_term).join(', ') },
            { label: 'คลิก 30 วัน (รวม)', value: fmt(sum('clicks')) }, { label: 'ค่าใช้จ่าย 30 วัน (รวม)', value: '฿' + fmt(r2(sum('cost'))) },
            { label: 'Conversion 30 วัน (รวม)', value: String(r2(sum('conversions'))) }, ...ai],
        });
        base.valid = true;
      }
    } else {
      base.invalid_reason = 'action ไม่รองรับ: ' + p.action;
    }
    out.push({ json: base, pairedItem: { item: k } });
  }
});
return out;'''
mk('Validate Keyword Proposals', 'n8n-nodes-base.code', 2, (2304, -1040),
   {'mode': 'runOnceForAllItems', 'jsCode': VALIDATE},
   notes='Why Code: จับคู่ผล AI กับรายการคัดกรองต่อแคมเปญ (หลาย item) ตัวเลข/ id/ คำค้นหาต้องมาจากรายการคัดกรองเท่านั้น ไม่เชื่อตัวเลขจาก AI')
set_conn('Validate Keyword Proposals', [['Keyword Proposal Valid?']])

# --- Keyword Proposal Valid?
valid_if = copy.deepcopy(N('Debug Mode? (Apply)'))
valid_if['name'] = 'Keyword Proposal Valid?'
valid_if['id'] = uid()
valid_if['position'] = [2528, -1040]
valid_if['parameters']['conditions']['conditions'][0] = {
    'leftValue': '={{ $json.valid }}', 'operator': {'type': 'boolean', 'operation': 'true', 'singleValue': True},
    'rightValue': '', 'id': str(uuid.uuid4())}
add(valid_if)

# helper to clone a data-table log node
def log_node(name, pos, values):
    n = copy.deepcopy(N('Log Rule Violation'))
    n['name'] = name
    n['id'] = uid()
    n['position'] = list(pos)
    n['parameters']['columns']['value'] = values
    return add(n)


IS_MOCK = '={{ ' + WC + '.debug_mode }}'
log_node('Log Invalid Keyword Proposal', (2752, -816), {
    'event': 'keyword_invalid', 'source': 'ai', 'campaign_id': '={{ $json.campaign_id }}', 'campaign_name': '={{ $json.campaign_name }}',
    'before_amount': 0, 'after_amount': 0, 'confidence': 0, 'decided_by': 'Keyword Validator', 'status': 'dropped',
    'note': "={{ ($json.invalid_reason ?? '') + ' · ' + ($json.target_label ?? '') }}", 'is_mock': IS_MOCK})
set_conn('Keyword Proposal Valid?', [['Keyword Manager Agent'], ['Log Invalid Keyword Proposal']])

# --- Keyword Manager Agent + sub-nodes
KM_SYS = ("=คุณคือหัวหน้าทีม Google Ads (AI Keyword Manager) ตรวจข้อเสนอเรื่องคีย์เวิร์ดของ AI ก่อนจะมีการหยุดคีย์เวิร์ดหรือเพิ่มคำเชิงลบจริง วันนี้ {{ $now.toFormat(\"yyyy-MM-dd\") }}\n"
          "1. ตรวจว่าตัวเลขใน reason/evidence ตรงกับ metrics และ negatives ในข้อมูลจริง และไม่ขัดกันเอง\n"
          "2. ตรวจความเกี่ยวข้อง: คีย์เวิร์ดที่จะหยุดไม่ควรเป็นคำที่พาลูกค้าตัวจริงมา · คำค้นหาที่จะเป็นคำเชิงลบต้องไม่ใช่ลูกค้าเป้าหมายหรือชื่อแบรนด์\n"
          "3. เรียก get_past_proposals เพื่อเทียบข้อเสนอคล้ายกันในอดีต (ผลหลังปรับ และเหตุผลที่คนเคยปฏิเสธ)\n"
          "4. ให้คะแนน 0-100 สี่ด้าน: data_quality, evidence_support, change_risk (สูง = เสี่ยงน้อย), past_similarity (สูง = เคยทำคล้ายกันแล้วได้ผลดี)\n"
          "5. confidence = ความมั่นใจรวมว่าควรปรับตามข้อเสนอนี้ ไม่ต้องเฉลี่ยตรงๆ\n"
          "- ไม่มีรอบแก้ไข: verdict = reject เมื่อไม่ควรปรับเลย · approve เมื่อข้อเสนอถูกต้อง (ถ้าไม่มั่นใจให้ให้คะแนนต่ำแล้วคนจะตัดสินเอง) · revise ใช้เมื่อพบจุดผิดที่ต้องให้คนดู (ระบบจะส่งเป็นการ์ดให้คน)\n"
          "- why เขียนภาษาไทย 1-2 ประโยค ถ้าไม่มั่นใจให้บอกเหตุผลที่ไม่มั่นใจ · revision_notes เว้นว่างได้\n"
          "- ตอบเป็น JSON ตาม schema เท่านั้น ห้ามห่อด้วย markdown code block")
mk('Keyword Manager Agent', '@n8n/n8n-nodes-langchain.agent', 3.1, (2976, -1040), {
    'promptType': 'define',
    'text': "=ข้อเสนอคีย์เวิร์ดที่ต้องตรวจ (ตัวเลขจริงจากระบบอยู่ใน metrics / negatives):\n{{ JSON.stringify($json, null, 2) }}",
    'hasOutputParser': True,
    'options': {'systemMessage': KM_SYS, 'maxIterations': 8}})
llm('GPT-6 Astra (Keyword Manager)', 'gpt-6-astra', 0, (2944, -816))
gpp = copy.deepcopy(N('get_past_proposals'))
gpp['name'] = 'get_past_proposals (Keyword)'
gpp['id'] = uid()
gpp['position'] = [3072, -816]
add(gpp)
rev = copy.deepcopy(N('Review JSON Schema'))
rev['name'] = 'Keyword Review JSON Schema'
rev['id'] = uid()
rev['position'] = [3200, -816]
add(rev)
llm('JSON Fixer (Keyword Manager)', 'gpt-6.1-sol', 0, (3280, -640))
conns['GPT-6 Astra (Keyword Manager)'] = {'ai_languageModel': [[{'node': 'Keyword Manager Agent', 'type': 'ai_languageModel', 'index': 0}]]}
conns['get_past_proposals (Keyword)'] = {'ai_tool': [[{'node': 'Keyword Manager Agent', 'type': 'ai_tool', 'index': 0}]]}
conns['Keyword Review JSON Schema'] = {'ai_outputParser': [[{'node': 'Keyword Manager Agent', 'type': 'ai_outputParser', 'index': 0}]]}
conns['JSON Fixer (Keyword Manager)'] = {'ai_languageModel': [[{'node': 'Keyword Review JSON Schema', 'type': 'ai_languageModel', 'index': 0}]]}
set_conn('Keyword Manager Agent', [['Attach Keyword Review']])

# --- Attach Keyword Review
ar = copy.deepcopy(N('Attach Review'))
ar['name'] = 'Attach Keyword Review'
ar['id'] = uid()
ar['position'] = [3424, -1040]
ar['parameters']['jsonOutput'] = "={{ JSON.stringify({ ...$('Keyword Proposal Valid?').item.json, ...$json.output }) }}"
add(ar)
set_conn('Attach Keyword Review', [['Pass Keyword Rules?']])

# --- Pass Keyword Rules?
pr = copy.deepcopy(N('Pass Business Rules?'))
pr['name'] = 'Pass Keyword Rules?'
pr['id'] = uid()
pr['position'] = [3648, -1040]
J = '$json'
BRAND_LIST = WC + ".brand_terms.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)"
RULE_EXPR = (
    "={{ " + J + ".verdict !== 'reject' && " + J + ".valid === true && ['pause_keyword', 'add_negative_keywords'].includes(" + J + ".change_type) && ("
    + J + ".change_type === 'pause_keyword' ? (Number(" + J + ".metrics.conversions) === 0 && " + J + ".enabled_in_ad_group >= 2 && !" + J + ".is_brand) : ("
    + J + ".negatives_count >= 1 && " + J + ".negatives_count <= Number(" + WC + ".max_negatives_per_proposal) && " + J +
    ".negatives.every(n => Number(n.conversions) === 0 && !" + BRAND_LIST + ".some(b => String(n.text).toLowerCase().includes(b))))) }}")
pr['parameters']['conditions']['conditions'] = [{
    'leftValue': RULE_EXPR, 'operator': {'type': 'boolean', 'operation': 'true', 'singleValue': True},
    'rightValue': '', 'id': str(uuid.uuid4())}]
add(pr)
log_node('Log Keyword Rule Violation', (3872, -848), {
    'event': 'keyword_rule_violation', 'source': 'ai', 'campaign_id': '={{ $json.campaign_id }}', 'campaign_name': '={{ $json.campaign_name }}',
    'before_amount': 0, 'after_amount': 0, 'confidence': '={{ $json.confidence }}', 'decided_by': 'Keyword Business Rules', 'status': 'dropped',
    'note': "={{ 'verdict=' + $json.verdict + ', type=' + $json.change_type + ', target=' + ($json.target_label ?? '') + ' · ' + ($json.why ?? '') }}",
    'is_mock': IS_MOCK})
set_conn('Pass Keyword Rules?', [['Keyword Confidence ≥ 80%?'], ['Log Keyword Rule Violation']])

# --- Keyword Confidence ≥ 80%?
kc = copy.deepcopy(N('Confidence ≥ 80%?'))
kc['name'] = 'Keyword Confidence ≥ 80%?'
kc['id'] = uid()
kc['position'] = [3872, -1104]
for c_ in kc['parameters']['conditions']['conditions']:
    c_['id'] = str(uuid.uuid4())
kc['parameters']['conditions']['conditions'].append({
    'leftValue': "={{ " + WC + ".auto_apply_types.split(',').map(s => s.trim()).includes($json.change_type) }}",
    'operator': {'type': 'boolean', 'operation': 'true', 'singleValue': True}, 'rightValue': '', 'id': str(uuid.uuid4())})
add(kc)

# --- Once Per Keyword Change Per Day / Prepare Keyword Auto Change
op = copy.deepcopy(N('Once Per Campaign Per Day'))
op['name'] = 'Once Per Keyword Change Per Day'
op['id'] = uid()
op['position'] = [5312, -1168]
op['parameters']['dedupeValue'] = ("={{ 'autokw-' + $json.entity_key + '-' + $today.toISODate() + (" + WC +
                                   ".debug_mode ? '-debug-' + $execution.id : '') }}")
add(op)
pk = copy.deepcopy(N('Prepare Auto Change'))
pk['name'] = 'Prepare Keyword Auto Change'
pk['id'] = uid()
pk['position'] = [5536, -1168]
pk['parameters'] = {'mode': 'raw', 'jsonOutput': (
    "={{ JSON.stringify({ source: 'auto', proposal_id: '', customer_id: " + CUST + ", campaign_id: $json.campaign_id, campaign_name: $json.campaign_name, "
    "before_amount: 0, new_amount: 0, confidence: $json.confidence, reason: $json.reason, decided_by: 'Keyword Manager Agent (GPT-6 Astra)', "
    "change_type: $json.change_type, ad_group_id: $json.ad_group_id, criterion_id: $json.criterion_id, keyword_text: $json.keyword_text, "
    "negatives: $json.negatives, before_value: $json.before_value, after_value: $json.after_value, target_label: $json.target_label }) }}"),
    'options': {}}
add(pk)
set_conn('Keyword Confidence ≥ 80%?', [['Once Per Keyword Change Per Day'], ['Keyword Card Text']])
set_conn('Once Per Keyword Change Per Day', [['Prepare Keyword Auto Change']])
set_conn('Prepare Keyword Auto Change', [['Kill Switch Off?']])
set_conn('Kill Switch Off?', [['Build Read Request'], ['Log Kill Switch Block']])

# --- Keyword Card Text (Code) + Create Keyword Approval Card
CARD_TEXT = r'''// Card reason for the human path, built only from validated numbers (no LLM, no invented figures).
const j = $json;
const fmt = (n) => Number(n).toLocaleString('en-US');
const m = j.metrics || {};
let l1;
let l2;
if (j.change_type === 'pause_keyword') {
  l1 = 'คีย์เวิร์ด "' + j.keyword_text + '" (' + j.match_type + ') ใช้ไป ฿' + fmt(m.cost) + ' จาก ' + fmt(m.clicks) + ' คลิก 30 วัน ได้ ' + m.conversions + ' conversion';
  l2 = 'หยุดคีย์เวิร์ดนี้ในกลุ่ม ' + j.ad_group_name + ' (กลับมาเปิดได้)';
} else {
  l1 = 'คำค้นหา ' + j.negatives_count + ' คำ (' + j.negatives.map((n) => n.text).join(', ') + ') ใช้ไป ฿' + fmt(m.cost) + ' จาก ' + fmt(m.clicks) + ' คลิก 30 วัน ได้ ' + m.conversions + ' conversion';
  l2 = 'เพิ่มเป็นคำเชิงลบระดับแคมเปญ (' + j.match_type + ') · เอาออกต้องลบเองใน Google Ads';
}
const l3 = 'Manager มั่นใจ ' + j.confidence + '% ' + (j.why ? '· ' + j.why : '');
return { json: { ...j, card_reason: [l1, l2, l3].join('\n') } };'''
mk('Keyword Card Text', 'n8n-nodes-base.code', 2, (4096, -928),
   {'mode': 'runOnceForEachItem', 'jsCode': CARD_TEXT},
   notes='Why Code: ประกอบข้อความการ์ดหลายบรรทัดตามชนิดข้อเสนอ ใช้เฉพาะตัวเลขที่ตรวจแล้ว')
cc = copy.deepcopy(N('Create Approval Card'))
cc['name'] = 'Create Keyword Approval Card'
cc['id'] = uid()
cc['position'] = [4320, -928]
cc['parameters']['jsonBody'] = (
    "={{ JSON.stringify({ customer_id: " + CUST + ", type: $json.change_type, campaign_id: $json.campaign_id, campaign_name: $json.campaign_name, "
    "...($json.change_type === 'pause_keyword' ? { ad_group_id: $json.ad_group_id, target_id: $json.criterion_id, target_name: $json.keyword_text, before: { status: 'ENABLED' } } "
    ": { proposed: { level: 'campaign', keywords: $json.negatives } }), "
    "reason: $json.card_reason, evidence: [ ...($json.evidence || []), { label: 'ความมั่นใจ Manager', value: $json.confidence + '%' } ], "
    "risk: $json.risk, expected_impact: $json.expected_impact, source: 'ai' }) }}")
add(cc)
set_conn('Keyword Card Text', [['Create Keyword Approval Card']])

# ---------------------------------------------------------------- stickies
# keyword lane sticky (color 6)
mk('Sticky Keyword Lane', 'n8n-nodes-base.stickyNote', 1, (752, -1360), {
    'content': ("## 🟪 เลนคีย์เวิร์ด (30 วัน) — หยุดคีย์เวิร์ดเปลืองเงิน / เพิ่มคำเชิงลบ\n"
                "ดึง keyword_view + search_term_view → **Build Keyword Candidates** คัดตามกฎ (คลิก/ค่าใช้จ่ายขั้นต่ำ, conversion = 0, ไม่ใช่แบรนด์, ไม่หยุดคำสุดท้ายของกลุ่ม) → "
                "Keyword Agent (Sol) เลือกจากรายการที่คัดแล้วเท่านั้น → **Validate** ตัวเลขมาจากรายการคัดกรอง → Keyword Manager (Astra) ให้คะแนน\n"
                "≥ 80% และชนิดอยู่ใน `auto_apply_types` → ปรับเอง (ผ่าน Kill Switch Off? เข้าเลนปรับค่าด้านขวา) · ต่ำกว่า → การ์ดให้คนตัดสิน\n"
                "AI ไม่มีเส้นเข้าโซนแดงโดยตรง · คำเชิงลบย้อนกลับอัตโนมัติไม่ได้ (ห้าม remove)"),
    'height': 880, 'width': 4950, 'color': 6})

# update existing stickies / notes
for n in nodes:
    if n['type'].endswith('stickyNote'):
        c = n['parameters'].get('content', '')
        if '**Apply New Budget**' in c:
            n['parameters']['content'] = (
                "## 🟥 ด่าน 5: เช็คซ้ำ + ย้อนกลับได้ (จุดเดียวที่เขียน Google Ads)\n"
                "Kill Switch → Build Read Request → อ่านค่าจริง → **Check Current Value** เทียบกับค่าเดิม → **Apply Change** (งบ / สถานะคีย์เวิร์ด / คำเชิงลบ) → อ่านยืนยัน → Audit Log\n"
                "ค่าเปลี่ยนระหว่างทาง: ทางอัตโนมัติ งบส่งให้คนตัดสินใหม่ / คีย์เวิร์ดแจ้งในแชท · ทางคนรายงาน stale\n"
                "ทางอัตโนมัติส่งการ์ด \"ย้อนกลับ\" ให้กดได้ (ยกเว้นคำเชิงลบ ย้อนไม่ได้)")
            n['parameters']['width'] = 4100
        if c.startswith('## ⚙️ ตั้งค่าก่อนใช้'):
            n['parameters']['content'] = c + (
                "\n5. เลนคีย์เวิร์ด: `kw_min_clicks`/`kw_min_cost`/`st_min_clicks`/`st_min_cost` (เกณฑ์คัด), `brand_terms` (คำแบรนด์ ห้ามแตะ), "
                "`negative_match_type`, `max_negatives_per_proposal`, `kw_max_pauses_per_campaign`, `auto_apply_types` (ชนิดที่ปรับเองได้)")
            n['parameters']['height'] = 360
        if c.startswith('## 🧪 โหมด debug'):
            n['parameters']['content'] = c.replace('model 7 ตัว', 'model 11 ตัว').replace(
                '`mock_scenario`: auto · human · reject · stale · nodata · revise',
                '`mock_scenario`: auto · human · reject · stale · nodata · revise · kw_auto · kw_human · kw_stale · kw_undo')
            n['parameters']['height'] = 340
        if c.startswith('## daily'):
            n['parameters']['content'] = c + '\n** kw_auto คีย์เวิร์ด/คำเชิงลบ มั่นใจ 92% ปรับ auto\n** kw_human มั่นใจ 67% ส่งให้คน\n** kw_stale ค่าคีย์เวิร์ดเปลี่ยนระหว่างทาง\n** kw_undo ทดสอบการ์ดย้อนกลับ'
            n['parameters']['height'] = 320

# ---------------------------------------------------------------- node groups
groups = w.get('nodeGroups') or []
for g in groups:
    if g['name'].startswith('5 ·'):
        g['nodeIds'] += [N(x)['id'] for x in ('Build Read Request', 'Check Current Value', 'Can Undo?', 'Post Auto Stale In Chat')]
        g['nodeIds'] = [i for i in g['nodeIds'] if i in {n['id'] for n in nodes}]
        g['nodeIds'].append(N('Result: Applied')['id'])
    else:
        g['nodeIds'] = [i for i in g['nodeIds'] if i in {n['id'] for n in nodes}]
kw_names = [n['name'] for n in nodes if n['name'] in (
    'Debug Mode? (Fetch Keywords)', 'MOCK · Fetch Keywords', 'Fetch Keywords 30 Days', 'Debug Mode? (Fetch Search Terms)',
    'MOCK · Fetch Search Terms', 'Fetch Search Terms 30 Days', 'Build Keyword Candidates', 'Keyword Agent', 'GPT-6.1 Sol (Keyword)',
    'Keyword Proposal JSON Schema', 'JSON Fixer (Keyword)', 'Validate Keyword Proposals', 'Keyword Proposal Valid?',
    'Log Invalid Keyword Proposal', 'Keyword Manager Agent', 'GPT-6 Astra (Keyword Manager)', 'get_past_proposals (Keyword)',
    'Keyword Review JSON Schema', 'JSON Fixer (Keyword Manager)', 'Attach Keyword Review', 'Pass Keyword Rules?',
    'Log Keyword Rule Violation', 'Keyword Confidence ≥ 80%?', 'Keyword Card Text', 'Create Keyword Approval Card',
    'Once Per Keyword Change Per Day', 'Prepare Keyword Auto Change')]
groups.append({'id': uid(), 'name': 'K · เลนคีย์เวิร์ด (30 วัน)', 'nodeIds': [N(x)['id'] for x in kw_names],
               'description': 'ดึงคีย์เวิร์ด + คำค้นหา → คัดตามกฎ → AI เลือก → ตรวจ → Manager ให้คะแนน → ปรับเอง (≥80%) หรือส่งการ์ด'})
w['nodeGroups'] = groups

# ---------------------------------------------------------------- assertions
names = [n['name'] for n in nodes]
assert len(names) == len(set(names)), 'duplicate node names'
for src, c in conns.items():
    assert src in by_name, 'connection from unknown node ' + src
    for outs in c.values():
        for o in outs:
            for t in o:
                assert t['node'] in by_name, 'connection to unknown node %s (from %s)' % (t['node'], src)
dump = json.dumps(w, ensure_ascii=False)
for old in RENAMES:
    assert ('"%s"' % old) not in dump and ("$('%s')" % old) not in dump, 'leftover reference to ' + old
for gone in ("$('Value Still Matches?')",):
    assert gone not in dump, 'leftover ' + gone
# single writer
mut = [n['name'] for n in nodes if 'googleads.googleapis.com' in json.dumps(n['parameters'], ensure_ascii=False) and ':mutate' in json.dumps(n['parameters'], ensure_ascii=False)]
assert mut == ['Apply Change'], 'writers: %s' % mut
for n in nodes:
    if 'googleads.googleapis.com' in json.dumps(n['parameters']) and n['name'] != 'Apply Change':
        assert ':mutate' not in json.dumps(n['parameters'])
# max 3 inputs
incoming = {}
for src, c in conns.items():
    for o in c.get('main', []):
        for t in o:
            incoming[t['node']] = incoming.get(t['node'], 0) + 1
for nm, k in incoming.items():
    if nm != 'Workflow Config':
        assert k <= 3, '%s has %d inputs' % (nm, k)
assert N('Workflow Config')['parameters']['assignments']['assignments'][13]['name'] == 'mock_scenario'
# no AI-node -> execute lane except via Kill Switch Off?
AI_TYPES = ('@n8n/n8n-nodes-langchain.agent', '@n8n/n8n-nodes-langchain.chainLlm')
lane = {'Build Read Request', 'Debug Mode? (Read Current)', 'Check Current Value', 'Apply Change', 'MOCK · Apply Change',
        'Read Current Value', 'MOCK · Read Current Value'}
for src, c in conns.items():
    if by_name[src]['type'] in AI_TYPES:
        for outs in c.get('main', []):
            for t in outs:
                assert t['node'] not in lane, 'AI node %s connects into execute lane' % src

out = {k: w[k] for k in ('id', 'name', 'description', 'active', 'nodes', 'connections', 'settings', 'staticData', 'meta', 'nodeGroups', 'pinData', 'tags') if k in w}
os.makedirs(os.path.dirname(OUT), exist_ok=True)
with open(OUT, 'w', encoding='utf-8') as f:
    json.dump(out, f, ensure_ascii=False, indent=2)
print('wrote', OUT, 'id', new_id, 'nodes', len(nodes))
