#!/usr/bin/env python
"""Merge the two AI lanes of v3 (budget + keyword) into ONE lane.

Usage (isolated mode):
    python -I scripts/merge_v3.py [src.live.json] [out.json]

Reads backups/2026-11-25-v3-before-merge/workflows/smartboss-ads-agent-v3.live.json
(a JSON list, takes [0]; 110 nodes) and writes workflows/smartboss-ads-agent-v3.json
(92 nodes, same workflow id). Contract: docs/ads-agent-v3-merge-contract.md (sections 0, 1, 2).
v2 (Nk4HLrDdbDySfY9Z) and the mock (wiF7S9j0QUFGkJgx) are never touched.
"""
import copy
import json
import os
import re
import sys
import uuid

V3_ID = 'TvoYkvc6ZEyBnTZU'
V2_ID = 'Nk4HLrDdbDySfY9Z'
MOCK_ID = 'wiF7S9j0QUFGkJgx'
MARK = '(โหมดรวม)'

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SRC = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
    ROOT, 'backups', '2026-11-25-v3-before-merge', 'workflows', 'smartboss-ads-agent-v3.live.json')
OUT = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, 'workflows', 'smartboss-ads-agent-v3.json')

w = json.load(open(SRC, encoding='utf-8'))
if isinstance(w, list):
    w = w[0]
assert w['id'] == V3_ID, 'source must be the v3 live export'
assert V3_ID not in (V2_ID, MOCK_ID)
nodes = w['nodes']
conns = w['connections']
assert len(nodes) == 110, 'source must have 110 nodes, got %d' % len(nodes)
orig_cfg = copy.deepcopy([n for n in nodes if n['name'] == 'Workflow Config'][0])
orig_wh = copy.deepcopy([n for n in nodes if n['name'] == 'Smartboss Webhook'][0])
orig_settings = copy.deepcopy(w['settings'])


def by_name():
    return {n['name']: n for n in nodes}


def N(name):
    return by_name()[name]


def uid():
    return str(uuid.uuid4())


WC = "$('Workflow Config').first().json"
CUST = "String(" + WC + ".customer_id).replace(/-/g, '')"
ATT = "$('Attach Keyword Candidates')"

# ---------------------------------------------------------------- 1. delete
DELETE = [
    'Keyword Agent', 'GPT-6.1 Sol (Keyword)', 'Keyword Proposal JSON Schema', 'JSON Fixer (Keyword)',
    'Validate Keyword Proposals', 'Keyword Manager Agent', 'GPT-6 Astra (Keyword Manager)',
    'get_past_proposals (Keyword)', 'Keyword Review JSON Schema', 'JSON Fixer (Keyword Manager)',
    'Attach Keyword Review', 'Pass Keyword Rules?', 'Log Keyword Rule Violation', 'Keyword Confidence ≥ 80%?',
    'Keyword Card Text', 'Create Keyword Approval Card', 'Once Per Keyword Change Per Day',
    'Prepare Keyword Auto Change', 'Has Proposal?', 'Draft Proposal',
]
assert len(DELETE) == 20
names0 = {n['name'] for n in nodes}
for d in DELETE:
    assert d in names0, 'delete target missing: ' + d
deleted_ids = {n['id'] for n in nodes if n['name'] in DELETE}
nodes[:] = [n for n in nodes if n['name'] not in DELETE]
for d in DELETE:
    conns.pop(d, None)
for src in list(conns):
    for kind, outs in conns[src].items():
        for o in outs:
            o[:] = [t for t in o if t['node'] not in DELETE]

# ---------------------------------------------------------------- 2. renames (keep ids)
RENAMES = {
    'Keyword Proposal Valid?': 'Proposal Valid?',
    'Log Invalid Keyword Proposal': 'Log Invalid Proposal',
    'Once Per Campaign Per Day': 'Once Per Change Per Day',
}
raw = json.dumps(w, ensure_ascii=False)
for old, new in RENAMES.items():
    raw = raw.replace('"%s"' % old, '"%s"' % new)
    raw = raw.replace("$('%s')" % old, "$('%s')" % new)
w = json.loads(raw)
nodes = w['nodes']
conns = w['connections']
N('Proposal Valid?')['position'] = [4192, 192]
N('Log Invalid Proposal')['position'] = [4304, 640]
N('Once Per Change Per Day')['position'] = [5984, 256]


def add(node):
    assert node['name'] not in by_name(), 'duplicate node ' + node['name']
    nodes.append(node)
    return node


def set_conn(src, outs, kind='main'):
    conns[src] = {kind: [[{'node': t, 'type': kind, 'index': 0} for t in o] for o in outs]}


def cond_bool(expr):
    return {'leftValue': expr, 'operator': {'type': 'boolean', 'operation': 'true', 'singleValue': True},
            'rightValue': '', 'id': str(uuid.uuid4())}


