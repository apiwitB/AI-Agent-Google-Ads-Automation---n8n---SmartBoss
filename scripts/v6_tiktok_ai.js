// v6 module: the AI steps Google has and TikTok lacked (runs after v6_meta_manager, v6_tiktok, v6_meta_ai).
//   1. TikTok Enough Data? + TikTok Analysis Agent (read-only, JSON findings, no tools) between TikTok Build Candidates and
//      TikTok Optimization Agent. The Optimization prompt reads the analysis BY NODE NAME ($('TikTok Analysis Agent').first())
//      and the account / candidates from TikTok Build Candidates, so a sent-back item (round 2) still has everything.
//   2. TikTok Manager Agent (mirror of v6_meta_manager.js): approve / send back (tiktok_manager_max_revisions) / reject,
//      code-side hard checks in Attach TikTok Review that can only tighten. TikTok has no validate-only, so the manager
//      is the main check before the live re-read and the card.
//   3. TikTok Chat Summary (chainLlm, GPT-6 Luna) between TikTok Still Valid Before Card? and Create TikTok Approval Card.
//      Line 2 (the exact change) is built in code and forced into the card text; if the LLM fails the card keeps the original reason.
// Nothing here can reach the red zone (Route Execute By Platform / Apply TikTok Change / Apply Meta Change / Apply Change).
module.exports = (ctx) => {
  const { N, copy, add, link, unlink, rep, code, config, cond, rule, CFG, retry } = ctx;
  const Y = N('TikTok Optimization Agent').position[1]; // TikTok AI row
  const SUB = Y + 220;
  const X = (n) => N(n).position[0]; // mirror Google's x where the TikTok row allows it

  config({ tiktok_analysis_min_days: 3, tiktok_manager_max_revisions: 1 }, 'v6tai_');

  // ---------- 0. Build Candidates also hands the per-campaign / per-ad-group KPI it already computes to the analysis ----------
  rep(N('TikTok Build Candidates'),
    "return [{ json: { platform: 'tiktok', account_id: advertiser_id, forced, ...W, target, account_totals: all, candidates, protected: protectedList.slice(0, 30) } }];",
    String.raw`// For TikTok Analysis Agent: the same KPI, per campaign and per live ad group (current window vs the 7 days before). Read-only facts.
const account_totals_prev = kpi(sum(live.map((g) => (agg.get(String(g.adgroup_id)) ?? { prev: blank() }).prev)));
const campaigns_kpi = [...byCamp.values()].map((g) => ({ campaign_id: String(g.camp.campaign_id), campaign_name: g.camp.campaign_name ?? '', budget_mode: g.camp.budget_mode ?? '',
  daily_budget: g.camp.budget_mode === 'BUDGET_MODE_DAY' ? r2(g.camp.budget) : 0, adgroups_live: g.cur.length, adgroups_protected: g.blocked.length,
  current: kpi(sum(g.cur)), previous_7_days: kpi(sum(g.prev)) })).sort((a, b) => b.current.spend - a.current.spend).slice(0, 20);
const adgroups_kpi = live.map((g) => { const a = agg.get(String(g.adgroup_id)) ?? { cur: blank(), prev: blank() };
  return { adgroup_id: String(g.adgroup_id), adgroup_name: g.adgroup_name ?? '', campaign_name: camps.get(String(g.campaign_id))?.campaign_name ?? '',
    daily_budget: g.budget_mode === 'BUDGET_MODE_DAY' ? r2(g.budget) : 0, current: kpi(a.cur), previous_7_days: kpi(a.prev) }; })
  .sort((a, b) => b.current.spend - a.current.spend).slice(0, 30);
return [{ json: { platform: 'tiktok', account_id: advertiser_id, forced, ...W, target, account_totals: all, account_totals_prev, campaigns_kpi, adgroups_kpi, candidates, protected: protectedList.slice(0, 30) } }];`);

  // ---------- 1. Enough Data? + Analysis Agent (x mirrors Google: Enough Data? / Analysis Agent) ----------
  const gate = copy('Enough Data?', 'TikTok Enough Data?', [X('Enough Data?'), Y]);
  gate.parameters.conditions = cond(`={{ ($json.candidates ?? []).length > 0 && Number($json.account_totals?.spend) > 0 && Number($json.account_totals?.days_with_spend) >= Number(${CFG}.tiktok_analysis_min_days) }}`);
  const ax = X('Analysis Agent');
  const agent = copy('Analysis Agent', 'TikTok Analysis Agent', [ax, Y]);
  const model = copy('GPT-6.1 Sol (Analysis)', 'GPT-6.1 Sol (TikTok Analysis)', [ax - 60, SUB]);
  const schema = copy('Analysis JSON Schema', 'TikTok Analysis JSON Schema', [ax + 100, SUB]);
  const fixer = copy('JSON Fixer (Analysis)', 'JSON Fixer (TikTok Analysis)', [ax + 100, SUB + 180]);
  const finding = { type: 'object', required: ['kind', 'level', 'target_name', 'title', 'metric', 'value', 'candidate_id'], properties: {
    kind: { type: 'string', enum: ['problem', 'opportunity'] },
    level: { type: 'string', enum: ['account', 'campaign', 'adgroup'] },
    target_name: { type: 'string', description: 'ชื่อ ad group / แคมเปญ (ว่างได้ถ้าเป็นระดับบัญชี)' },
    title: { type: 'string' },
    metric: { type: 'string', description: 'ชื่อตัวชี้วัด เช่น CPA, ROAS, ใช้ไป, ผลลัพธ์, CTR' },
    value: { type: 'string', description: 'ตัวเลขจริงจากข้อมูลที่ให้ พร้อมหน่วย เทียบ 7 วันก่อนหน้าถ้ามี' },
    candidate_id: { type: 'string', description: 'candidate_id ที่เกี่ยวข้อง (อ้างอิงเท่านั้น) หรือ "" ถ้าไม่มี' } } };
  schema.parameters.inputSchema = JSON.stringify({ type: 'object', required: ['summary', 'findings'], properties: {
    summary: { type: 'string', description: 'สรุป 1-2 ประโยค ภาษาไทย อ้างอิงตัวเลขจริง' },
    findings: { type: 'array', minItems: 1, maxItems: 8, items: finding },
    learning_note: { type: 'string', description: 'ข้อสังเกตเรื่องรายการห้ามแตะ / Learning (ว่างได้)' } } }, null, 2);
  agent.parameters.text = '=KPI TikTok Ads ของบัญชี {{ $json.account_id }} ช่วง {{ $json.from }} ถึง {{ $json.to }} เทียบ {{ $json.prev_from }} ถึง {{ $json.prev_to }} · เกณฑ์: {{ $json.target }}\n\n'
    + 'ภาพรวมบัญชี (ad group ที่เปิดอยู่) ช่วงนี้:\n{{ JSON.stringify($json.account_totals, null, 2) }}\n7 วันก่อนหน้า:\n{{ JSON.stringify($json.account_totals_prev ?? null, null, 2) }}\n\n'
    + 'รายแคมเปญ (current = ช่วงนี้, previous_7_days = 7 วันก่อนหน้า):\n{{ JSON.stringify($json.campaigns_kpi ?? [], null, 2) }}\n\n'
    + 'ราย ad group ที่เปิดอยู่ (ใช้เงินมากสุด 30 รายการ):\n{{ JSON.stringify($json.adgroups_kpi ?? [], null, 2) }}\n\n'
    + 'รายการที่ระบบคัดกรองแล้ว (metrics = ช่วงนี้, previous_7_days = 7 วันก่อนหน้า, why = เหตุที่เข้าเกณฑ์):\n{{ JSON.stringify($json.candidates.map(({ evidence, ...c }) => c), null, 2) }}\n\n'
    + 'รายการที่ห้ามแตะ (พร้อมเหตุผล):\n{{ JSON.stringify($json.protected, null, 2) }}';
  agent.parameters.options.systemMessage = '=คุณคือนักวิเคราะห์ TikTok Ads ของ SmartBoss วันนี้ {{ $now.toFormat("yyyy-MM-dd") }}\n'
    + '- อ่าน KPI แล้วชี้ปัญหาและโอกาส พร้อมตัวเลขยืนยันจากข้อมูลที่ให้เท่านั้น ห้ามแต่งตัวเลข ห้ามคำนวณตัวเลขใหม่ที่ไม่มีในข้อมูล\n'
    + '- เทียบ current / metrics กับ previous_7_days และเทียบกับเกณฑ์ (CPA / ROAS เป้า) · เงินเป็นหน่วยสกุลบัญชี (บาท) ไม่ต้องหาร\n'
    + '- ผลลัพธ์ (results) ของ TikTok ยังอาจเพิ่มย้อนหลังได้ ถ้ามีวันใช้งบน้อยหรือผลลัพธ์น้อยให้บอกว่าไม่แน่ใจ\n'
    + '- TikTok ไม่มี field Learning ระบบเดาจากอายุ / จำนวนผลลัพธ์ / การแก้ล่าสุด รายการห้ามแตะให้อธิบายใน learning_note ห้ามชี้ว่าควรปรับ\n'
    + '- คุณไม่ได้เสนอการเปลี่ยนแปลง ห้ามเขียนค่างบใหม่หรือสั่งให้ทำอะไร ชี้เฉพาะสิ่งที่ข้อมูลเห็น (candidate_id ใช้อ้างอิงเท่านั้น)\n'
    + '- ตอบเป็น JSON ตาม schema เท่านั้น ห้ามห่อด้วย markdown code block';
  agent.parameters.options.maxIterations = 3;
  link(model.name, agent.name, 0, 'ai_languageModel');
  link(schema.name, agent.name, 0, 'ai_outputParser');
  link(fixer.name, schema.name, 0, 'ai_languageModel');
  unlink('TikTok Build Candidates', 'TikTok Optimization Agent', 0);
  link('TikTok Build Candidates', gate.name);
  link(gate.name, agent.name, 0); // false: nothing runs, no tokens spent (Build Candidates already marked the cycle)
  link(agent.name, 'TikTok Optimization Agent');

  // ---------- 2. Optimization Agent: read from Build Candidates + Analysis by node name (round-2 input is a review item) ----------
  const opt = N('TikTok Optimization Agent');
  const bc = "$('TikTok Build Candidates').first().json.";
  rep(opt, '$json.candidates.map(', bc + 'candidates.filter((c) => !$json.revision_notes || c.candidate_id === $json.candidate_id).map(');
  for (const f of ['account_id', 'from', 'to', 'prev_from', 'prev_to', 'target']) rep(opt, '{{ $json.' + f + ' ', '{{ ' + bc + f + ' ');
  rep(opt, 'JSON.stringify($json.account_totals', 'JSON.stringify(' + bc + 'account_totals');
  rep(opt, 'JSON.stringify($json.protected', 'JSON.stringify(' + bc + 'protected');
  opt.parameters.text += "\n\nผลวิเคราะห์ (จาก TikTok Analysis Agent ใช้เป็นข้อสังเกตประกอบ ตัวเลขใน reason ต้องมาจาก candidate เท่านั้น):\n{{ JSON.stringify($('TikTok Analysis Agent').first().json.output ?? null, null, 2) }}"
    + "\n\nข้อติจาก Manager รอบก่อน: {{ $json.revision_notes ? 'ต้องแก้ reason ตามนี้ ตอบเฉพาะ candidate_id ' + $json.candidate_id + ' ห้ามเปลี่ยนตัวเลข: ' + $json.revision_notes : 'ไม่มี (รอบแรก)' }}";
  opt.parameters.options.systemMessage = opt.parameters.options.systemMessage.replace('- ตอบเป็น JSON ตาม schema เท่านั้น',
    '- ผลวิเคราะห์เป็นแนวทางว่าควรดูรายการไหนก่อน ไม่ใช่รายการให้เลือก เลือกได้เฉพาะ candidate_id จากรายการคัดกรองเท่านั้น ถ้าผลวิเคราะห์ขัดกับ metrics ของ candidate ให้ยึด metrics\n'
    + '- ถ้ามีข้อติจาก Manager: ตอบเฉพาะ candidate_id ที่ระบุ แก้เฉพาะ reason ให้ตรงกับตัวเลขจริง ถ้าแก้ไม่ได้ให้ proposals = []\n- ตอบเป็น JSON ตาม schema เท่านั้น');
  if (!opt.parameters.options.systemMessage.includes('ข้อติจาก Manager')) throw Error('TikTok Optimization Agent system message changed');
  // Validate Proposals must accept N agent outputs (one per sent-back item), not only the first one.
  rep(N('TikTok Validate Proposals'), 'for (const p of ($json.output?.proposals ?? [])) {', 'for (const p of $input.all().flatMap((i) => i.json.output?.proposals ?? [])) {');

  // ---------- 3. make room: validate + valid? move left to Meta's / Google's x ----------
  N('TikTok Validate Proposals').position = [X('Meta Validate Proposals'), Y];
  N('TikTok Proposal Valid?').position = [X('Meta Proposal Valid?'), Y];
  N('Log TikTok Invalid Proposal').position = [X('Meta Proposal Valid?'), SUB];

  // ---------- 4. Manager agent + sub-nodes (x mirrors Google's Manager Agent) ----------
  const mx = X('Manager Agent');
  const mgr = copy('Manager Agent', 'TikTok Manager Agent', [mx, Y]);
  const mModel = copy('GPT-6 Astra (Manager)', 'GPT-6 Astra (TikTok Manager)', [mx - 60, SUB]);
  const tool = copy('get_past_proposals', 'get_past_proposals (TikTok)', [mx + 100, SUB]);
  const mSchema = copy('Review JSON Schema', 'TikTok Review JSON Schema', [mx + 260, SUB]);
  const mFix = copy('JSON Fixer (Manager)', 'JSON Fixer (TikTok Manager)', [mx + 260, SUB + 180]);
  tool.notes = 'Why HTTP Tool: Manager อ่านประวัติข้อเสนอ TikTok จาก Smartboss (GET อย่างเดียว ไม่มีสิทธิ์เขียน)';
  tool.parameters.toolDescription = 'ดึงประวัติข้อเสนอปรับ TikTok Ads ที่ผ่านมาจาก SmartBoss (สถานะ applied, rejected, failed, stale) พร้อม decision_note (เหตุผลที่คนปฏิเสธ) และ measurement (ผลหลังปรับ) ใช้เทียบว่าข้อเสนอคล้ายกันในอดีตได้ผลอย่างไร ไม่ต้องส่งพารามิเตอร์';
  tool.parameters.method = 'GET';
  tool.parameters.queryParameters.parameters = [
    { name: 'status', value: 'applied,rejected,failed,stale' },
    { name: 'platform', value: 'tiktok' },
    { name: 'customer_id', value: `={{ String(${CFG}.tiktok_advertiser_id ?? '').trim() }}` },
    { name: 'limit', value: '50' },
  ];
  const stripped = '(({ evidence, metrics, ...p }) => p)($json)';
  const cand = '(({ evidence, ...c }) => c)(' + bc + 'candidates.find((c) => c.candidate_id === $json.candidate_id) ?? {})';
  const others = "$('TikTok Validate Proposals').all().map((i) => i.json).filter((p) => p.valid && p.candidate_id !== $json.candidate_id).map((p) => ({ candidate_id: p.candidate_id, campaign_id: p.campaign_id, change_type: p.change_type, level: p.level, target_name: p.target_name, change_pct: p.change_pct }))";
  const prot = bc + 'protected.filter((x) => x.campaign_name === $json.campaign_name)';
  const camp = '(' + bc + 'campaigns_kpi ?? []).find((c) => c.campaign_id === $json.campaign_id) ?? null';
  mgr.parameters.text = '=ข้อเสนอ TikTok ที่ต้องตรวจ (ตัวเลขจริงอยู่ที่ candidate ต้นทาง ห้ามใช้ตัวเลขอื่น):\n{{ JSON.stringify(' + stripped + ', null, 2) }}\n\n'
    + 'candidate ต้นทางจากระบบ (metrics, previous_7_days, why):\n{{ JSON.stringify(' + cand + ', null, 2) }}\n\n'
    + 'แคมเปญของข้อเสนอนี้ (ad group ที่เปิด / ห้ามแตะ, KPI ทั้งแคมเปญ):\n{{ JSON.stringify(' + camp + ') }}\n\n'
    + 'เกณฑ์บัญชี: {{ ' + bc + 'target }} · ภาพรวมบัญชี: {{ JSON.stringify(' + bc + 'account_totals) }}\n'
    + 'รายการห้ามแตะในแคมเปญนี้ (อาจ Learning / เพิ่งสร้าง / เพิ่งแก้ / Smart+): {{ JSON.stringify(' + prot + ') }}\n'
    + 'ข้อเสนออื่นที่ผ่านโค้ดในรอบนี้: {{ JSON.stringify(' + others + ') }}';
  mgr.parameters.options.systemMessage = '=คุณคือหัวหน้าทีม TikTok Ads (AI Manager) ตรวจงานของ AI ก่อนงบโฆษณาหรือ ad group จะถูกเปลี่ยน วันนี้ {{ $now.toFormat("yyyy-MM-dd") }}\n'
    + 'สำคัญ: TikTok ไม่มี validate-only (ทดลองยิงไม่ได้) คุณคือด่านตรวจหลักก่อนส่งการ์ด หลังจากคุณมีแค่โค้ดอ่านค่าจริงซ้ำ ถ้าสงสัยให้ reject\n'
    + 'เกณฑ์ของระบบ: ปรับงบทีละไม่เกิน {{ ' + CFG + '.tiktok_budget_step_pct }}% (เพดานรวม {{ ' + CFG + '.max_budget_change_pct }}% และไม่เกิน 30%) · ทุกใบต้องให้คนอนุมัติ\n'
    + '1. ตรวจว่าตัวเลขใน reason / expected_impact ตรงกับ metrics และ previous_7_days ของ candidate ต้นทางจริง ไม่ขัดกันเอง และไม่มีตัวเลขที่ไม่อยู่ในข้อมูล (ห้ามแต่งตัวเลข)\n'
    + '2. ทิศทางต้องมีหลักฐานรองรับ: เพิ่มงบเมื่อผลดีกว่าเป้า (CPA/ROAS) จริง · ลดงบหรือหยุดเมื่อใช้ไปมากแต่ผลแย่หรือไม่มีผลลัพธ์จริง · ข้อมูลน้อย ช่วงสั้น หรือผลผันผวนมาก ให้ลดคะแนน data_quality หรือ reject\n'
    + '3. ความเสี่ยง Learning: TikTok ไม่มี field Learning ระบบเดาจากอายุ / จำนวนผลลัพธ์ / การแก้ล่าสุด · ขนาดปรับงบต้องไม่เกินขั้นของระบบ · ถ้าแคมเปญเดียวกันมีรายการห้ามแตะและข้อเสนอนี้ไปกระทบมัน (เช่น งบระดับแคมเปญ) ให้ reject · การปรับที่ทำให้ ad group กลับเข้า Learning ให้ลด change_risk\n'
    + '4. การหยุด ad group: ต้องไม่ใช่ ad group สุดท้ายที่ยังเปิดอยู่ในแคมเปญ ถ้าดูจากข้อมูลแล้วไม่แน่ใจว่าเหลือตัวอื่นเปิดอยู่ ให้ reject\n'
    + '5. ข้อเสนอขัดกันในแคมเปญเดียวกัน (ดู "ข้อเสนออื่น"): เช่น งบระดับแคมเปญคู่กับหยุด ad group ในแคมเปญนั้น · เพิ่มคู่ลดงบเดียวกัน · หยุดหลาย ad group จนเหลือน้อยเกินไป ให้ reject ข้อที่ขัด\n'
    + '6. เรียก get_past_proposals (TikTok) เพื่อเทียบข้อเสนอคล้ายกันในอดีต (ผลหลังปรับ และเหตุผลที่คนเคยปฏิเสธ)\n'
    + '7. ให้คะแนน 0-100 สี่ด้าน: data_quality, evidence_support, change_risk (สูง = เสี่ยงน้อย), past_similarity (สูง = เคยทำคล้ายกันแล้วได้ผลดี) · confidence = ความมั่นใจรวมว่าควรปรับตามข้อเสนอนี้\n'
    + '- คุณห้ามแก้ตัวเลขหรือ id ใดๆ (งบ, %, target) ตัวเลขมาจากระบบ ทำได้แค่ 3 อย่าง: approve = ถูกต้อง (ถ้าไม่มั่นใจให้ให้คะแนนต่ำ คนจะตัดสินเอง) · revise = เหตุผลใน reason ผิดหรือแต่งตัวเลข แก้ได้ด้วยการเขียน reason ใหม่ (ตีกลับให้ AI แก้ได้จำนวนรอบจำกัด เขียน revision_notes ให้ชัด) · reject = ทิศทางหรือตัวเลขของข้อเสนอผิด/เสี่ยง แก้ด้วยการเขียน reason ไม่ได้\n'
    + '- why เขียนภาษาไทย 1-2 ประโยค ถ้าไม่มั่นใจให้บอกเหตุผล · revision_notes เว้นว่างได้\n'
    + '- ตอบเป็น JSON ตาม schema เท่านั้น ห้ามห่อด้วย markdown code block';
  link(mModel.name, mgr.name, 0, 'ai_languageModel');
  link(tool.name, mgr.name, 0, 'ai_tool');
  link(mSchema.name, mgr.name, 0, 'ai_outputParser');
  link(mFix.name, mSchema.name, 0, 'ai_languageModel');

  // ---------- 5. Attach review + hard checks + revision limit ----------
  const attach = code('Attach TikTok Review', [X('Attach Review'), Y], `// Merge each Manager review into its TikTok proposal (matched by position: the agent returns one item per input item, same order).
// Numbers always stay as the code made them. TikTok has no validate-only, so these checks are the last code gate before the
// live re-read and the card. They can only make a proposal stricter, never looser.
const cfg = $('Workflow Config').first().json;
const props = $('TikTok Proposal Valid?').all(0, $runIndex).map((i) => i.json);
const revs = $input.all().map((i) => i.json.output ?? {});
if (props.length !== revs.length) throw new Error('TikTok Manager returned ' + revs.length + ' reviews for ' + props.length + ' proposals');
const maxRev = Math.max(0, Number(cfg.tiktok_manager_max_revisions ?? 1) || 0);
const step = Math.min(Number(cfg.tiktok_budget_step_pct) || 20, Number(cfg.max_budget_change_pct) || 30, 30);
const TYPES = ['tiktok_set_adgroup_budget', 'tiktok_set_campaign_budget', 'tiktok_pause_adgroup'];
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
  if (!TYPES.includes(p.change_type)) hard = 'ชนิดคำขอ TikTok ไม่รองรับ: ' + p.change_type;
  else if (p.change_type !== 'tiktok_pause_adgroup' && !(Math.abs(Number(p.change_pct)) <= step + 0.5)) hard = 'ปรับงบ ' + p.change_pct + '% เกินขั้นของระบบ ' + step + '%';
  else if (kept.some((k) => k.campaign_id === p.campaign_id && (k.level === 'campaign' || p.level === 'campaign' || (k.change_type === 'tiktok_pause_adgroup' && p.change_type === 'tiktok_pause_adgroup')))) hard = 'ขัดกับข้อเสนออื่นในแคมเปญเดียวกัน';
  if (hard) { verdict = 'reject'; why = hard; }
  const decision = verdict === 'reject' ? 'reject' : verdict === 'revise' ? ($runIndex < maxRev ? 'revise' : 'reject') : 'pass';
  const reject_reason = decision !== 'reject' ? '' : hard || (verdict === 'reject' ? 'Manager ปฏิเสธ · ' + why : 'ตีกลับแล้วยังไม่ผ่าน (ครบ ' + maxRev + ' รอบ) · ' + (notes || why));
  if (decision !== 'reject') kept.push(p);
  const json = { ...p, verdict, confidence, scores: r.scores ?? {}, why, revision_notes: notes || why, decision, revision_round: $runIndex, reject_reason };
  if (decision === 'pass') json.evidence = [...(p.evidence ?? []), { label: 'Manager AI', value: 'มั่นใจ ' + confidence + '% · ' + why.slice(0, 160) }];
  return { json };
});
return out;`, 'merges one review per proposal by position, applies hard checks (type, budget step, same-campaign conflicts) and the revision round limit ($runIndex) - the agent cannot be trusted to count rounds');

  // ---------- 6. Decision switch + reject log ----------
  const dec = add('TikTok Review Decision', 'switch', 3.2, [X('Meta Review Decision'), Y], {
    rules: { values: [rule('pass', "={{ $json.decision === 'pass' }}"), rule('send_back', "={{ $json.decision === 'revise' }}"), rule('reject', "={{ $json.decision === 'reject' }}")] },
    options: {},
  });
  const logMgr = copy('Log TikTok Invalid Proposal', 'Log TikTok Manager Rejected', [X('Log Meta Manager Rejected'), SUB]);
  logMgr.parameters.columns.value = { ...logMgr.parameters.columns.value,
    event: 'tiktok_manager_rejected', decided_by: 'TikTok Manager Agent', confidence: '={{ $json.confidence ?? 0 }}',
    before_amount: '={{ $json.before_amount ?? 0 }}', after_amount: '={{ $json.proposed_amount ?? 0 }}',
    note: "={{ 'tiktok · ' + ($json.reject_reason ?? '') + ' · ' + ($json.target_label ?? '') }}" };

  unlink('TikTok Proposal Valid?', 'TikTok Read Live Before Card', 0);
  link('TikTok Proposal Valid?', mgr.name, 0);
  link(mgr.name, attach.name);
  link(attach.name, dec.name);
  link(dec.name, 'TikTok Read Live Before Card', 0);
  link(dec.name, 'TikTok Optimization Agent', 1);
  link(dec.name, logMgr.name, 2);

  // the live check reads the proposal from Attach TikTok Review (one hop through Switch + HTTP, no agent / loop in between)
  rep(N('TikTok Check Live Before Card'), "$('TikTok Proposal Valid?').item.json", "$('Attach TikTok Review').item.json");

  // ---------- 7. Chat Summary (step 220 leftwards from the card; the card stays left of the v4 auto-apply wire at x≈9560) ----------
  const cx = X('Create TikTok Approval Card');
  N('TikTok Read Live Before Card').position = [cx - 880, Y];
  N('TikTok Check Live Before Card').position = [cx - 660, Y];
  N('TikTok Still Valid Before Card?').position = [cx - 440, Y];
  // Line 2 = the exact change, built from code values only. Used in the prompt AND forced into the card text.
  const fmt = (e) => 'Number(' + e + ").toLocaleString('en-US')";
  const L2 = (P) => '(' + P + ".change_type === 'tiktok_pause_adgroup' ? 'หยุด ad group \"' + " + P + ".target_name + '\" (กลับมาเปิดได้)' : ("
    + P + ".level === 'campaign' ? 'งบรายวันแคมเปญ \"' : 'งบรายวัน ad group \"') + " + P + ".target_name + '\" ฿' + " + fmt(P + '.before_amount')
    + " + ' → ฿' + " + fmt(P + '.proposed_amount') + " + '/วัน (' + (Number(" + P + ".change_pct) > 0 ? '+' : '') + " + P + ".change_pct + '%)')";
  const sum = copy('Chat Summary', 'TikTok Chat Summary', [cx - 220, Y]);
  const lm = copy('GPT-6 Luna (Chat Summary)', 'GPT-6 Luna (TikTok Chat Summary)', [cx - 220, SUB]);
  const P = '$json';
  sum.parameters.text = '=เขียนเหตุผลสั้นสำหรับการ์ดขออนุมัติ TikTok Ads ในแชท ภาษาไทย ตอบ 3 บรรทัดพอดี ห้ามแต่งตัวเลขเพิ่ม ใช้เฉพาะตัวเลขในข้อมูลด้านล่าง\n'
    + 'บรรทัด 1: ปัญหา/โอกาสพร้อมตัวเลขจริง (ใช้จาก metrics เทียบ previous_7_days) · บรรทัด 2 (ใช้ข้อความนี้ตามตัวอักษร): {{ ' + L2(P) + ' }}'
    + ' · บรรทัด 3: Manager มั่นใจ {{ ' + P + '.confidence }}% เพราะอะไร (สรุปจาก why_manager สั้นๆ) และรอคนอนุมัติ\n\n'
    + 'ข้อมูล:\n{{ JSON.stringify({ change_type: ' + P + '.change_type, target_label: ' + P + '.target_label, campaign_name: ' + P + '.campaign_name, before_value: ' + P + '.before_value, after_value: ' + P + '.after_value, metrics: ' + P + '.metrics, evidence: ' + P + '.evidence, ai_reason: ' + P + '.reason, expected_impact: ' + P + '.expected_impact, confidence: ' + P + '.confidence, why_manager: ' + P + '.why }) }}';
  // Google's Chat Summary has no onError; here an LLM failure must not lose the card: continue, the card falls back to the original reason.
  sum.onError = 'continueRegularOutput';
  Object.assign(sum, retry, { maxTries: 2 });
  unlink('TikTok Still Valid Before Card?', 'Create TikTok Approval Card', 0);
  link('TikTok Still Valid Before Card?', sum.name, 0);
  link(sum.name, 'Create TikTok Approval Card');
  link(lm.name, sum.name, 0, 'ai_languageModel');

  // Card: proposal from TikTok Check Live Before Card (paired through IF + chainLlm, like Google's card reads through Chat Summary).
  // reason = the summary only if it has exactly 3 lines; line 2 is always replaced by the code-built change text. Otherwise the original reason.
  const card = N('Create TikTok Approval Card');
  rep(card, '}))($json)) }}', "}))($('TikTok Check Live Before Card').item.json)) }}");
  rep(card, 'reason: p.reason,', "reason: ((l) => l.length === 3 ? [l[0], " + L2('p') + ", l[2]].join('\\n') : p.reason)(String($json.text ?? '').split(/\\r?\\n/).map((s) => s.trim()).filter(Boolean)),");

  // ---------- 8. stickies (Thai, colors unchanged: 5 rules, 6 AI, 2 warning) ----------
  N('Note 2 TikTok Rules').parameters.content = '## 2️⃣ วิเคราะห์ · TikTok: คัดด้วยกฎ (ไม่มี AI)\nทุก `tiktok_cycle_days` วัน · ห้ามแตะ ad group ที่อาจอยู่ใน Learning / อายุไม่ถึง / เพิ่งแก้ / Smart+ (API ไม่มี field Learning ใช้ตัวแทน)\n`TikTok Enough Data?` ข้าม AI ถ้าไม่มี candidate หรือมีวันที่ใช้งบน้อยกว่า `tiktok_analysis_min_days`';
  N('Note 2 TikTok AI').parameters.content = '## 2️⃣ วิเคราะห์ · TikTok: Analysis → AI เลือก → โค้ดตรวจ → Manager ตรวจซ้ำ\n'
    + 'Analysis อ่าน KPI อย่างเดียว ไม่มี tool · Optimization อ้าง `candidate_id` · ตัวเลขงบมาจากโค้ดเสมอ · Manager อนุมัติ / ปฏิเสธ / ตีกลับ (ไม่แก้ตัวเลข) ไม่เกิน `tiktok_manager_max_revisions` รอบ · TikTok ไม่มี validate-only Manager จึงเป็นด่านหลัก · ไม่มีเส้นเข้าโซนแดง';
  N('Note 3 TikTok').parameters.content = '## 3️⃣ ตรวจ + ส่งการ์ด · TikTok\n⚠️ **ไม่มี validate-only** จึงอ่านค่าจริง (GET) แล้วเช็คด้วยกฎเดียวกับโซนแดงแทน (ต่างจาก CLAUDE.md ข้อ 9) → Chat Summary (บรรทัด 2 มาจากโค้ด ถ้า AI ล้มใช้ reason เดิม) → การ์ด · คนอนุมัติทุกใบ · ไม่เกิน `tiktok_max_cards_per_run` ใบ/รอบ';
};
