# Request cookbook

Replace `{CID}` with the 10-digit customer ID (no dashes) and `v26` with the pinned version.

Common headers (n8n adds the first one from the credential):
```
Authorization: Bearer <access token>
Content-Type: application/json
login-customer-id: <manager ID>        # only when going through a manager account
```

## Contents
1. Account discovery
2. GAQL reports
3. Response shapes and pagination
4. Mutates
5. Resource name formats

## 1. Account discovery

```
GET https://googleads.googleapis.com/v26/customers:listAccessibleCustomers
```
No customer ID in the path and no `login-customer-id`. Returns `{"resourceNames": ["customers/1234567890", ...]}` - only accounts the signed-in user can access directly (unverified detail). This is the best first call to prove the credential works.

Account sanity check:
```json
{"query": "SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone, customer.test_account FROM customer"}
```

## 2. GAQL reports

All are `POST https://googleads.googleapis.com/v26/customers/{CID}/googleAds:search` (or `:searchStream`) with a body of `{"query": "..."}`.

Campaign performance, last 7 days:
```sql
SELECT campaign.id, campaign.name, campaign.status, campaign.campaign_budget,
       campaign_budget.amount_micros, campaign_budget.explicitly_shared,
       metrics.impressions, metrics.clicks, metrics.cost_micros,
       metrics.conversions, metrics.ctr, metrics.average_cpc
FROM campaign
WHERE segments.date DURING LAST_7_DAYS AND campaign.status != 'REMOVED'
ORDER BY metrics.cost_micros DESC
```

Keyword performance (field names standard, not individually re-verified):
```sql
SELECT campaign.id, campaign.name, ad_group.id, ad_group.name,
       ad_group_criterion.criterion_id, ad_group_criterion.keyword.text,
       ad_group_criterion.keyword.match_type, ad_group_criterion.status,
       ad_group_criterion.cpc_bid_micros,
       metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions
FROM keyword_view
WHERE segments.date DURING LAST_7_DAYS AND ad_group_criterion.status != 'REMOVED'
ORDER BY metrics.cost_micros DESC
```

Search terms (source of negative-keyword proposals; excludes Performance Max):
```sql
SELECT search_term_view.search_term, search_term_view.status,
       campaign.id, campaign.name, ad_group.id, segments.keyword.info.text,
       metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions
FROM search_term_view
WHERE segments.date DURING LAST_7_DAYS
ORDER BY metrics.cost_micros DESC
LIMIT 200
```

Date ranges accepted by `DURING`: TODAY, YESTERDAY, LAST_7_DAYS, LAST_14_DAYS, LAST_30_DAYS, LAST_BUSINESS_WEEK, THIS_MONTH, LAST_MONTH. For custom ranges use `segments.date BETWEEN '2026-11-01' AND '2026-11-15'`.

Re-reading one value before executing an approved proposal:
```sql
SELECT campaign_budget.amount_micros FROM campaign_budget
WHERE campaign_budget.resource_name = 'customers/{CID}/campaignBudgets/{BUDGET_ID}'
```

## 3. Response shapes and pagination

`search`:
```json
{"results": [ {"campaign": {"resourceName": "customers/123/campaigns/456", "id": "456", "name": "...", "status": "ENABLED"},
               "metrics": {"impressions": "1200", "clicks": "37", "costMicros": "45230000"}} ],
 "nextPageToken": "...", "fieldMask": "campaign.id,campaign.name,..."}
```
- Fixed page size of 10,000 rows; there is no `pageSize`.
- `nextPageToken` appears only when more rows exist. Resend the same query with `"pageToken"`. In n8n use HTTP Request > Options > Pagination ("Update a Parameter in Each Request", body `pageToken` = `{{ $response.body.nextPageToken }}`, stop when empty) - exact UI labels unverified.

`searchStream`: a JSON array of batches, `[{"results": [...], "fieldMask": "..."}, ...]`. No paging token; counts as one operation. Flatten before use (see SKILL.md).

A row with no metrics may omit the `metrics` keys entirely rather than returning zeros - code defensively: `Number(row.metrics?.costMicros ?? 0)`.

## 4. Mutates

Envelope:
```json
{"operations": [ ... ], "validateOnly": false, "partialFailure": false}
```
- Each operation is one of `create`, `update` (+ `updateMask`), or `remove`.
- `validateOnly: true` validates and returns only errors; nothing changes. Use it when creating a proposal.
- `partialFailure: true` applies the valid operations and returns `partialFailureError` for the rest; `location.fieldPathElements[0].index` identifies the failing operation. For single-operation proposals leave it off so a failure is a clean failure.
- Success returns `{"results": [{"resourceName": "..."}]}` (shape unverified).
- Mask field names are written in camelCase here (proto3 JSON convention; Google's own example only shows single-word fields). If a mask is rejected, try snake_case.

Pause a campaign:
```
POST .../customers/{CID}/campaigns:mutate
```
```json
{"operations": [{"updateMask": "status",
  "update": {"resourceName": "customers/{CID}/campaigns/{CAMPAIGN_ID}", "status": "PAUSED"}}]}
```
Enable again with `"status": "ENABLED"`.

Change a daily budget (฿500 = 500000000 micros):
```
POST .../customers/{CID}/campaignBudgets:mutate
```
```json
{"operations": [{"updateMask": "amountMicros",
  "update": {"resourceName": "customers/{CID}/campaignBudgets/{BUDGET_ID}", "amountMicros": "500000000"}}]}
```
Get the budget resource name from `campaign.campaign_budget`. Shared budgets affect every campaign using them. Amounts generally must be a multiple of the currency's minimum unit (unverified).

Pause a keyword:
```
POST .../customers/{CID}/adGroupCriteria:mutate
```
```json
{"operations": [{"updateMask": "status",
  "update": {"resourceName": "customers/{CID}/adGroupCriteria/{AD_GROUP_ID}~{CRITERION_ID}", "status": "PAUSED"}}]}
```

Change a keyword bid:
```json
{"operations": [{"updateMask": "cpcBidMicros",
  "update": {"resourceName": "customers/{CID}/adGroupCriteria/{AD_GROUP_ID}~{CRITERION_ID}", "cpcBidMicros": "1500000"}}]}
```
`cpc_bid_micros` is settable; `effective_cpc_bid_micros` is output-only. A keyword bid only has effect under manual-CPC-style bidding (unverified) - check `campaign.bidding_strategy_type` before proposing a bid change.

Add a campaign-level negative keyword (create only; these fields are immutable afterwards):
```
POST .../customers/{CID}/campaignCriteria:mutate
```
```json
{"operations": [{"create": {"campaign": "customers/{CID}/campaigns/{CAMPAIGN_ID}",
  "negative": true, "keyword": {"text": "ฟรี", "matchType": "PHRASE"}}}]}
```
`matchType`: EXACT, PHRASE or BROAD.

## 5. Resource name formats

| Entity | Format |
|---|---|
| Campaign | `customers/{cid}/campaigns/{campaignId}` |
| Campaign budget | `customers/{cid}/campaignBudgets/{budgetId}` |
| Ad group | `customers/{cid}/adGroups/{adGroupId}` |
| Keyword (ad group criterion) | `customers/{cid}/adGroupCriteria/{adGroupId}~{criterionId}` |
| Campaign criterion (negatives) | `customers/{cid}/campaignCriteria/{campaignId}~{criterionId}` |