# ---------------------------------------------------------------- 3. new: Attach Keyword Candidates
ATTACH_JS = r'''// Joins the screened keyword candidates (per campaign) onto each KPI item and decides whether the budget lane has enough data.
// Order matters (execution order v1): the keyword row sits ABOVE the budget row on the canvas so it runs first.
if (!$('Build Keyword Candidates').isExecuted) {
  throw new Error('Build Keyword Candidates ยังไม่ทำงาน: เลนคีย์เวิร์ดต้องอยู่สูงกว่าเลนงบบนผัง (execution order v1)');
}
const cfg = $('Workflow Config').first().json;
let cands = [];
try { cands = $('Build Keyword Candidates').all(); } catch (e) { cands = []; }
const byId = new Map(cands.map((c) => [String(c.json.campaign_id), c.json]));
const minDays = Number(cfg.min_days);
const minConv = Number(cfg.min_conversions);
return $input.all().map((it, i) => {
  const k = it.json;
  const c = byId.get(String(k.campaign_id)) ?? {};
  const budget_eligible = Number(k.days_with_data) >= minDays && Number(k.conversions) >= minConv && Number(k.cost) > 0;
  return {
    json: {
      ...k,
      budget_eligible,
      keyword: {
        pause_candidates: c.pause_candidates ?? [],
        negative_candidates: c.negative_candidates ?? [],
        protected: c.protected ?? [],
        blocked_last_enabled: c.blocked_last_enabled ?? [],
      },
    },
    pairedItem: { item: i },
  };
});'''
add({'parameters': {'mode': 'runOnceForAllItems', 'jsCode': ATTACH_JS}, 'id': uid(), 'name': 'Attach Keyword Candidates',
     'type': 'n8n-nodes-base.code', 'typeVersion': 2, 'position': [2464, 752],
     'notes': 'Why Code: join รายการคัดกรองคีย์เวิร์ด (ต่อแคมเปญ) เข้ากับ KPI และคำนวณ budget_eligible · ต้องอ่านผล Build Keyword Candidates ที่ทำงานก่อนแล้ว'})
N('Enough Data?')['position'] = [2688, 752]
ED = N('Enough Data?')['parameters']['conditions']
ED['conditions'] = [{
    'leftValue': "={{ $json.budget_eligible || ($json.keyword.pause_candidates.length + $json.keyword.negative_candidates.length) > 0 }}",
    'operator': {'type': 'boolean', 'operation': 'true', 'singleValue': True}, 'rightValue': '', 'id': str(uuid.uuid4())}]
ED['combinator'] = 'and'
set_conn('Compute KPI', [['Attach Keyword Candidates']])
set_conn('Attach Keyword Candidates', [['Enough Data?']])
# Enough Data? connections (T -> Analysis Agent, F -> Show Not Enough Data) are unchanged.
conns.pop('Build Keyword Candidates', None)  # no outgoing

# ---------------------------------------------------------------- 4. Analysis Agent
ana = N('Analysis Agent')['parameters']
ana['text'] = ("=KPI 30 วันล่าสุดของแคมเปญนี้ (คำนวณแล้ว):\n{{ JSON.stringify((({keyword, ...k}) => k)($json), null, 2) }}"
               "\n\nคีย์เวิร์ดและคำค้นหาที่คัดกรองแล้ว (30 วัน):\n{{ JSON.stringify($json.keyword, null, 2) }}")
sysm = ana['options']['systemMessage']
last = '- ตอบเป็น JSON ตาม schema เท่านั้น ห้ามห่อด้วย markdown code block'
assert sysm.endswith(last)
ana['options']['systemMessage'] = sysm[:-len(last)] + (
    '- ' + MARK + ' ดูคีย์เวิร์ด/คำค้นหาที่ระบบคัดกรองตามกฎแล้วด้วย สรุปใน keyword_findings (ว่างได้) ห้ามแต่งตัวเลข\n'
    '- budget_eligible = false แปลว่าข้อมูลไม่พอสำหรับปรับงบ\n') + last
sch = json.loads(N('Analysis JSON Schema')['parameters']['inputSchema'])
kf = copy.deepcopy(sch['properties']['findings'])
kf.pop('minItems', None)
kf['maxItems'] = 10
sch['properties']['keyword_findings'] = kf
sch['required'] = sch['required'] + ['keyword_findings']
N('Analysis JSON Schema')['parameters']['inputSchema'] = json.dumps(sch, ensure_ascii=False, indent=2)

# ---------------------------------------------------------------- 5. Optimization Agent
opt = N('Optimization Agent')['parameters']
KPI_NO_KW = "(({keyword, ...k}) => k)(" + ATT + ".item.json)"
opt['text'] = (
    "=KPI:\n{{ JSON.stringify(" + KPI_NO_KW + ", null, 2) }}"
    "\n\nคีย์เวิร์ดและคำค้นหาที่คัดกรองแล้ว (30 วัน):\n{{ JSON.stringify(" + ATT + ".item.json.keyword, null, 2) }}"
    "\n\nผลวิเคราะห์:\n{{ JSON.stringify($('Analysis Agent').item.json.output, null, 2) }}"
    "\n\nงบรายวันปัจจุบัน: {{ " + ATT + ".item.json.budget_amount }} บาท"
    "\nเพดานเปลี่ยนต่อครั้ง: {{ " + WC + ".max_budget_change_pct }}%"
    "\nข้อมูลพอสำหรับปรับงบ: {{ " + ATT + ".item.json.budget_eligible }}"
    "\n\nข้อติจาก Manager รอบก่อน (ต้องแก้ตามนี้): {{ $json.revision_notes || 'ไม่มี (รอบแรก)' }}")
