# v3 build spec — Budget + Ad group / Keyword (2026-11-25)

v2 (`Nk4HLrDdbDySfY9Z`) stays untouched as backup. File backups: `backups/2026-11-25-before-adgroup-keyword/`.
Planner: Opus. This spec is the interface contract for all workers.

## 0. Facts that drive the design
- v2: execution order v1, MOCK twins, only real write = `Apply New Budget` (campaignBudgets:mutate, onError continueErrorOutput).
- Mock gads routes on query substrings: `segments.date` → daily rows; `campaign.campaign_budget` → current budget; else → read-back; `op=mutate` reads `operations[0].update.amountMicros`. New keyword branches must be checked BEFORE these.
- OpenAI mock picks role from system prompt order: fixer → `AI Manager` → `ผู้เชี่ยวชาญปรับ Google Ads` → `นักวิเคราะห์ Google Ads` → summary. New prompt markers must not contain these substrings.
- AUTO-TEST edits Workflow Config `/assignments/assignments/13/value` (mock_scenario). New config fields are APPENDED after index 13.

## 1. MVP scope
| Type | v3 | Why |
|---|---|---|
| pause_keyword | YES (auto or human) | cost with 0 conv, reversible |
| enable_keyword | execute only (undo / human) | undo of pause; AI never proposes |
| add_negative_keywords | YES, campaign level, EXACT (config `negative_match_type`) | PHRASE too risky with Thai text |
| pause_ad_group | NO | later |
| set_keyword_bid | NO | needs manual CPC |

Negatives cannot be undone by the agent (remove is forbidden). No undo card; chat says remove manually. `auto_apply_types` controls which types may auto-apply.

## 2. Data
Workflow Config append (after index 13): `kw_min_clicks` 30, `kw_min_cost` 1500, `st_min_clicks` 10, `st_min_cost` 300, `brand_terms` "ซีบรีซ,seabreeze", `negative_match_type` "EXACT", `max_negatives_per_proposal` 10, `kw_max_pauses_per_campaign` 2, `auto_apply_types` "set_campaign_budget,pause_keyword,add_negative_keywords".

GAQL (30-day totals, no date selected):
- Keywords: `SELECT campaign.id, campaign.name, campaign.advertising_channel_type, campaign.bidding_strategy_type, ad_group.id, ad_group.name, ad_group.status, ad_group_criterion.criterion_id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, ad_group_criterion.status, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value FROM keyword_view WHERE segments.date DURING LAST_30_DAYS AND campaign.status = 'ENABLED' AND ad_group.status = 'ENABLED' AND ad_group_criterion.status IN ('ENABLED','PAUSED')`
- Search terms: `SELECT campaign.id, campaign.name, ad_group.id, search_term_view.search_term, search_term_view.status, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions FROM search_term_view WHERE segments.date DURING LAST_30_DAYS AND campaign.status = 'ENABLED' AND metrics.cost_micros > 0 ORDER BY metrics.cost_micros DESC LIMIT 1000`

`Build Keyword Candidates` (Code, all items): read `results ?? []` from whichever fetch twin ran; group per campaign; cost ฿ 2dp; `enabled_in_ad_group`; `is_brand` = contains any brand term (case-insensitive).
- Pause candidate: ENABLED, clicks ≥ kw_min_clicks, cost ≥ kw_min_cost, conv == 0, not brand, enabled_in_ad_group ≥ 2 after other picks; cap kw_max_pauses_per_campaign by cost desc; if only blocker is last-enabled → `blocked_last_enabled[]`.
- Negative candidate: aggregate by campaign+term; channel SEARCH; status not ADDED/EXCLUDED/ADDED_EXCLUDED; clicks ≥ st_min_clicks, cost ≥ st_min_cost, conv == 0; not brand; not equal to an existing keyword text in campaign; cap max_negatives_per_proposal.
- Output one item per campaign with ≥1 candidate: `campaign_id, campaign_name, channel_type, pause_candidates[] (criterion_id, ad_group_id, ad_group_name, text, match_type, impressions, clicks, cost, conversions, enabled_in_ad_group), negative_candidates[] (search_term, impressions, clicks, cost, conversions), protected[] ({kind:'brand'|'has_conversions', text}), blocked_last_enabled[], pause_candidates_count, negative_candidates_count, thresholds`.

