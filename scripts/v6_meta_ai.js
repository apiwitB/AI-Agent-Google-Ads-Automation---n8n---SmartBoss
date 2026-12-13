// v6 module: the two AI steps Google has and Meta lacked (added after v6_meta_manager.js and v6_tiktok.js).
//   1. Meta Analysis Agent (read-only, JSON findings) between Meta Build Candidates and Meta Optimization Agent,
//      behind Meta Enough Data? (like Google's Enough Data?). Its output is read by node name in the Optimization prompt.
//   2. Meta Chat Summary (chainLlm, GPT-6 Luna) between Validate With Meta (success) and Create Meta Approval Card.
//      Line 2 of the card text is built in code (exact change), the LLM only writes line 1 and line 3.
// Nothing here can reach the red zone (Route Execute By Platform / Apply Meta Change / Apply Change): the analysis agent has
// no tools, the summary has no tools, and both only feed text into read-only prompts / the card's reason.
module.exports = (ctx) => {
  const { N, add, copy, link, unlink, rep, clone, config, cond, retry } = ctx;
  const Y = 1200, SUB = Y + 220;

  config({ meta_analysis_min_days: 3 }, 'v6ai_');

  // ---------- 1. Enough Data? + Analysis Agent (x mirrors Google: 5780 / 6200) ----------
  const gate = copy('Enough Data?', 'Meta Enough Data?', [5780, Y]);
  gate.parameters.conditions = cond("={{ ($json.candidates ?? []).length > 0 && Number($json.account_totals?.spend) > 0 && Number($json.account_totals?.days_with_spend) >= Number($('Workflow Config').first().json.meta_analysis_min_days) }}");

  const agent = copy('Analysis Agent', 'Meta Analysis Agent', [6200, Y]);
  const model = copy('GPT-6.1 Sol (Analysis)', 'GPT-6.1 Sol (Meta Analysis)', [6140, SUB]);
  const schema = copy('Analysis JSON Schema', 'Meta Analysis JSON Schema', [6300, SUB]);
  const fixer = copy('JSON Fixer (Analysis)', 'JSON Fixer (Meta Analysis)', [6300, SUB + 180]);

  const item = { type: 'object', required: ['kind', 'level', 'target_name', 'title', 'metric', 'value', 'candidate_id'], properties: {
    kind: { type: 'string', enum: ['problem', 'opportunity'] },
    level: { type: 'string', enum: ['account', 'campaign', 'adset'] },
    target_name: { type: 'string', description: 'ชื่อ ad set / แคมเปญ (ว่างได้ถ้าเป็นระดับบัญชี)' },
    title: { type: 'string' },
    metric: { type: 'string', description: 'ชื่อตัวชี้วัด เช่น CPA, ROAS, ใช้ไป, ผลลัพธ์' },
    value: { type: 'string', description: 'ตัวเลขจริงจากข้อมูลที่ให้ พร้อมหน่วย เทียบ 7 วันก่อนหน้าถ้ามี' },
    candidate_id: { type: 'string', description: 'candidate_id ที่เกี่ยวข้อง (อ้างอิงเท่านั้น) หรือ "" ถ้าไม่มี' } } };
  schema.parameters.inputSchema = JSON.stringify({ type: 'object', required: ['summary', 'findings'], properties: {
    summary: { type: 'string', description: 'สรุป 1-2 ประโยค ภาษาไทย อ้างอิงตัวเลขจริง' },
    findings: { type: 'array', minItems: 1, maxItems: 8, items: item },
    learning_note: { type: 'string', description: 'ข้อสังเกตเรื่องรายการห้ามแตะ / Learning (ว่างได้)' } } }, null, 2);

  agent.parameters.text = "=KPI Meta ของบัญชี {{ $json.account_id }} ช่วง {{ $json.from }} ถึง {{ $json.to }} เทียบ {{ $json.prev_from }} ถึง {{ $json.prev_to }} · เกณฑ์: {{ $json.target }}\n\n"
    + "ภาพรวมบัญชี (ad set ที่เปิดอยู่):\n{{ JSON.stringify($json.account_totals, null, 2) }}\n\n"
    + "รายการที่ระบบคัดกรองแล้ว (metrics = 7 วันล่าสุด, previous_7_days = 7 วันก่อนหน้า, why = เหตุที่เข้าเกณฑ์):\n{{ JSON.stringify($json.candidates.map(({ evidence, ...c }) => c), null, 2) }}\n\n"
    + "รายการที่ห้ามแตะ (พร้อมเหตุผล):\n{{ JSON.stringify($json.protected, null, 2) }}";
  agent.parameters.options.systemMessage = '=คุณคือนักวิเคราะห์ Meta Ads (Facebook + Instagram) ของ SmartBoss วันนี้ {{ $now.toFormat("yyyy-MM-dd") }}\n'
    + '- อ่าน KPI แล้วชี้ปัญหาและโอกาส พร้อมตัวเลขยืนยันจากข้อมูลที่ให้เท่านั้น ห้ามแต่งตัวเลข ห้ามคำนวณตัวเลขใหม่ที่ไม่มีในข้อมูล\n'
    + '- เทียบ metrics กับ previous_7_days ของแต่ละรายการ และเทียบกับเกณฑ์ (CPA / ROAS เป้า)\n'
    + '- ผลลัพธ์ (results) และมูลค่า (value) ของ Meta ยังอาจเพิ่มย้อนหลังได้ ถ้าข้อมูลน้อยให้บอกว่าไม่แน่ใจ\n'
    + '- รายการห้ามแตะ (Learning / เพิ่งสร้าง / เพิ่งแก้ครั้งใหญ่) ให้บอกใน learning_note ว่าทำไมไม่ควรแตะ ห้ามชี้ว่าควรปรับ\n'
    + '- คุณไม่ได้เสนอการเปลี่ยนแปลง ห้ามเขียนค่างบใหม่หรือสั่งให้ทำอะไร ชี้เฉพาะสิ่งที่ข้อมูลเห็น (candidate_id ใช้อ้างอิงเท่านั้น)\n'
    + '- ตอบเป็น JSON ตาม schema เท่านั้น ห้ามห่อด้วย markdown code block';
  agent.parameters.options.maxIterations = 3;

  link(model.name, agent.name, 0, 'ai_languageModel');
  link(schema.name, agent.name, 0, 'ai_outputParser');
  link(fixer.name, schema.name, 0, 'ai_languageModel');

  unlink('Meta Build Candidates', 'Meta Optimization Agent', 0);
  link('Meta Build Candidates', gate.name);
  link(gate.name, agent.name, 0);
  link(agent.name, 'Meta Optimization Agent');

  // Optimization Agent reads the analysis BY NODE NAME (round 2 input is a review item, not the analysis item).
  const opt = N('Meta Optimization Agent');
  rep(opt, '\n\nข้อติจาก Manager รอบก่อน:', "\n\nผลวิเคราะห์ (จาก Meta Analysis Agent ใช้เป็นข้อสังเกตประกอบ ตัวเลขใน reason ต้องมาจาก candidate เท่านั้น):\n{{ JSON.stringify($('Meta Analysis Agent').first().json.output ?? null, null, 2) }}\n\nข้อติจาก Manager รอบก่อน:");
  rep(opt, '- ถ้ามีข้อติจาก Manager:', '- ผลวิเคราะห์เป็นแนวทางว่าควรดูรายการไหนก่อน ไม่ใช่รายการให้เลือก เลือกได้เฉพาะ candidate_id จากรายการคัดกรองเท่านั้น ถ้าผลวิเคราะห์ขัดกับ metrics ของ candidate ให้ยึด metrics\n- ถ้ามีข้อติจาก Manager:');

  // ---------- 2. Chat Summary (x mirrors Google: 9380; the card moves to 9600 like Google's Create Approval Card) ----------
  const P = "$('Attach Meta Review').item.json";
  const fmt = (e) => 'Number(' + e + ').toLocaleString(\'en-US\')';
  const line2 = '{{ ' + P + ".change_type === 'meta_pause_adset' ? 'หยุด ad set \"' + " + P + '.target_name + \'" (กลับมาเปิดได้)\' : '
    + "(" + P + ".level === 'campaign' ? 'งบแคมเปญ \"' + " + P + ".target_name + '\" ฿' : 'งบ ฿') + " + fmt(P + '.before_amount') + " + ' → ฿' + " + fmt(P + '.proposed_amount') + " + '/วัน (' + (" + P + '.change_pct > 0 ? \'+\' : \'\') + ' + P + ".change_pct + '%)' }}";
  const sum = copy('Chat Summary', 'Meta Chat Summary', [9380, Y]);
  const lm = copy('GPT-6 Luna (Chat Summary)', 'GPT-6 Luna (Meta Chat Summary)', [9380, SUB]);
  sum.parameters.text = '=เขียนเหตุผลสั้นสำหรับการ์ดขออนุมัติ Meta Ads ในแชท ภาษาไทย ไม่เกิน 3 บรรทัด ห้ามแต่งตัวเลขเพิ่ม ใช้เฉพาะตัวเลขในข้อมูลด้านล่าง\n'
    + 'บรรทัด 1: ปัญหา/โอกาสพร้อมตัวเลขจริง (ใช้จาก metrics เทียบ previous_7_days) · บรรทัด 2 (ใช้ข้อความนี้ตามตัวอักษร): ' + line2
    + ' · บรรทัด 3: Manager มั่นใจ {{ ' + P + '.confidence }}% เพราะอะไร (สรุปจาก why_manager สั้นๆ) และรอคนอนุมัติ\n\n'
    + 'ข้อมูล:\n{{ JSON.stringify({ change_type: ' + P + '.change_type, target_label: ' + P + '.target_label + \'\', campaign_name: ' + P + '.campaign_name, before_value: ' + P + '.before_value, after_value: ' + P + '.after_value, metrics: ' + P + '.metrics, evidence: ' + P + '.evidence, ai_reason: ' + P + '.reason, expected_impact: ' + P + '.expected_impact, confidence: ' + P + '.confidence, why_manager: ' + P + '.why }) }}';
  // Google's Chat Summary has no onError; for Meta an LLM failure must not lose the card: continue and the card falls back to the original reason.
  sum.onError = 'continueRegularOutput';
  Object.assign(sum, retry, { maxTries: 2 });

  unlink('Validate With Meta', 'Create Meta Approval Card', 0);
  link('Validate With Meta', sum.name, 0);
  link(sum.name, 'Create Meta Approval Card');
  link(lm.name, sum.name, 0, 'ai_languageModel');

  const card = N('Create Meta Approval Card');
  card.position = [9600, Y];
  rep(card, 'reason: p.reason,', "reason: String($json.text ?? '').trim() || p.reason,");

  // ---------- 3. stickies ----------
  const rules = N('Note 2 Meta Rules');
  rules.parameters.content = '## 2️⃣ วิเคราะห์ · Meta: คัดด้วยกฎ (ไม่มี AI)\nทุก `meta_cycle_days` วัน · ห้ามแตะ ad set ที่ Learning / อายุไม่ถึง / เพิ่งแก้ครั้งใหญ่\n`Meta Enough Data?` ข้ามรอบถ้าไม่มี candidate หรือมีวันที่ใช้งบน้อยกว่า `meta_analysis_min_days`';
  N('Note 2 Meta AI').parameters.content = '## 2️⃣ วิเคราะห์ · Meta: Analysis → AI เลือก → โค้ดตรวจ → Manager ตรวจซ้ำ\n'
    + 'Analysis Agent อ่าน KPI อย่างเดียว ไม่มี tool ไม่เสนองบ (ผลส่งให้ Optimization Agent เป็นข้อสังเกต) · Optimization อ้าง `candidate_id` · ตัวเลขงบมาจากโค้ดเสมอ · Manager อนุมัติ / ปฏิเสธ / ตีกลับ (ไม่แก้ตัวเลข) ไม่เกิน `meta_manager_max_revisions` รอบ';
  const n3 = N('Note 3 Meta');
  n3.parameters.width = 1560;
  n3.parameters.content = '## 3️⃣ ตรวจ + ส่งการ์ด · Meta\nผ่าน Manager แล้ว → validate_only กับ Meta → Chat Summary (AI เขียนเหตุผลสั้น บรรทัด 2 มาจากโค้ด ถ้า AI ล้มใช้ reason เดิม) → การ์ด · คนอนุมัติทุกใบ · ไม่เกิน `meta_max_cards_per_run` ใบ/รอบ · ที่ Manager ปฏิเสธถูก log ไว้ ไม่ส่งการ์ด';
};