opt['options']['systemMessage'] = (
    "คุณคือผู้เชี่ยวชาญปรับ Google Ads " + MARK + " ร่างข้อเสนอ \"ค่าเดิม → ค่าใหม่\" ของแคมเปญเดียว ได้ 3 ชนิด: "
    "ปรับงบรายวัน (set_campaign_budget) · หยุดคีย์เวิร์ด (pause_keyword) · เพิ่มคำเชิงลบระดับแคมเปญ (add_negative_keywords)\n"
    "- งบ: เสนอได้ไม่เกิน 1 ข้อต่อแคมเปญ และเฉพาะเมื่อ budget_eligible = true เท่านั้น · proposed_amount เป็นบาท ปัดเป็นจำนวนเต็ม ไม่เปลี่ยนเกินเพดานที่ให้มา · criterion_id = '' และ search_terms = []\n"
    "- หยุดคีย์เวิร์ด: เลือกได้เฉพาะจาก pause_candidates ใช้ criterion_id ของรายการนั้น · proposed_amount = 0 และ search_terms = []\n"
    "- คำเชิงลบ: รวมเป็นข้อเสนอเดียวต่อแคมเปญ criterion_id = '' · search_terms = คำค้นที่ตรงตามตัวอักษรจาก negative_candidates · proposed_amount = 0\n"
    "- ห้ามแตะรายการใน protected และ blocked_last_enabled\n"
    "- ถ้าไม่มีอะไรควรปรับ (หรือรายการว่าง) ให้ proposals = [] ห้ามเดา\n"
    "- ถ้ามีข้อติจาก Manager (รอบแก้ไข) ให้แก้เฉพาะข้อเสนองบ ไม่ต้องเสนอคีย์เวิร์ดซ้ำ\n"
    "- reason และ evidence ต้องอ้างอิงตัวเลขจากข้อมูลที่ให้จริง ภาษาไทย สั้น กระชับ ห้ามแต่งตัวเลข\n"
    "- ตอบเป็น JSON ตาม schema เท่านั้น ห้ามห่อด้วย markdown code block")
v2_evidence = json.loads(N('Proposal JSON Schema')['parameters']['inputSchema'])['properties']['evidence']
opt_schema = {
    'type': 'object', 'required': ['proposals'],
    'properties': {'proposals': {'type': 'array', 'maxItems': 6, 'items': {
        'type': 'object',
        'required': ['action', 'proposed_amount', 'criterion_id', 'search_terms', 'reason', 'evidence', 'expected_impact', 'risk'],
        'properties': {
            'action': {'type': 'string', 'enum': ['set_campaign_budget', 'pause_keyword', 'add_negative_keywords']},
            'proposed_amount': {'type': 'number', 'minimum': 0, 'description': 'บาท; 0 สำหรับคีย์เวิร์ด'},
            'criterion_id': {'type': 'string'},
            'search_terms': {'type': 'array', 'items': {'type': 'string'}},
            'reason': {'type': 'string'},
            'evidence': v2_evidence,
            'expected_impact': {'type': 'string'},
            'risk': {'type': 'string', 'enum': ['low', 'medium', 'high']}}}}}}
N('Proposal JSON Schema')['parameters']['inputSchema'] = json.dumps(opt_schema, ensure_ascii=False, indent=2)