## 3. AI (new keyword lane, budget agents unchanged)
- Keyword Agent: one item per campaign. System marker `คุณคือผู้เชี่ยวชาญคีย์เวิร์ด Google Ads ของ SmartBoss`. Choose only from candidates; skip if term still fits business; never touch protected / blocked_last_enabled; numbers only from input; Thai; JSON only. User text: `=ข้อมูลคีย์เวิร์ดและคำค้นหา 30 วัน (คัดกรองตามกฎแล้ว):\n{{ JSON.stringify($json, null, 2) }}`
- Schema `Keyword Proposal JSON Schema` (autoFix):
```json
{"type":"object","required":["summary","proposals"],"properties":{
 "summary":{"type":"string"},
 "proposals":{"type":"array","maxItems":5,"items":{"type":"object",
  "required":["action","criterion_id","search_terms","reason","evidence","expected_impact","risk"],
  "properties":{"action":{"type":"string","enum":["pause_keyword","add_negative_keywords"]},
   "criterion_id":{"type":"string","description":"'' สำหรับ add_negative_keywords"},
   "search_terms":{"type":"array","items":{"type":"string"},"description":"[] สำหรับ pause_keyword"},
   "reason":{"type":"string"},"evidence":{"type":"array","items":{"type":"object","required":["label","value"],"properties":{"label":{"type":"string"},"value":{"type":"string"}}}},
   "expected_impact":{"type":"string"},"risk":{"type":"string","enum":["low","medium","high"]}}}}}}
```
- Validate Keyword Proposals (Code, all items): pair output i with `$('Build Keyword Candidates').all()[i]`; drop pause with unknown criterion_id; negatives keep only terms exactly in negative_candidates (none → invalid); metrics copied from candidates, never from AI. One item per proposal: `valid, invalid_reason, change_type, campaign_id, campaign_name, ad_group_id, ad_group_name, criterion_id, keyword_text, match_type, is_brand, enabled_in_ad_group, metrics{clicks,cost,conversions,impressions}, negatives[{text, match_type, clicks, cost, conversions}], negatives_count, before_value ('ENABLED' | '-'), after_value ('PAUSED' | 'เพิ่มคำเชิงลบ N คำ'), target_label, entity_key ('kw-{ag}~{crit}' | 'neg-{campaign_id}'), reason, evidence, expected_impact, risk, agent_summary`.
- Keyword Manager Agent: marker `คุณคือหัวหน้าทีม Google Ads (AI Keyword Manager)` (does not contain "AI Manager"). Check numbers vs metrics, relevance, call `get_past_proposals`, same 4 scores and same schema as v2 Review JSON Schema. No revise loop: non-approve → human card.
- Pass Keyword Rules?: verdict != reject, valid, type in the 2 types; pause: conv 0, enabled_in_ad_group ≥ 2, !is_brand; negatives: 1..max terms, all conv 0, no brand.
- Keyword Confidence ≥ 80%?: confidence ≥ confidence_threshold AND verdict approve AND auto_apply_types includes change_type.

## 4. Execute lane — single write node `Apply Change`
Common change item fields: v2 (`source, proposal_id, customer_id, campaign_id, campaign_name, before_amount, new_amount, confidence, reason, decided_by`) + `change_type, ad_group_id, criterion_id, keyword_text, negatives[], before_value, after_value, target_label`.
Prepare Approved Change: `change_type = proposal.type ?? 'set_campaign_budget'`, `criterion_id = proposal.target_id`, `negatives = proposal.approved?.keywords ?? proposal.proposed?.keywords ?? []`, null-safe budget exprs.

Chain: Kill Switch Off? → Build Read Request (Code per item) → Debug Mode? (Read Current) → MOCK · Read Current Value | Read Current Value → Check Current Value (Code per item) → Value Still Matches? (`$json.matches`) → Debug Mode? (Apply) → MOCK · Apply Change | Apply Change → Debug Mode? (Read Back) → MOCK · Read Back Value | Read Back Value → Result: Applied (Code).
- Apply Change URL `=https://googleads.googleapis.com/{{ver}}/customers/{{ $json.customer_id }}/{{ $json.mutate.collection }}:mutate`, body `={{ JSON.stringify($json.mutate.body) }}`, continueErrorOutput. Mock twin: `…/gads?scenario=…&op=mutate&collection={{ $json.mutate.collection }}`.
- Check Current Value throws if collection not in campaignBudgets/adGroupCriteria/campaignCriteria or body contains "remove".

