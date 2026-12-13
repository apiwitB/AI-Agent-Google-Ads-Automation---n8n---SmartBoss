// v6 module: Manager Agent for the Meta Ads path (mirrors the Google Manager Agent, see build_v5.js / v5 JSON).
// Flow:  Meta Optimization Agent -> Meta Validate Proposals -> Meta Proposal Valid? --true--> Meta Manager Agent
//        -> Attach Meta Review (code: merges review + hard checks + revision limit) -> Meta Review Decision (switch)
//           pass      -> Validate With Meta (validate_only) -> Create Meta Approval Card
//           send_back -> Meta Optimization Agent (round limit: meta_manager_max_revisions, counted by $runIndex like Google)
//           reject    -> Log Meta Manager Rejected
// The manager never changes numbers: amounts / ids / evidence come from Meta Build Candidates through Meta Validate Proposals.
// No node here can reach the red zone (Route Execute By Platform / Apply Meta Change / Apply Change).
module.exports = (ctx) => {
  const { N, add, copy, link, unlink, rep, clone, code, config, rule, CFG } = ctx;
  const Y = 1200; // Meta row (same row as Meta Optimization Agent)
  const SUB = Y + 220;

  config({ meta_manager_max_revisions: 1 }, 'v6_');

  // ---------- 1. make room: validate + valid? move left (mirror Google: Split 6960, Proposal Valid? 7180) ----------
  N('Meta Validate Proposals').position = [6960, Y];
  N('Meta Proposal Valid?').position = [7180, Y];
  N('Log Meta Invalid Proposal').position = [7180, SUB];
  // Meta Validate Proposals must accept N agent outputs (one per sent-back item), not only the first one.
  rep(N('Meta Validate Proposals'), 'for (const p of ($json.output?.proposals ?? [])) {', 'for (const p of $input.all().flatMap((i) => i.json.output?.proposals ?? [])) {');

  // ---------- 2. Optimization Agent: read everything from Meta Build Candidates so a sent-back item (round 2) works ----------
  const opt = N('Meta Optimization Agent');
  const bc = "$('Meta Build Candidates').first().json.";
  rep(opt, '$json.candidates.map(', bc + 'candidates.filter((c) => !$json.revision_notes || c.candidate_id === $json.candidate_id).map(');
  for (const f of ['account_id', 'from', 'to', 'prev_from', 'prev_to', 'target']) rep(opt, '{{ $json.' + f + ' ', '{{ ' + bc + f + ' ');
  rep(opt, 'JSON.stringify($json.account_totals', 'JSON.stringify(' + bc + 'account_totals');
  rep(opt, 'JSON.stringify($json.protected', 'JSON.stringify(' + bc + 'protected');
  opt.parameters.text += "\n\nข้อติจาก Manager รอบก่อน: {{ $json.revision_notes ? 'ต้องแก้ reason ตามนี้ ตอบเฉพาะ candidate_id ' + $json.candidate_id + ' ห้ามเปลี่ยนตัวเลข: ' + $json.revision_notes : 'ไม่มี (รอบแรก)' }}";
  rep(opt, '- ตอบเป็น JSON ตาม schema เท่านั้น', '- ถ้ามีข้อติจาก Manager: ตอบเฉพาะ candidate_id ที่ระบุ แก้เฉพาะ reason ให้ตรงกับตัวเลขจริง ถ้าแก้ไม่ได้ให้ proposals = []\n- ตอบเป็น JSON ตาม schema เท่านั้น');

  // ---------- 3. Manager agent + sub-nodes ----------
  const agent = copy('Manager Agent', 'Meta Manager Agent', [7600, Y]);
  const model = copy('GPT-6 Astra (Manager)', 'GPT-6 Astra (Meta Manager)', [7540, SUB]);
  const tool = copy('get_past_proposals', 'get_past_proposals (Meta)', [7700, SUB]);
  const schema = copy('Review JSON Schema', 'Meta Review JSON Schema', [7860, SUB]);
  const fixer = copy('JSON Fixer (Manager)', 'JSON Fixer (Meta Manager)', [7860, SUB + 180]);

  const acct = "String($('Workflow Config').first().json.meta_ad_account_id).replace(/^act_/, '')";
  tool.parameters.toolDescription = 'ดึงประวัติข้อเสนอปรับ Meta Ads ที่ผ่านมาจาก SmartBoss (สถานะ applied, rejected, failed, stale) พร้อม decision_note (เหตุผลที่คนปฏิเสธ) และ measurement (ผลหลังปรับ) ใช้เทียบว่าข้อเสนอคล้ายกันในอดีตได้ผลอย่างไร ไม่ต้องส่งพารามิเตอร์';
  tool.parameters.queryParameters.parameters = [
    { name: 'status', value: 'applied,rejected,failed,stale' },
    { name: 'platform', value: 'meta' },
    { name: 'customer_id', value: '={{ ' + acct + ' }}' },
    { name: 'limit', value: '50' },
  ];

  const stripped = "(({ validate_body, evidence, ...p }) => p)($json)";
  const cand = "(({ evidence, ...c }) => c)(" + bc + "candidates.find((c) => c.candidate_id === $json.candidate_id) ?? {})";
  const others = "$('Meta Validate Proposals').all().map((i) => i.json).filter((p) => p.valid && p.candidate_id !== $json.candidate_id).map((p) => ({ candidate_id: p.candidate_id, campaign_id: p.campaign_id, change_type: p.change_type, level: p.level, target_name: p.target_name, change_pct: p.change_pct }))";
  const prot = bc + "protected.filter((x) => x.campaign_name === $json.campaign_name)";
  agent.parameters.text = '=ข้อเสนอ Meta ที่ต้องตรวจ (ตัวเลขจริงอยู่ที่ candidate ต้นทาง ห้ามใช้ตัวเลขอื่น):\n{{ JSON.stringify(' + stripped + ', null, 2) }}\n\n'
    + 'candidate ต้นทางจากระบบ (metrics, previous_7_days, why):\n{{ JSON.stringify(' + cand + ', null, 2) }}\n\n'
    + 'เกณฑ์บัญชี: {{ ' + bc + 'target }} · ภาพรวมบัญชี: {{ JSON.stringify(' + bc + 'account_totals) }}\n'
    + 'รายการห้ามแตะในแคมเปญนี้ (Learning / เพิ่งสร้าง / เพิ่งแก้ครั้งใหญ่): {{ JSON.stringify(' + prot + ') }}\n'
    + 'ข้อเสนออื่นที่ผ่านโค้ดในรอบนี้: {{ JSON.stringify(' + others + ') }}';
  agent.parameters.options.systemMessage = '=คุณคือหัวหน้าทีม Meta Ads (AI Manager) ตรวจงานของ AI ก่อนงบโฆษณาหรือ ad set จะถูกเปลี่ยน วันนี้ {{ $now.toFormat("yyyy-MM-dd") }}\n'
    + 'เกณฑ์ของระบบ: ปรับงบทีละไม่เกิน {{ ' + CFG + '.meta_budget_step_pct }}% (เพดานรวม {{ ' + CFG + '.max_budget_change_pct }}%) · ทุกใบต้องให้คนอนุมัติ\n'
    + '1. ตรวจว่าตัวเลขใน reason / expected_impact ตรงกับ metrics และ previous_7_days ของ candidate ต้นทางจริง ไม่ขัดกันเอง และไม่มีตัวเลขที่ไม่อยู่ในข้อมูล (ห้ามแต่งตัวเลข)\n'
    + '2. ทิศทางต้องมีหลักฐานรองรับ: เพิ่มงบเมื่อผลดีกว่าเป้า (CPA/ROAS) จริง · ลดงบหรือหยุดเมื่อใช้ไปมากแต่ผลแย่หรือไม่มีผลลัพธ์จริง · ข้อมูลน้อย ช่วงสั้น หรือผลผันผวนมาก ให้ลดคะแนน data_quality หรือ reject\n'
    + '3. ความเสี่ยง Learning: ขนาดปรับงบต้องไม่เกินขั้นของระบบ · ถ้าแคมเปญเดียวกันมีรายการห้ามแตะ (Learning / เพิ่งสร้าง / เพิ่งแก้ครั้งใหญ่) และข้อเสนอนี้ไปกระทบมัน (เช่น งบระดับแคมเปญ) ให้ reject · การปรับที่ทำให้ ad set กลับเข้า Learning ให้ลด change_risk\n'
    + '4. การหยุด ad set: ต้องไม่ใช่ ad set สุดท้ายที่ยังเปิดอยู่ในแคมเปญ ถ้าดูจากข้อมูลแล้วไม่แน่ใจว่าเหลือตัวอื่นเปิดอยู่ ให้ reject\n'
    + '5. ข้อเสนอขัดกันในแคมเปญเดียวกัน (ดู "ข้อเสนออื่น"): เช่น งบระดับแคมเปญคู่กับหยุด ad set ในแคมเปญนั้น · เพิ่มคู่ลดงบเดียวกัน · หยุดหลาย ad set จนเหลือน้อยเกินไป ให้ reject ข้อที่ขัด\n'
    + '6. เรียก get_past_proposals (Meta) เพื่อเทียบข้อเสนอคล้ายกันในอดีต (ผลหลังปรับ และเหตุผลที่คนเคยปฏิเสธ)\n'
    + '7. ให้คะแนน 0-100 สี่ด้าน: data_quality, evidence_support, change_risk (สูง = เสี่ยงน้อย), past_similarity (สูง = เคยทำคล้ายกันแล้วได้ผลดี) · confidence = ความมั่นใจรวมว่าควรปรับตามข้อเสนอนี้\n'
    + '- คุณห้ามแก้ตัวเลขหรือ id ใดๆ (งบ, %, target) ตัวเลขมาจากระบบ ทำได้แค่ 3 อย่าง: approve = ถูกต้อง (ถ้าไม่มั่นใจให้ให้คะแนนต่ำ คนจะตัดสินเอง) · revise = เหตุผลใน reason ผิดหรือแต่งตัวเลข แก้ได้ด้วยการเขียน reason ใหม่ (ตีกลับให้ AI แก้ได้จำนวนรอบจำกัด เขียน revision_notes ให้ชัด) · reject = ทิศทางหรือตัวเลขของข้อเสนอผิด/เสี่ยง แก้ด้วยการเขียน reason ไม่ได้\n'
    + '- why เขียนภาษาไทย 1-2 ประโยค ถ้าไม่มั่นใจให้บอกเหตุผล · revision_notes เว้นว่างได้\n'
    + '- ตอบเป็น JSON ตาม schema เท่านั้น ห้ามห่อด้วย markdown code block';

  link(model.name, agent.name, 0, 'ai_languageModel');
  link(tool.name, agent.name, 0, 'ai_tool');
  link(schema.name, agent.name, 0, 'ai_outputParser');
  link(fixer.name, schema.name, 0, 'ai_languageModel');

  // ---------- 4. Attach review + hard checks + revision limit ----------
  const attach = code('Attach Meta Review', [8000, Y], `// Merge each Manager review into its proposal (matched by position: the agent returns one item per input item, same order).
// Numbers always stay as the code made them. Hard checks below can only make a proposal stricter, never looser.
const cfg = $('Workflow Config').first().json;
const props = $('Meta Proposal Valid?').all(0, $runIndex).map((i) => i.json);
const revs = $input.all().map((i) => i.json.output ?? {});
if (props.length !== revs.length) throw new Error('Meta Manager returned ' + revs.length + ' reviews for ' + props.length + ' proposals');
const maxRev = Number(cfg.meta_manager_max_revisions ?? 1);
const step = Math.min(Number(cfg.meta_budget_step_pct) || 20, Number(cfg.max_budget_change_pct) || 30);
const clamp = (x) => Math.max(0, Math.min(100, Math.round(Number(x) || 0)));
const kept = [];
const out = props.map((p, i) => {
  const r = revs[i];
  const okVerdict = ['approve', 'revise', 'reject'].includes(r.verdict);
  let verdict = okVerdict ? r.verdict : 'reject';
  const confidence = clamp(r.confidence);
  let why = String(r.why ?? '').trim() || (okVerdict ? '' : 'Manager ตอบผิดรูปแบบ');
  const notes = String(r.revision_notes ?? '').trim();
  let hard = '';
  if (p.change_type !== 'meta_pause_adset' && Math.abs(Number(p.change_pct)) > step + 0.5) hard = 'ปรับงบ ' + p.change_pct + '% เกินขั้นของระบบ ' + step + '%';
  else if (kept.some((k) => k.campaign_id === p.campaign_id && (k.level === 'campaign' || p.level === 'campaign' || (k.change_type === 'meta_pause_adset' && p.change_type === 'meta_pause_adset')))) hard = 'ขัดกับข้อเสนออื่นในแคมเปญเดียวกัน';
  if (hard) { verdict = 'reject'; why = hard; }
  const decision = verdict === 'reject' ? 'reject' : verdict === 'revise' ? ($runIndex < maxRev ? 'revise' : 'reject') : 'pass';
  const reject_reason = decision !== 'reject' ? '' : hard || (verdict === 'reject' ? 'Manager ปฏิเสธ · ' + why : 'ตีกลับแล้วยังไม่ผ่าน (ครบ ' + maxRev + ' รอบ) · ' + (notes || why));
  if (decision !== 'reject') kept.push(p);
  const json = { ...p, verdict, confidence, scores: r.scores ?? {}, why, revision_notes: notes || why, decision, revision_round: $runIndex, reject_reason };
  if (decision === 'pass') json.evidence = [...(p.evidence ?? []), { label: 'Manager AI', value: 'มั่นใจ ' + confidence + '% · ' + why.slice(0, 160) }];
  return { json };
});
return out;`, 'merges one review per proposal by position, applies hard checks (budget step, same-campaign conflicts) and the revision round limit ($runIndex) - the agent cannot be trusted to count rounds');

  // ---------- 5. Decision switch ----------
  const dec = add('Meta Review Decision', 'switch', 3.2, [8220, Y], {
    rules: { values: [rule('pass', "={{ $json.decision === 'pass' }}"), rule('send_back', "={{ $json.decision === 'revise' }}"), rule('reject', "={{ $json.decision === 'reject' }}")] },
    options: {},
  });

  // Log node: same table + shape as Log Meta Invalid Proposal
  const logMgr = copy('Log Meta Invalid Proposal', 'Log Meta Manager Rejected', [8500, SUB]);
  Object.assign(logMgr.parameters.columns.value, {
    event: 'meta_manager_rejected', decided_by: 'Meta Manager Agent', confidence: '={{ $json.confidence ?? 0 }}',
    before_amount: '={{ $json.before_amount ?? 0 }}', after_amount: '={{ $json.proposed_amount ?? 0 }}',
    note: "={{ 'meta · ' + ($json.reject_reason ?? '') + ' · ' + ($json.target_label ?? '') }}",
  });

  // ---------- 6. wiring ----------
  unlink('Meta Proposal Valid?', 'Validate With Meta', 0);
  link('Meta Proposal Valid?', agent.name, 0);
  link(agent.name, attach.name);
  link(attach.name, dec.name);
  link(dec.name, 'Validate With Meta', 0);
  link(dec.name, 'Meta Optimization Agent', 1);
  link(dec.name, logMgr.name, 2);

  // ---------- 7. downstream nodes read the proposal from Attach Meta Review (one hop, no agent / loop in between) ----------
  rep(N('Create Meta Approval Card'), "$('Meta Proposal Valid?').item.json", "$('Attach Meta Review').item.json");
  rep(N('Log Meta Rejected'), "$('Meta Proposal Valid?').item.json", "$('Attach Meta Review').item.json");

  // ---------- 8. stickies ----------
  const n2 = N('Note 2 Meta AI');
  n2.parameters.content = '## 2️⃣ วิเคราะห์ · Meta: AI เลือก → โค้ดตรวจ → Manager ตรวจซ้ำ\nอ้าง `candidate_id` · ตัวเลขงบมาจากโค้ดเสมอ · Manager อนุมัติ / ปฏิเสธ / ตีกลับ (ไม่แก้ตัวเลข) · ตีกลับได้ไม่เกิน `meta_manager_max_revisions` รอบ · เรียกได้เฉพาะ get_past_proposals (อ่านอย่างเดียว)';
  n2.parameters.height = 760;
  N('Note 3 Meta').parameters.content = '## 3️⃣ ตรวจ + ส่งการ์ด · Meta\nผ่าน Manager แล้ว → validate_only กับ Meta → การ์ด · คนอนุมัติทุกใบ · ไม่เกิน `meta_max_cards_per_run` ใบ/รอบ · ที่ Manager ปฏิเสธถูก log ไว้ ไม่ส่งการ์ด';
};