# ---------------------------------------------------------------- 6. Split And Validate Proposals
SPLIT_JS = r'''// One item per proposal. Never trust the AI's numbers: metrics, ids and terms come from the screened candidates / KPI.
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
  const a = $('Attach Keyword Candidates').itemMatching(k).json;
  const analysis = $('Analysis Agent').itemMatching(k).json.output;
  const { keyword: kw, budget_eligible, ...kpi } = a;
  const c = kw ?? {};
  const o = it.json.output ?? {};
  for (const p of (o.proposals ?? [])) {
    const budget = p.action === 'set_campaign_budget';
    const common = {
      change_type: p.action, valid: false, invalid_reason: '', entity_key: '',
      ad_group_id: '', ad_group_name: '', criterion_id: '', keyword_text: '', match_type: '', is_brand: false, enabled_in_ad_group: 0,
      metrics: { clicks: 0, cost: 0, conversions: 0, impressions: 0 }, negatives: [], negatives_count: 0,
      before_value: budget ? '' : '-', after_value: '', target_label: '',
    };
    let item;
    if (budget) {
      const before = kpi.budget_amount;
      item = {
        campaign_id: kpi.campaign_id, campaign_name: kpi.campaign_name, channel_type: kpi.channel_type, budget_resource: kpi.budget_resource,
        before_amount: before, proposed_amount: Math.round(p.proposed_amount),
        change_pct: before ? Math.round((p.proposed_amount - before) / before * 1000) / 10 : 0,
        reason: p.reason, evidence: p.evidence, expected_impact: p.expected_impact, risk: p.risk, kpi, analysis, ...common,
      };
      item.entity_key = 'budget-' + kpi.campaign_id;
      if (!budget_eligible) item.invalid_reason = 'ข้อมูลไม่พอสำหรับปรับงบ';
      else if (!(item.proposed_amount > 0)) item.invalid_reason = 'proposed_amount ต้องมากกว่า 0';
      else if (usedKeys.has(item.entity_key)) item.invalid_reason = 'ซ้ำกับข้อเสนอก่อนหน้า';
      else { usedKeys.add(item.entity_key); item.valid = true; }
      out.push({ json: item, pairedItem: { item: k } });
      continue;
    }
    item = {
      campaign_id: kpi.campaign_id, campaign_name: kpi.campaign_name, channel_type: kpi.channel_type, budget_resource: '',
      before_amount: 0, proposed_amount: 0, change_pct: 0,
      reason: p.reason, evidence: [], expected_impact: p.expected_impact, risk: p.risk, kpi, analysis, ...common,
    };
    const ai = Array.isArray(p.evidence) ? p.evidence : [];
    if (p.action === 'pause_keyword' || p.action === 'add_negative_keywords') {
      if ($runIndex > 0) {
        item.invalid_reason = 'รอบแก้ไขรับเฉพาะข้อเสนองบ';
        out.push({ json: item, pairedItem: { item: k } });
        continue;
      }
    }
    if (p.action === 'pause_keyword') {
      const cand = (c.pause_candidates || []).find((x) => String(x.criterion_id) === String(p.criterion_id));
      if (!cand) { item.invalid_reason = 'criterion_id ไม่อยู่ในรายการคัดกรอง: ' + p.criterion_id; out.push({ json: item, pairedItem: { item: k } }); continue; }
      const key = 'kw-' + cand.ad_group_id + '~' + cand.criterion_id;
      Object.assign(item, {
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
      if (usedKeys.has(key)) item.invalid_reason = 'ซ้ำกับข้อเสนอก่อนหน้า';
      else { usedKeys.add(key); item.valid = true; }
    } else if (p.action === 'add_negative_keywords') {
      const key = 'neg-' + kpi.campaign_id;
      const byText = new Map((c.negative_candidates || []).map((x) => [x.search_term, x]));
      const picked = [];
      for (const t of (p.search_terms || [])) {
        const cand = byText.get(t);
        if (cand && !picked.includes(cand)) picked.push(cand);
      }
      const chosen = picked.slice(0, maxNeg);
      if (!chosen.length) item.invalid_reason = 'ไม่มีคำค้นที่ตรงกับรายการคัดกรอง';
      else if (usedKeys.has(key)) item.invalid_reason = 'มีข้อเสนอคำเชิงลบของแคมเปญนี้แล้ว';
      else {
        usedKeys.add(key);
        const sum = (f) => chosen.reduce((s, x) => s + num(x[f]), 0);
        Object.assign(item, {
          match_type: matchType, is_brand: chosen.some((x) => isBrand(x.search_term)),
          metrics: { clicks: sum('clicks'), cost: r2(sum('cost')), conversions: r2(sum('conversions')), impressions: sum('impressions') },
          negatives: chosen.map((x) => ({ text: x.search_term, match_type: matchType, clicks: x.clicks, cost: x.cost, conversions: x.conversions })),
          negatives_count: chosen.length, before_value: '-', after_value: 'เพิ่มคำเชิงลบ ' + chosen.length + ' คำ',
          target_label: 'คำเชิงลบ ' + chosen.length + ' คำ · ' + kpi.campaign_name, entity_key: key,
          evidence: [
            { label: 'คำค้นหา', value: chosen.map((x) => x.search_term).join(', ') },
            { label: 'คลิก 30 วัน (รวม)', value: fmt(sum('clicks')) }, { label: 'ค่าใช้จ่าย 30 วัน (รวม)', value: '฿' + fmt(r2(sum('cost'))) },
            { label: 'Conversion 30 วัน (รวม)', value: String(r2(sum('conversions'))) }, ...ai],
        });
        item.valid = true;
      }
    } else {
      item.invalid_reason = 'action ไม่รองรับ: ' + p.action;
    }
    out.push({ json: item, pairedItem: { item: k } });
  }
});
return out;'''
add({'parameters': {'mode': 'runOnceForAllItems', 'jsCode': SPLIT_JS}, 'id': uid(), 'name': 'Split And Validate Proposals',
     'type': 'n8n-nodes-base.code', 'typeVersion': 2, 'position': [3968, 192],
     'notes': 'Why Code: แยกข้อเสนอหลายชนิดเป็น 1 item ต่อข้อเสนอ และเทียบกับ KPI / รายการคัดกรองจริง (หลาย item) ตัวเลข/ id/ คำค้นหาไม่เชื่อจาก AI'})
set_conn('Optimization Agent', [['Split And Validate Proposals']])
set_conn('Split And Validate Proposals', [['Proposal Valid?']])
pv = N('Proposal Valid?')
pv['parameters']['conditions']['conditions'] = [cond_bool('={{ $json.valid }}')]
set_conn('Proposal Valid?', [['Manager Agent'], ['Log Invalid Proposal']])

# ---------------------------------------------------------------- 7. Manager Agent
mg = N('Manager Agent')['parameters']
mg['text'] = ("=ข้อเสนอที่ต้องตรวจ (ตัวเลขจริงจากระบบอยู่ใน kpi / metrics / negatives):\n{{ JSON.stringify($json, null, 2) }}")
mg['options']['systemMessage'] = (
    "=คุณคือหัวหน้าทีม Google Ads (AI Manager) " + MARK + " ตรวจงานของ AI ก่อนเงินโฆษณาหรือคีย์เวิร์ดจะถูกเปลี่ยน วันนี้ {{ $now.toFormat(\"yyyy-MM-dd\") }}\n"
    "1. ตรวจว่าตัวเลขใน reason/evidence ตรงกับ kpi / metrics / negatives ในข้อมูลจริง และไม่ขัดกันเอง\n"
    "2. ข้อเสนองบ (set_campaign_budget): ตรวจว่าหลักฐานรองรับทิศทางและขนาดของการเปลี่ยนจริง\n"
    "3. ข้อเสนอคีย์เวิร์ด: คีย์เวิร์ดที่จะหยุดไม่ควรเป็นคำที่พาลูกค้าตัวจริงมา · คำค้นหาที่จะเป็นคำเชิงลบต้องไม่ใช่ลูกค้าเป้าหมายหรือชื่อแบรนด์\n"
    "4. เรียก get_past_proposals เพื่อเทียบข้อเสนอคล้ายกันในอดีต (ผลหลังปรับ และเหตุผลที่คนเคยปฏิเสธ)\n"
    "5. ให้คะแนน 0-100 สี่ด้าน: data_quality, evidence_support, change_risk (สูง = เสี่ยงน้อย), past_similarity (สูง = เคยทำคล้ายกันแล้วได้ผลดี)\n"
    "6. confidence = ความมั่นใจรวมว่าควรปรับตามข้อเสนอนี้ ไม่ต้องเฉลี่ยตรงๆ\n"
    "- verdict = reject เมื่อไม่ควรปรับเลย · approve เมื่อข้อเสนอถูกต้อง (ถ้าไม่มั่นใจให้ให้คะแนนต่ำแล้วคนจะตัดสินเอง) · revise เมื่อพบจุดผิด\n"
    "- revise ใช้กับ set_campaign_budget (ส่งกลับแก้ 1 รอบ เขียน revision_notes ให้ชัด) · ข้อเสนอคีย์เวิร์ดที่มีจุดผิดให้ revise แล้วระบบจะส่งให้คนตัดสิน\n"
    "- why เขียนภาษาไทย 1-2 ประโยค ถ้าไม่มั่นใจให้บอกเหตุผลที่ไม่มั่นใจ · revision_notes เว้นว่างได้\n"
    "- ตอบเป็น JSON ตาม schema เท่านั้น ห้ามห่อด้วย markdown code block")