| Type | read_query | matches / stale | mutate | read-back → applied |
|---|---|---|---|---|
| set_campaign_budget | identical to v2 string | abs(cur−before_amount)<0.01; v2 stale text | campaignBudgets, v2 body | v2 read-back; amount == new_amount |
| pause_keyword | `SELECT ad_group.id, ad_group_criterion.criterion_id, ad_group_criterion.status, ad_group_criterion.keyword.text FROM ad_group_criterion WHERE ad_group.id = AG AND ad_group_criterion.type = 'KEYWORD' AND ad_group_criterion.negative = FALSE AND ad_group_criterion.status != 'REMOVED'` | found, ENABLED, enabled count ≥ 2. Stale: `ไม่พบคีย์เวิร์ดนี้แล้ว` / `คีย์เวิร์ดนี้สถานะ PAUSED อยู่แล้ว ไม่ใช่ ENABLED แบบตอนเสนอ` / `ถ้าหยุดคำนี้ กลุ่มโฆษณาจะไม่เหลือคีย์เวิร์ดที่เปิดอยู่` | adGroupCriteria `{update:{resourceName:'customers/{cid}/adGroupCriteria/{ag}~{crit}', status:'PAUSED'}, updateMask:'status'}` | `… FROM ad_group_criterion WHERE ad_group.id = AG AND ad_group_criterion.criterion_id = CRIT`; PAUSED |
| enable_keyword | same | status PAUSED | status ENABLED | ENABLED |
| add_negative_keywords | `SELECT campaign.id, campaign_criterion.criterion_id, campaign_criterion.keyword.text, campaign_criterion.keyword.match_type FROM campaign_criterion WHERE campaign.id = C AND campaign_criterion.negative = TRUE AND campaign_criterion.type = 'KEYWORD'` | toAdd = not present (text ci + match type); empty → `คำเชิงลบทั้งหมดมีอยู่แล้วในแคมเปญ`; `ops_count` | campaignCriteria, one `{create:{campaign:'customers/{cid}/campaigns/{C}', negative:true, keyword:{text, matchType}}}` per term | same + `AND campaign_criterion.keyword.text IN ('a','b')` (escape `'`); all present |

Downstream: Result: Applied adds `after_value, resource_names[], change_type`. Result Stale/Failed take context from `$('Check Current Value').item`. Write Audit Log: event `budget_change` | `keyword_change`, note `change_type · target_label · before → after · error|resource_names` (no new columns). Route Outcome: outputs 0–3 same meaning, output 2 = auto stale budget, new output 4 = auto stale keyword → Post Auto Stale In Chat. Report Result for keyword: `result:{resource_names, before, after}`. Post Auto Change texts per type. `Can Undo?` (change_type != add_negative_keywords) before Offer Undo Card; pause undo body `type:'enable_keyword'`, `target_id`, `ad_group_id`, `before:{status:'PAUSED'}`.

## 5. Mock data
New scenarios `kw_auto` (92), `kw_human` (67), `kw_stale` (92), `kw_undo` — added to KNOWN/SC in all 3 JS files. For `kw_*`, budget Optimization mock returns none for every campaign. For the 6 v2 scenarios, keyword_view/search_term_view return `{results: []}` + tags.

Keywords (30-day totals):
| camp | AG | crit | text | match | status | clk | cost ฿ | conv | outcome |
|---|---|---|---|---|---|---|---|---|---|
| 900001 | 7001 [MOCK] แบรนด์ — ชื่อโรงแรม | 80011 | ซีบรีซ พัทยา | EXACT | EN | 2600 | 18000 | 110 | keep |
| 900001 | 7001 | 80012 | seabreeze pattaya | PHRASE | EN | 1400 | 12500 | 30 | keep |
| 900001 | 7001 | 80013 | ซีบรีซ รีวิว | BROAD | EN | 60 | 2400 | 0 | brand protected |
| 900001 | 7002 [MOCK] แบรนด์ — โปรโมชัน | 80021 | โปรโมชั่น โรงแรม พัทยา | PHRASE | EN | 420 | 6800 | 4 | keep |
| 900001 | 7002 | 80022 | ห้องพัก ราคาถูก ที่สุด | BROAD | EN | 340 | 5200 | 0 | PAUSE |
| 900003 | 7031 [MOCK] พูลวิลล่า พัทยา | 80311 | พูลวิลล่า พัทยา | PHRASE | EN | 3900 | 33000 | 80 | keep |
| 900003 | 7031 | 80312 | พูลวิลล่า พัทยา ราคาถูก | BROAD | EN | 1500 | 14000 | 16 | keep |
| 900003 | 7032 [MOCK] วิลล่า จัดปาร์ตี้ | 80321 | วิลล่า จัดปาร์ตี้ พัทยา | PHRASE | EN | 900 | 11000 | 0 | blocked: last enabled |
| 900003 | 7032 | 80322 | บ้านพัก ปาร์ตี้ | PHRASE | PAUSED | 0 | 0 | 0 | — |
| 900002 | 7021 | 80201 | โปรปลายปี โรงแรม พัทยา | PHRASE | EN | 300 | 6000 | 4 | keep |
Impressions ≈ 25× clicks. 900001 sums 4820 / ฿44,900 / 144; 900003 sums 6300 / ฿58,000 / 96. PMax/Display: no rows.

