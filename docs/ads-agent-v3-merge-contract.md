# v3 merge contract — one AI lane (budget + keyword) (2026-11-25)

Target: v3 `TvoYkvc6ZEyBnTZU`, updated in place (same id). Source: `backups/2026-11-25-v3-before-merge/workflows/smartboss-ads-agent-v3.live.json` (JSON list, take `[0]`; 110 nodes, executionOrder v1). After: 92 nodes, AI = Analysis Agent, Optimization Agent, Manager Agent, Chat Summary.
Restore: re-import the backup live export with the same id.

## 0. Decisions
- **D1 join** = Code node `Attach Keyword Candidates` reading `$('Build Keyword Candidates').all()` (no Merge node). v1 order runs topmost child of Route Trigger output 0 first (keyword row y≈-992 above budget row). Guard: if `!$('Build Keyword Candidates').isExecuted` → throw `Build Keyword Candidates ยังไม่ทำงาน: เลนคีย์เวิร์ดต้องอยู่สูงกว่าเลนงบบนผัง (execution order v1)`; wrap `.all()` in try/catch → `[]`.
- **D2 placement** = between `Compute KPI` and `Enough Data?`. Code computes `budget_eligible` (v2's 3 conditions). `Enough Data?` becomes `{{ $json.budget_eligible || ($json.keyword.pause_candidates.length + $json.keyword.negative_candidates.length) > 0 }}`. Split rejects budget proposals when `!budget_eligible`.
- **D3 revise** only for budget: `Send Back For Revision?` = `{{ $json.verdict === 'revise' && $json.change_type === 'set_campaign_budget' && $runIndex === 0 }}`. Keyword revise → fails confidence gate → human card. On Optimization `$runIndex > 0` Split marks non-budget proposals invalid (`รอบแก้ไขรับเฉพาะข้อเสนองบ`).
- **D4** keyword human cards get reason from Chat Summary; line 2 of prompt pre-computed; card evidence = validated numbers.

## 1. Node changes (`scripts/merge_v3.py`)
Delete (20): Keyword Agent, GPT-6.1 Sol (Keyword), Keyword Proposal JSON Schema, JSON Fixer (Keyword), Validate Keyword Proposals, Keyword Manager Agent, GPT-6 Astra (Keyword Manager), get_past_proposals (Keyword), Keyword Review JSON Schema, JSON Fixer (Keyword Manager), Attach Keyword Review, Pass Keyword Rules?, Log Keyword Rule Violation, Keyword Confidence ≥ 80%?, Keyword Card Text, Create Keyword Approval Card, Once Per Keyword Change Per Day, Prepare Keyword Auto Change, Has Proposal?, Draft Proposal.

Rename (keep ids): Keyword Proposal Valid? → **Proposal Valid?** (4192,192) · Log Invalid Keyword Proposal → **Log Invalid Proposal** (4304,640) · Once Per Campaign Per Day → **Once Per Change Per Day** (5984,256).

New: **Attach Keyword Candidates** (Code, all items) 2464,752; Enough Data? moves to 2688,752; widen sticky 34a3144a to 1504. **Split And Validate Proposals** (Code, all items) 3968,192.

Connections: Compute KPI → Attach Keyword Candidates → Enough Data? (T → Analysis Agent, F → Show Not Enough Data On Dashboard). Optimization Agent → Split And Validate Proposals → Proposal Valid? (T → Manager Agent, F → Log Invalid Proposal). Manager → Attach Review → Send Back For Revision? unchanged. Build Keyword Candidates has no outgoing. Kill Switch Off? inputs: Prepare Auto Change, Prepare Approved Change. ≤3 main inputs per node (except Workflow Config).

Stickies: keyword lane sticky color 5 width 1200: "ดึง keyword/search term 30 วัน → คัดกรองตามกฎ → แถวงบอ่านผ่าน Attach Keyword Candidates · ต้องอยู่สูงกว่าแถวงบ (execution order v1)". ด่าน 2 (230a8554): "Sol วิเคราะห์ KPI + คีย์เวิร์ด → Sol ร่างข้อเสนอหลายชนิด → Split And Validate เทียบข้อมูลจริง → Astra ตรวจ ตีกลับเฉพาะงบ 1 รอบ". ด่าน 3–4 (02e0e948): per-type rules. Update workflow description.

Modified nodes:
1. Attach Keyword Candidates: per item `{ ...kpi, budget_eligible, keyword: { pause_candidates, negative_candidates, protected, blocked_last_enabled } }` matched by `String(campaign_id)`, `[]` when missing, `pairedItem: {item: i}`.
2. Analysis Agent text: `=KPI 30 วันล่าสุดของแคมเปญนี้ (คำนวณแล้ว):\n{{ JSON.stringify((({keyword, ...k}) => k)($json), null, 2) }}\n\nคีย์เวิร์ดและคำค้นหาที่คัดกรองแล้ว (30 วัน):\n{{ JSON.stringify($json.keyword, null, 2) }}`. System = v2 text + `- (โหมดรวม) ดูคีย์เวิร์ด/คำค้นหาที่ระบบคัดกรองตามกฎแล้วด้วย สรุปใน keyword_findings (ว่างได้) ห้ามแต่งตัวเลข` + `- budget_eligible = false แปลว่าข้อมูลไม่พอสำหรับปรับงบ`. Schema adds required `keyword_findings` (array maxItems 10, items like `findings`).
3. Optimization Agent text: KPI from `$('Attach Keyword Candidates').item.json` minus keyword, then keyword block, then analysis, then current budget / max change / `ข้อมูลพอสำหรับปรับงบ: {{budget_eligible}}`, then the LAST line byte-identical to v3: `ข้อติจาก Manager รอบก่อน (ต้องแก้ตามนี้): {{ $json.revision_notes || 'ไม่มี (รอบแรก)' }}`. The text must start with `=KPI:\n`. System keeps `คุณคือผู้เชี่ยวชาญปรับ Google Ads` + `(โหมดรวม)` + rules (≤1 budget per campaign only when budget_eligible; pause only from pause_candidates; ≤1 negatives per campaign with exact search_terms; never touch protected / blocked_last_enabled; empty list = nothing; revise round → only the budget proposal). Schema:
```json
{"type":"object","required":["proposals"],"properties":{"proposals":{"type":"array","maxItems":6,"items":{"type":"object",
 "required":["action","proposed_amount","criterion_id","search_terms","reason","evidence","expected_impact","risk"],
 "properties":{"action":{"type":"string","enum":["set_campaign_budget","pause_keyword","add_negative_keywords"]},
  "proposed_amount":{"type":"number","minimum":0,"description":"บาท; 0 สำหรับคีย์เวิร์ด"},
  "criterion_id":{"type":"string"},"search_terms":{"type":"array","items":{"type":"string"}},
  "reason":{"type":"string"},"evidence":"<same as v2>","expected_impact":{"type":"string"},"risk":{"type":"string","enum":["low","medium","high"]}}}}}}
```
4. Split And Validate Proposals: for each input item k: `a = $('Attach Keyword Candidates').itemMatching(k).json`, `analysis = $('Analysis Agent').itemMatching(k).json.output`, `kpi = a` minus keyword/budget_eligible. One item per proposal, `pairedItem: {item: k}`. Budget = v2 Draft Proposal fields in same order (campaign_id, campaign_name, channel_type, budget_resource, before_amount=kpi.budget_amount, proposed_amount=Math.round(p.proposed_amount), change_pct (v2 formula), reason, evidence, expected_impact, risk, kpi, analysis). Keyword = exactly v3 `Validate Keyword Proposals` logic against `a.keyword` (metrics/ids/terms from candidates; evidence prefixed with real numbers). Common fields on every item: `change_type, valid, invalid_reason, entity_key` (`budget-{cid}` | `kw-{ag}~{crit}` | `neg-{cid}`), `ad_group_id, ad_group_name, criterion_id, keyword_text, match_type, is_brand, enabled_in_ad_group, metrics, negatives[{text,match_type,clicks,cost,conversions}], negatives_count, before_value, after_value, target_label` (budget: ''/[]/0). Keyword items: before_amount/proposed_amount/change_pct = 0, budget_resource '', same kpi/analysis. Invalid reasons: unknown action; budget with !budget_eligible (`ข้อมูลไม่พอสำหรับปรับงบ`); proposed_amount ≤ 0; duplicate entity_key; `$runIndex>0` non-budget; unknown criterion_id; no matching terms.
5. Manager Agent text: `=ข้อเสนอที่ต้องตรวจ (ตัวเลขจริงจากระบบอยู่ใน kpi / metrics / negatives):\n{{ JSON.stringify($json, null, 2) }}`. System keeps `คุณคือหัวหน้าทีม Google Ads (AI Manager)` + `(โหมดรวม)` + both rule sets + `revise ใช้กับ set_campaign_budget (ส่งกลับแก้ 1 รอบ) · ข้อเสนอคีย์เวิร์ดที่มีจุดผิดให้ revise แล้วระบบจะส่งให้คนตัดสิน`. Same schema/sub-nodes.
6. Attach Review: `{ ...$('Proposal Valid?').item.json, ...$json.output }`.
7. Pass Business Rules?: one boolean: `verdict !== 'reject' && valid === true && (budget ? (proposed_amount > 0 && abs(change_pct) <= max_budget_change_pct && supported channel) : pause ? (conversions == 0 && enabled_in_ad_group >= 2 && !is_brand) : negatives ? <v3 negatives rule verbatim> : false)`. Log Rule Violation event `budget ? 'rule_violation' : 'keyword_rule_violation'`, note v2 text / v3 text.
8. Confidence ≥ 80%?: add `auto_apply_types` includes change_type.
9. Once Per Change Per Day key: `={{ ($json.change_type === 'set_campaign_budget' ? 'auto-' + $json.campaign_id : 'autokw-' + $json.entity_key) + '-' + $today.toISODate() + (debug ? '-debug-' + $execution.id : '') }}`.
10. Prepare Auto Change: raw mode using v3 Prepare Keyword Auto Change object; before_amount/new_amount = budget ? before_amount / proposed_amount : 0; decided_by `'Manager Agent (GPT-6 Astra)'`; change_type from $json.
11. Chat Summary: text includes `(โหมดรวม)`; line 2 pre-computed (budget `งบ ฿b → ฿p/วัน (c%)`; pause `หยุดคีย์เวิร์ด {target_label} (กลับมาเปิดได้)`; negatives `เพิ่มคำเชิงลบระดับแคมเปญ {terms} ({match}) · เอาออกต้องลบเองใน Google Ads`); data `{ change_type, target_label, before_value, after_value, metrics, negatives, confidence, reason, evidence, why_not_confident: $json.why, kpi }` — no top-level campaign_id.
12. Create Approval Card: `p = $('Confidence ≥ 80%?').item.json`; body `{ customer_id, type: p.change_type, campaign_id, campaign_name, ...(budget ? {before:{amount}, proposed:{amount}} : pause ? {ad_group_id, target_id: criterion_id, target_name: keyword_text, before:{status:'ENABLED'}} : {proposed:{level:'campaign', keywords: negatives}}), reason: $json.text, evidence: [...evidence, {label:'ความมั่นใจ Manager', value: confidence+'%'}], risk, expected_impact, source:'ai' }` — budget body same keys/order as v2.
13. Log Invalid Proposal: event `budget ? 'proposal_invalid' : 'keyword_invalid'`, decided_by `'Proposal Validator'`, note `invalid_reason · target_label`.
14. Offer Undo Card: evidence `'Keyword Manager Agent (GPT-6 Astra)'` → `'Manager Agent (GPT-6 Astra)'`.
Execute lane otherwise unchanged.

Self-checks in merge_v3.py: 92 nodes; AI = 3 agents + 1 chainLlm; no `$('<deleted name>')`; all connection endpoints exist; ≤3 main inputs (except Workflow Config); only Apply Change (+ MOCK twin) uses `:mutate`; id == TvoYkvc6ZEyBnTZU, active false, webhookId/path/Workflow Config index 13 unchanged; new versionId; markers per section 2.

## 2. Interface
- `MARK = '(โหมดรวม)'` in Analysis, Optimization, Manager system messages and Chat Summary text; never in v2.
- Forbidden in new prompts: `AI Keyword Manager`, `ผู้เชี่ยวชาญคีย์เวิร์ด`. Analysis must not contain `AI Manager` / `ผู้เชี่ยวชาญปรับ Google Ads`; Optimization must not contain `AI Manager`; Manager keeps `AI Manager`.
- Fixed strings: `KPI 30 วันล่าสุดของแคมเปญนี้`, `KPI:\n`, `ข้อติจาก Manager รอบก่อน`, `ไม่มี (รอบแรก)`, `แก้ตาม Manager แล้ว`.
- Keyword block `{pause_candidates, negative_candidates, protected, blocked_last_enabled}` (no campaign_id), after the KPI JSON.
- Optimization output `{output:{proposals:[…]}}`; Manager input = Split item (top-level change_type, campaign_id, kpi); Analysis output adds `keyword_findings[{kind,title,metric,value}]` (mock metric `pause_candidate` / `negative_candidate`).

## 3. Mock (`tests/mock/openai.js` only)
`const merged = text.includes('(โหมดรวม)')`; v2 paths untouched when false; keep old keyword/keyword_manager branches.
- Analysis merged: v2 payload + keyword_findings (one per pause candidate `{kind:'problem', title:'[MOCK] คีย์เวิร์ดใช้เงินแต่ไม่มีคอนเวอร์ชัน', metric:'pause_candidate', value: text+' · ฿'+cost+' · '+conv+' conv'}`, one per negative candidate `title '[MOCK] คำค้นหาไม่มีคอนเวอร์ชัน', metric 'negative_candidate'`).
- Optimization merged: `props=[]`; if brand && !kw → v2 budget object + `criterion_id:''`, `search_terms:[]`; if not revise round → keyword proposals from candidates with `proposed_amount:0`. v2 scenarios: 900001 → 1 budget, others []. kw_*: 900001 → [pause 80022], 900003 → [negatives ×2].
- Manager merged: `it = findObj(o => o.change_type !== undefined)`; budget → v2 logic (revise only for budget); else keyword_manager logic (92 kw_auto/kw_stale, 67 kw_human).
- Summary merged: budget/missing → v2 text; else `'[MOCK] '+target_label+' คลิก '+clicks+' ครั้ง ใช้ไป ฿'+cost+' ได้ '+conv+' conversion (30 วัน)\n[MOCK] '+before_value+' → '+after_value+'\n[MOCK] Manager มั่นใจ '+confidence+'%'`.
- check.js: merged-mode tests + golden diff (backup openai.js vs new over every v2-format prompt × 10 scenarios, strip id/created/call_mock_*). Push to mock workflow `wiF7S9j0QUFGkJgx` OpenAI Code node and publish.

## 4. tests/scenarios-v3.json
- 5 v2 daily: replace `Has Proposal? run0 branch0 =1` with `items Split And Validate Proposals run0 =1`, `items Proposal Valid? run0 branch0 =1`, `eq Split And Validate Proposals change_type = set_campaign_budget`, `eq ... proposed_amount = 1800` (auto/stale/revise) / `2400` (human). Replace `not_ran Keyword Agent` with `items Attach Keyword Candidates =5` (nodata: KPI count) + `eq Attach Keyword Candidates budget_eligible = true where 900001` (not nodata). Keep `items Build Keyword Candidates =0`. revise: `runs Split And Validate Proposals =2`.
- kw_auto/kw_human/kw_stale: remove Keyword Agent / Validate Keyword Proposals checks; add `items Optimization Agent run0 =4`, `items Split And Validate Proposals =2`, `eq criterion_id 80022 where change_type=pause_keyword`, `eq negatives_count 2 where change_type=add_negative_keywords`, `eq Analysis Agent output.keyword_findings.0.metric = pause_candidate`. Renames: Keyword Proposal Valid? → Proposal Valid?; Pass Keyword Rules? → Pass Business Rules?; Keyword Manager Agent → Manager Agent (+ runs =1, items run0 =2); Keyword Confidence ≥ 80%? → Confidence ≥ 80%?; Create Keyword Approval Card → Create Approval Card. kw_auto: `items Prepare Auto Change =2`, `not_ran Chat Summary`. kw_human: `items Chat Summary =2`.
- 6 webhook scenarios unchanged. Update `_about`; AUTO-TEST.md merged-lane note.

## 5. Order
1. Mock check + golden diff + push. 2. v2 regression (13). 3. Import v3 + v3 regression (13). 4. Keyword scenarios (6). 5. dump → tests/results/v3/raw → extract `--spec tests/scenarios-v3.json`. 6. mock_scenario → auto in both. Never run v2 and v3 in parallel.