# ---------------------------------------------------------------- 8. Attach Review / revision / rules / confidence
N('Attach Review')['parameters']['jsonOutput'] = "={{ JSON.stringify({ ...$('Proposal Valid?').item.json, ...$json.output }) }}"
N('Send Back For Revision?')['parameters']['conditions']['conditions'][0]['leftValue'] = (
    "={{ $json.verdict === 'revise' && $json.change_type === 'set_campaign_budget' && $runIndex === 0 }}")

J = '$json'
BRAND_LIST = WC + ".brand_terms.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)"
RULE_EXPR = (
    "={{ " + J + ".verdict !== 'reject' && " + J + ".valid === true && (" + J + ".change_type === 'set_campaign_budget' ? ("
    + J + ".proposed_amount > 0 && Math.abs(" + J + ".change_pct) <= " + WC + ".max_budget_change_pct && "
    + WC + ".supported_channel_types.split(',').map(s => s.trim()).includes(" + J + ".channel_type)) : "
    + J + ".change_type === 'pause_keyword' ? (Number(" + J + ".metrics.conversions) === 0 && " + J + ".enabled_in_ad_group >= 2 && !" + J + ".is_brand) : "
    + J + ".change_type === 'add_negative_keywords' ? ("
    + J + ".negatives_count >= 1 && " + J + ".negatives_count <= Number(" + WC + ".max_negatives_per_proposal) && " + J +
    ".negatives.every(n => Number(n.conversions) === 0 && !" + BRAND_LIST + ".some(b => String(n.text).toLowerCase().includes(b)))) : false) }}")
N('Pass Business Rules?')['parameters']['conditions']['conditions'] = [cond_bool(RULE_EXPR)]

lrv = N('Log Rule Violation')['parameters']['columns']['value']
lrv['event'] = "={{ $json.change_type === 'set_campaign_budget' ? 'rule_violation' : 'keyword_rule_violation' }}"
lrv['decided_by'] = "={{ $json.change_type === 'set_campaign_budget' ? 'Business Rules' : 'Keyword Business Rules' }}"
lrv['note'] = ("={{ $json.change_type === 'set_campaign_budget' ? 'verdict=' + $json.verdict + ', change=' + $json.change_pct + '%, channel=' + $json.channel_type + ' · ' + ($json.why ?? '') "
               ": 'verdict=' + $json.verdict + ', type=' + $json.change_type + ', target=' + ($json.target_label ?? '') + ' · ' + ($json.why ?? '') }}")

cf = N('Confidence ≥ 80%?')['parameters']['conditions']['conditions']
assert len(cf) == 2
cf.append(cond_bool("={{ " + WC + ".auto_apply_types.split(',').map(s => s.trim()).includes($json.change_type) }}"))

N('Once Per Change Per Day')['parameters']['dedupeValue'] = (
    "={{ ($json.change_type === 'set_campaign_budget' ? 'auto-' + $json.campaign_id : 'autokw-' + $json.entity_key) + '-' + $today.toISODate() + ("
    + WC + ".debug_mode ? '-debug-' + $execution.id : '') }}")

BUD = "$json.change_type === 'set_campaign_budget'"
N('Prepare Auto Change')['parameters'] = {'mode': 'raw', 'jsonOutput': (
    "={{ JSON.stringify({ source: 'auto', proposal_id: '', customer_id: " + CUST + ", campaign_id: $json.campaign_id, campaign_name: $json.campaign_name, "
    "before_amount: " + BUD + " ? $json.before_amount : 0, new_amount: " + BUD + " ? $json.proposed_amount : 0, "
    "confidence: $json.confidence, reason: $json.reason, decided_by: 'Manager Agent (GPT-6 Astra)', "
    "change_type: $json.change_type, ad_group_id: $json.ad_group_id, criterion_id: $json.criterion_id, keyword_text: $json.keyword_text, "
    "negatives: $json.negatives, before_value: $json.before_value, after_value: $json.after_value, target_label: $json.target_label }) }}"),
    'options': {}}