Search terms (status NONE):
- 900003: พูลวิลล่า พัทยา 2100/17500/52 keep · พูลวิลล่า พัทยา ราคาถูก 600/5200/9 keep · **พูลวิลล่า พัทยา ฟรี 85/760/0 NEG** · **งานพาร์ทไทม์ พูลวิลล่า 40/420/0 NEG** · พูลวิลล่า พัทยา รีวิว pantip 25/310/1 protected (conv) · ซีบรีซ พูลวิลล่า 30/350/0 protected (brand) · วิลล่า เชียงใหม่ 12/140/0 below threshold
- 900001: ซีบรีซ พัทยา 2300/15800/98 keep · ซีบรีซ สมัครงาน 22/330/0 brand protected
- Existing negatives: 900003 `สมัครงาน` EXACT (criterion 990001); under `kw_stale` also both NEG terms.
- Expected: 900001 pause [80022], negatives []; 900003 pause [], blocked ['80321'], negatives [ฟรี, พาร์ทไทม์] → 2 Keyword Agent items, 2 proposals.

gads.js: new branches at top of search: `FROM keyword_view`, `FROM search_term_view` (empty unless kw_), `FROM ad_group_criterion` (with `criterion_id =` → read-back from state `crit_status:<rn>` or fixture; else read-current; under kw_stale/kw_undo 80022 is PAUSED), `FROM campaign_criterion` (with `keyword.text IN` → read-back fixture + state `neg:<cid>:<text>`; else fixture only). Mutate: `collection=adGroupCriteria` saves `crit_status:<rn>`; `campaignCriteria` saves `neg:<cid>:<text>=matchType`, returns `customers/0000000000/campaignCriteria/<cid>~99<n>`; missing collection or campaignBudgets → existing path.
smartboss.js claim (before `/EDIT/`): `/KWUNDO/` → enable_keyword 80022 / AG 7002 / 900001 before PAUSED; `/KW-/` → pause_keyword 80022 target_name 'ห้องพัก ราคาถูก ที่สุด' before ENABLED; `/NEG-/` → add_negative_keywords 900003 proposed 2 terms, approved only `พูลวิลล่า พัทยา ฟรี`. All with evidence `ความมั่นใจ Manager`. `GET /proposals` adds 2 keyword history items only for kw_*.
openai.js (after fixer, before existing): `AI Keyword Manager` → keyword_manager (tool call get_past_proposals first, then approve with s.score, why quotes metrics of object with change_type); `ผู้เชี่ยวชาญคีย์เวิร์ด` → keyword (parse object with pause_candidates, propose every pause candidate + one negatives proposal with all negative_candidates). Optimization: kw_* → none.