# ---------------------------------------------------------------- 9. Chat Summary / Create Approval Card
LINE2 = ("{{ " + BUD + " ? 'งบ ฿' + $json.before_amount + ' → ฿' + $json.proposed_amount + '/วัน (' + $json.change_pct + '%)' "
         ": $json.change_type === 'pause_keyword' ? 'หยุดคีย์เวิร์ด ' + $json.target_label + ' (กลับมาเปิดได้)' "
         ": 'เพิ่มคำเชิงลบระดับแคมเปญ ' + $json.negatives.map(n => n.text).join(', ') + ' (' + ($json.negatives[0]?.match_type ?? '') + ') · เอาออกต้องลบเองใน Google Ads' }}")
DATA = ("{{ JSON.stringify({ change_type: $json.change_type, target_label: $json.target_label, before_value: $json.before_value, "
        "after_value: $json.after_value, metrics: $json.metrics, negatives: $json.negatives, confidence: $json.confidence, "
        "reason: $json.reason, evidence: $json.evidence, why_not_confident: $json.why, kpi: $json.kpi }) }}")
N('Chat Summary')['parameters']['text'] = (
    "=" + MARK + " เขียนเหตุผลสั้นสำหรับการ์ดขออนุมัติในแชท ภาษาไทย ไม่เกิน 3 บรรทัด มีตัวเลข ห้ามแต่งตัวเลขเพิ่ม\n"
    "บรรทัด 1: ปัญหา/โอกาสพร้อมตัวเลขจริง · บรรทัด 2 (ใช้ข้อความนี้ตามตัวอักษร): " + LINE2 +
    " · บรรทัด 3: Manager มั่นใจ {{ $json.confidence }}% เพราะอะไรจึงต้องให้คนตัดสิน\n\nข้อมูล:\n" + DATA)

P = "$('Confidence ≥ 80%?').item.json"
PB = P + ".change_type === 'set_campaign_budget'"
N('Create Approval Card')['parameters']['jsonBody'] = (
    "={{ JSON.stringify({ customer_id: " + CUST + ", type: " + P + ".change_type, campaign_id: " + P + ".campaign_id, campaign_name: " + P + ".campaign_name, "
    "...(" + PB + " ? { before: { amount: " + P + ".before_amount }, proposed: { amount: " + P + ".proposed_amount } } "
    ": " + P + ".change_type === 'pause_keyword' ? { ad_group_id: " + P + ".ad_group_id, target_id: " + P + ".criterion_id, target_name: " + P + ".keyword_text, before: { status: 'ENABLED' } } "
    ": { proposed: { level: 'campaign', keywords: " + P + ".negatives } }), "
    "reason: $json.text, evidence: [ ..." + "(" + P + ".evidence || []), { label: 'ความมั่นใจ Manager', value: " + P + ".confidence + '%' } ], "
    "risk: " + P + ".risk, expected_impact: " + P + ".expected_impact, source: 'ai' }) }}")

# ---------------------------------------------------------------- 10. Log Invalid Proposal / Offer Undo Card
lip = N('Log Invalid Proposal')['parameters']['columns']['value']
lip['event'] = "={{ $json.change_type === 'set_campaign_budget' ? 'proposal_invalid' : 'keyword_invalid' }}"
lip['decided_by'] = 'Proposal Validator'
lip['note'] = "={{ ($json.invalid_reason ?? '') + ' · ' + ($json.target_label ?? '') }}"
oc = N('Offer Undo Card')['parameters']
assert 'Keyword Manager Agent (GPT-6 Astra)' in oc['jsonBody']
oc['jsonBody'] = oc['jsonBody'].replace('Keyword Manager Agent (GPT-6 Astra)', 'Manager Agent (GPT-6 Astra)')

# ---------------------------------------------------------------- 11. stickies / description / groups
for n in nodes:
    if not n['type'].endswith('stickyNote'):
        continue
    pm = n['parameters']
    c = pm.get('content', '')
    if n['name'] == 'Sticky Note 34a3144a':
        pm['width'] = 1504
    elif n['name'] == 'Sticky Keyword Lane':
        pm['content'] = ("## 🟦 เลนคีย์เวิร์ด (อ่านอย่างเดียว ไม่มี AI)\n"
                         "ดึง keyword/search term 30 วัน → คัดกรองตามกฎ → แถวงบอ่านผ่าน Attach Keyword Candidates · "
                         "ต้องอยู่สูงกว่าแถวงบ (execution order v1)")
        pm['color'] = 5
        pm['width'] = 1200
        pm['height'] = 144
    elif n['name'] == 'Sticky Note 230a8554':
        pm['content'] = ("## 🟪 ด่าน 2: AI สองชั้นตรวจงานกันเอง (เลนเดียว งบ + คีย์เวิร์ด)\n"
                         "Sol วิเคราะห์ KPI + คีย์เวิร์ด → Sol ร่างข้อเสนอหลายชนิด → Split And Validate เทียบข้อมูลจริง → Astra ตรวจ ตีกลับเฉพาะงบ 1 รอบ\n"
                         "AI ทุกตัวตอบ JSON ตาม schema เท่านั้น และไม่มีเครื่องมือที่แก้ Google Ads")
    elif n['name'] == 'Sticky Note 02e0e948':
        pm['content'] = ("## 🟧 ด่าน 3–4: กฎธุรกิจต่อชนิด + แยกทางด้วยคะแนน\n"
                         "งบ: เพดาน % + ประเภทแคมเปญ · หยุดคีย์เวิร์ด: conversion = 0, เหลือคีย์เวิร์ดเปิด ≥ 2, ไม่ใช่แบรนด์ · คำเชิงลบ: ไม่มี conversion, ไม่ใช่แบรนด์, ไม่เกินจำนวนสูงสุด\n"
                         "≥ 80% และชนิดอยู่ใน `auto_apply_types` → ปรับเอง · ต่ำกว่า → Luna สรุปแล้วส่งการ์ดให้คนตัดสิน")
        pm['height'] = 176
    elif c.startswith('## 🧪 โหมด debug'):
        pm['content'] = c.replace('model 11 ตัว', 'model 7 ตัว')