## 6. v3 build
Name `Smartboss Ads Agent v3 - Budget + Keyword`, new id, webhook path `smartboss-ads-agent-v3`, new webhookId, Send Heartbeat version '3.0' workflow 'ads-agent-manager-v3'. Inactive.
Renames: Apply New Budget → Apply Change; Read Current Budget → Read Current Value; Read Back Budget → Read Back Value (and MOCK twins). Update every `$('…')` reference.
Execute lane positions: Build Read Request 6000,560; Debug Mode? (Read Current) 6224,380; MOCK · Read Current Value 6448,380; Read Current Value 6448,560; Check Current Value 6672,560; Value Still Matches? 6896,560; nodes with x ≥ 6336 shift +672; Can Undo? 8240,576; Offer Undo Card 8464,576; Post Auto Stale In Chat 8016,1152.
Keyword lane (top row, Route Trigger output 0 second connection):
| # | Node | Pos | Links |
|---|---|---|---|
| 1 | Debug Mode? (Fetch Keywords) | 784,-960 | T→MOCK · Fetch Keywords 1008,-1120, F→Fetch Keywords 30 Days 1008,-960 |
| 3 | Debug Mode? (Fetch Search Terms) | 1232,-1040 | T→MOCK · Fetch Search Terms 1456,-1120, F→Fetch Search Terms 30 Days 1456,-960 |
| 5 | Build Keyword Candidates | 1680,-1040 | |
| 6 | Keyword Agent (+ GPT-6.1 Sol (Keyword) 1872,-816, Keyword Proposal JSON Schema 2000,-816, JSON Fixer (Keyword) 2080,-640) | 1904,-1040 | |
| 7 | Validate Keyword Proposals | 2304,-1040 | |
| 8 | Keyword Proposal Valid? | 2528,-1040 | F→Log Invalid Keyword Proposal 2752,-816 |
| 9 | Keyword Manager Agent (+ GPT-6 Astra (Keyword Manager) 2944,-816, get_past_proposals (Keyword) 3072,-816, Keyword Review JSON Schema 3200,-816, JSON Fixer (Keyword Manager) 3280,-640) | 2976,-1040 | |
| 10 | Attach Keyword Review (raw `{...$('Keyword Proposal Valid?').item.json, ...$json.output}`) | 3424,-1040 | |
| 11 | Pass Keyword Rules? | 3648,-1040 | F→Log Keyword Rule Violation 3872,-848 |
| 12 | Keyword Confidence ≥ 80%? | 3872,-1104 | F→Keyword Card Text 4096,-928 → Create Keyword Approval Card 4320,-928 |
| 13 | Once Per Keyword Change Per Day | 5312,-1168 | |
| 14 | Prepare Keyword Auto Change | 5536,-1168 | → Kill Switch Off? (3rd input) |
Create Keyword Approval Card → POST /proposals: pause `type:'pause_keyword', campaign_id, campaign_name, ad_group_id, target_id, target_name, before:{status:'ENABLED'}`; negatives `type:'add_negative_keywords', proposed:{level:'campaign', keywords}`; both `reason, evidence + {label:'ความมั่นใจ Manager', value}, risk, expected_impact, source:'ai'`.
Sticky: keyword lane color 6 at 752,-1360 w 4950 h 880; update green Config sticky and Debug Mode Note.

## 7–8. Work split and tests
- A (mock): tests/mock/*.js, check.js, mock-data-spec.md v3 section, push to mock workflow `wiF7S9j0QUFGkJgx`; golden diff vs backup on every v2 query/scenario must be identical.
- B (v3 workflow): `scripts/build_v3.py` from live v2 export (docker `n8n export:workflow --id=Nk4HLrDdbDySfY9Z`), new id/webhookId/path, inactive, import; never import with v2's id.
- C (tests): `tests/scenarios-v3.json`, `extract.py` / `make_webhook.py` optional `--spec --raw --out`, AUTO-TEST v3 section, results `tests/results/v3/`.
- Serial: v2 regression → v3 regression → new scenarios (kw_auto, kw_human, kw_stale, kw_approve, neg_approve_edit, kw_undo). Never run v2 and v3 tests in parallel. Never publish both.

## 9. Merge (one AI lane)
2026-11-25: sections 3, 6 and the keyword-lane rows above are superseded by `docs/ads-agent-v3-merge-contract.md`. The separate Keyword Agent / Keyword Manager lane (20 nodes) is gone; one AI lane (Analysis Agent → Optimization Agent → `Split And Validate Proposals` → Manager Agent) handles budget, `pause_keyword` and `add_negative_keywords`. The keyword row (fetch + `Build Keyword Candidates`, no AI) is joined to the KPI row by `Attach Keyword Candidates` (execution order v1: the keyword row must stay above the budget row). v3 `TvoYkvc6ZEyBnTZU` is updated in place (92 nodes, inactive); rebuild with `python -I scripts/merge_v3.py`. Restore: re-import `backups/2026-11-25-v3-before-merge/workflows/smartboss-ads-agent-v3.live.json` (same id).