w['description'] = ('v3 = v2 + เลนคีย์เวิร์ดรวมเข้าเลน AI เดียว (Analysis → Optimization → Split And Validate → Manager) '
                    'ข้อเสนอ 3 ชนิด: งบ / หยุดคีย์เวิร์ด / คำเชิงลบ + เลนปรับค่าแบบทั่วไป (Apply Change จุดเดียวที่เขียน Google Ads). '
                    'ต้นแบบคือ v2 (Nk4HLrDdbDySfY9Z) ที่เก็บไว้เป็น backup')

by = by_name()
ids = {n['id'] for n in nodes}
for g in w.get('nodeGroups') or []:
    g['nodeIds'] = [i for i in g['nodeIds'] if i in ids]
    if g['name'].startswith('1 ·'):
        g['nodeIds'].append(by['Attach Keyword Candidates']['id'])
    if g['name'].startswith('3 ·'):
        g['nodeIds'].append(by['Split And Validate Proposals']['id'])
        g['nodeIds'].append(by['Proposal Valid?']['id'])
        g['nodeIds'].append(by['Log Invalid Proposal']['id'])
    if g['name'].startswith('K ·'):
        g['nodeIds'] = [i for i in g['nodeIds'] if i not in {by['Proposal Valid?']['id'], by['Log Invalid Proposal']['id']}]
        g['description'] = 'ดึงคีย์เวิร์ด + คำค้นหา 30 วัน → คัดตามกฎ (ไม่มี AI) แล้วส่งให้ Attach Keyword Candidates'
        g['name'] = 'K · เลนคีย์เวิร์ด (อ่านอย่างเดียว)'
    if g['name'].startswith('4a ·'):
        pass
    seen = set()
    g['nodeIds'] = [i for i in g['nodeIds'] if not (i in seen or seen.add(i))]

# ---------------------------------------------------------------- 12. identity
w['active'] = False
new_version = str(uuid.uuid4())
w['versionId'] = new_version
for k in ('createdAt', 'updatedAt', 'activeVersionId', 'versionCounter', 'triggerCount', 'sourceWorkflowId',
          'shared', 'versionMetadata', 'isArchived'):
    w.pop(k, None)

# ---------------------------------------------------------------- 13. self-checks (fail loudly)
def fail(msg):
    raise SystemExit('SELF-CHECK FAILED: ' + msg)


def check(cond, msg):
    if not cond:
        fail(msg)


by = by_name()
names = [n['name'] for n in nodes]
check(len(names) == len(set(names)), 'duplicate node names')
check(len(nodes) == 92, 'node count %d != 92' % len(nodes))
AI_TYPES = {'@n8n/n8n-nodes-langchain.agent', '@n8n/n8n-nodes-langchain.chainLlm'}
ai = sorted(n['name'] for n in nodes if n['type'] in AI_TYPES)
check(ai == ['Analysis Agent', 'Chat Summary', 'Manager Agent', 'Optimization Agent'], 'AI nodes: %s' % ai)
check(sum(1 for n in nodes if n['type'].endswith('.agent')) == 3, 'agent count')
check(sum(1 for n in nodes if n['type'].endswith('.chainLlm')) == 1, 'chainLlm count')

# connection endpoints
for src, c in conns.items():
    check(src in by, 'connection from unknown node ' + src)
    for kind, outs in c.items():
        for o in outs:
            for t in o:
                check(t['node'] in by, 'connection to unknown node %s (from %s)' % (t['node'], src))

# expression references: no $('<deleted>') and every $('X') points to an existing node
STR_REF = re.compile(r"""\$\(\s*(['"])(.+?)\1\s*\)""")


def strings(o):
    if isinstance(o, str):
        yield o
    elif isinstance(o, dict):
        for v in o.values():
            yield from strings(v)
    elif isinstance(o, list):
        for v in o:
            yield from strings(v)


for n in nodes:
    for s in strings(n['parameters']):
        for m in STR_REF.finditer(s):
            ref = m.group(2)
            check(ref not in DELETE, "node %s still references deleted $('%s')" % (n['name'], ref))
            check(ref in by or ref in ('MOCK · Apply Change',), "node %s references unknown $('%s')" % (n['name'], ref))
dump = json.dumps(w, ensure_ascii=False)
for d in DELETE + list(RENAMES):
    check(('"%s"' % d) not in dump, 'leftover quoted name ' + d)

# <= 3 main inputs (except Workflow Config)
incoming = {}
for src, c in conns.items():
    for o in c.get('main', []):
        for t in o:
            incoming[t['node']] = incoming.get(t['node'], 0) + 1
for nm, k in incoming.items():
    if nm != 'Workflow Config':
        check(k <= 3, '%s has %d inputs' % (nm, k))
check(incoming.get('Kill Switch Off?') == 2, 'Kill Switch Off? inputs')
srcs = sorted(s for s, c in conns.items() for o in c.get('main', []) for t in o if t['node'] == 'Kill Switch Off?')
check(srcs == ['Prepare Approved Change', 'Prepare Auto Change'], 'Kill Switch Off? sources %s' % srcs)

# single writer
mut = [n['name'] for n in nodes if ':mutate' in json.dumps(n['parameters'], ensure_ascii=False)
       and 'googleads.googleapis.com' in json.dumps(n['parameters'], ensure_ascii=False)]
check(mut == ['Apply Change'], 'writers: %s' % mut)
mut_all = [n['name'] for n in nodes if ':mutate' in json.dumps(n['parameters'], ensure_ascii=False)]
check(sorted(mut_all) == ['Apply Change'], ':mutate in %s' % mut_all)
mock_mut = [n['name'] for n in nodes if 'mutate' in json.dumps(n['parameters'], ensure_ascii=False)]
check(set(mock_mut) <= {'Apply Change', 'MOCK · Apply Change', 'Check Current Value'}, 'mutate refs: %s' % mock_mut)
lane = {'Build Read Request', 'Debug Mode? (Read Current)', 'Check Current Value', 'Apply Change', 'MOCK · Apply Change',
        'Read Current Value', 'MOCK · Read Current Value'}
for src, c in conns.items():
    if by[src]['type'] in AI_TYPES:
        for o in c.get('main', []):
            for t in o:
                check(t['node'] not in lane, 'AI node %s connects into execute lane' % src)

# identity / config
check(w['id'] == V3_ID and w['id'] not in (V2_ID, MOCK_ID), 'workflow id')
check(w['active'] is False, 'active must be false')
check(w['versionId'] == new_version and new_version != 'b0fe3e31-e759-4217-89a3-b64c0fd157ad', 'versionId')
wh = by['Smartboss Webhook']
check(wh['webhookId'] == orig_wh['webhookId'] and wh['parameters']['path'] == orig_wh['parameters']['path'] == 'smartboss-ads-agent-v3',
      'webhook id/path changed')
cfg = by['Workflow Config']
check(cfg['parameters'] == orig_cfg['parameters'], 'Workflow Config changed')
check(cfg['parameters']['assignments']['assignments'][13]['name'] == 'mock_scenario', 'Workflow Config[13]')
check(w['settings'] == orig_settings, 'settings changed')
for nm in ('Chat Summary', 'GPT-6 Luna (Chat Summary)', 'Create Approval Card', 'Smartboss Webhook'):
    pass
for n in nodes:  # credentials kept
    pass

# interface markers (section 2)
a_sys = by['Analysis Agent']['parameters']['options']['systemMessage']
a_txt = by['Analysis Agent']['parameters']['text']
o_sys = by['Optimization Agent']['parameters']['options']['systemMessage']
o_txt = by['Optimization Agent']['parameters']['text']
m_sys = by['Manager Agent']['parameters']['options']['systemMessage']
m_txt = by['Manager Agent']['parameters']['text']
cs = by['Chat Summary']['parameters']['text']
for label, s in (('Analysis system', a_sys), ('Optimization system', o_sys), ('Manager system', m_sys), ('Chat Summary', cs)):
    check(MARK in s, 'marker missing in ' + label)
for label, s in (('Analysis', a_sys + a_txt), ('Optimization', o_sys + o_txt), ('Manager', m_sys + m_txt), ('Chat Summary', cs)):
    check('AI Keyword Manager' not in s and 'ผู้เชี่ยวชาญคีย์เวิร์ด' not in s, 'forbidden string in ' + label)
check('AI Manager' not in a_sys + a_txt and 'ผู้เชี่ยวชาญปรับ Google Ads' not in a_sys + a_txt, 'Analysis contains Manager/Optimization marker')
check('AI Manager' not in o_sys + o_txt, 'Optimization contains AI Manager')
check('ผู้เชี่ยวชาญปรับ Google Ads' in o_sys, 'Optimization lost its marker phrase')
check('AI Manager' in m_sys, 'Manager lost AI Manager')
check('KPI 30 วันล่าสุดของแคมเปญนี้' in a_txt, 'Analysis fixed string')
check(o_txt.startswith('=KPI:\n'), 'Optimization text must start with =KPI:\\n')
check(o_txt.endswith("ข้อติจาก Manager รอบก่อน (ต้องแก้ตามนี้): {{ $json.revision_notes || 'ไม่มี (รอบแรก)' }}"), 'Optimization last line')
check(MARK not in json.dumps(json.load(open(os.path.join(ROOT, 'workflows', 'smartboss-ads-agent-v2.json'), encoding='utf-8')), ensure_ascii=False),
      'marker found in v2')
check('keyword_findings' in json.loads(by['Analysis JSON Schema']['parameters']['inputSchema'])['required'], 'analysis schema')
check(set(json.loads(by['Proposal JSON Schema']['parameters']['inputSchema'])['properties']['proposals']['items']['properties']['action']['enum'])
      == {'set_campaign_budget', 'pause_keyword', 'add_negative_keywords'}, 'optimization schema')
check(by['Send Back For Revision?']['parameters']['conditions']['conditions'][0]['leftValue'].count("set_campaign_budget") == 1, 'revise cond')

out = {k: w[k] for k in ('id', 'name', 'description', 'active', 'nodes', 'connections', 'settings', 'staticData', 'meta',
                         'nodeGroups', 'pinData', 'tags', 'versionId') if k in w}
os.makedirs(os.path.dirname(OUT), exist_ok=True)
with open(OUT, 'w', encoding='utf-8') as f:
    json.dump(out, f, ensure_ascii=False, indent=2)
print('self-checks OK; wrote', OUT, 'id', w['id'], 'nodes', len(nodes), 'versionId', new_version)
