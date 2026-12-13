---
name: google-ads-api
description: How to call the Google Ads API (REST) from n8n for the Smartboss Ads Agent project - the n8n credential, the values every request needs, GAQL reports, mutate requests, error handling, and test accounts. Use this skill whenever the task touches Google Ads in any way - building or debugging an n8n workflow or HTTP Request node that reads campaigns, keywords or search terms; pausing, budget, bid or negative-keyword changes; setting up the Google Ads OAuth credential or Google Cloud project; choosing customer ID / login-customer-id / API version; or diagnosing errors such as USER_PERMISSION_DENIED, invalid_grant, NOT_ADS_USER or CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION - even if the user only says "ดึงข้อมูลแอด", "ต่อ Google Ads" or "ปรับงบแคมเปญ".
---

# Google Ads API from n8n

Facts here come from a research pass on 2026-11-17 against Google's and n8n's official pages. Items tagged **(unverified)** were not confirmed on an official page; test them before relying on them. Google ships a new major API version about every three months, so if something here disagrees with a live response, trust the response and check `references/sources.md` for the page to re-read.

## The short version

- Use the **HTTP Request node** with the **Google Ads OAuth2 API** credential for everything. The built-in "Google Ads" node is read-only, campaign-only, and has a fixed field list, so it cannot run custom GAQL or any mutate.
- The credential adds only `Authorization: Bearer ...`. Add `login-customer-id` yourself.
- Base URL: `https://googleads.googleapis.com/v26/customers/{customerId}/...` (v26 is current; sunset November 2027).
- Customer IDs are 10 digits **without dashes** everywhere.
- Money is in **micros**: divide by 1,000,000 to get baht.
- Every write goes through the approval flow in this project (see "Mutating safely").

## Values every call needs

| Value | What it is | Where it lives in this project |
|---|---|---|
| OAuth Client ID / Secret | Web-application OAuth client from the Google Cloud project | n8n credential |
| Refresh / access token | Obtained when "Sign in with Google" is clicked; n8n stores and refreshes them | n8n credential (never handled by hand) |
| Scope | `https://www.googleapis.com/auth/adwords` | Default in the credential |
| Customer ID | The account being read or changed | Workflow data (per user mapping) |
| `login-customer-id` | The manager (MCC) ID. Required when the signed-in user reaches the client account through a manager; omitting it gives `USER_PERMISSION_DENIED` | Request header, set per request |
| API version | `v26` | One place per workflow (a Set node or variable) so upgrades are a single edit |
| Access level | Test / Explorer / Basic / Standard, attached to the **Google Cloud project** | Cloud Console > Google Ads API Overview |
| Developer token | **Legacy.** Google sunset it on 2026-09-09; the `developer-token` header is now optional and ignored | n8n credential still has it as a required field - enter the old token or a placeholder (placeholder is unverified) |

Why the developer token matters less now: API access is granted to the Cloud project that owns the OAuth client, not to a token. So "which project made this OAuth client?" is the question to ask when access is denied.

For Cloud Console setup, the OAuth redirect URL, access levels, test accounts and the service-account alternative, read `references/setup.md`.

## HTTP Request node configuration

| Setting | Value |
|---|---|
| Method | `POST` (`GET` only for `customers:listAccessibleCustomers`) |
| URL | `https://googleads.googleapis.com/{{ $json.api_version }}/customers/{{ $json.customer_id }}/googleAds:search` |
| Authentication | Predefined Credential Type > **Google Ads OAuth2 API** (`googleAdsOAuth2Api`) |
| Headers | `login-customer-id` = manager ID, digits only (omit when the user has direct access to the account) |
| Body | JSON. Build the object in a preceding Set/Code node and pass it in, rather than typing GAQL inside a JSON string, which avoids quote-escaping bugs |
| On Error | "Continue (using error output)" so the Google error JSON can be parsed and reported to the chat instead of killing the run |
| Retry on Fail | On, for 429 and transient 5xx |

Strip dashes defensively wherever an ID enters a workflow: `{{ String($json.customer_id).replace(/-/g, '') }}`.

## Reading data (GAQL)

Prefer `googleAds:search` for this project. It returns one object `{ results, nextPageToken, fieldMask }` in fixed pages of 10,000 rows, which is far more than a daily analysis needs, and a single **Split Out** on `results` turns it into items. `googleAds:searchStream` returns an **array of batches**, each with its own `results`, so it needs flattening:

```js
return $input.all().flatMap(i => (i.json.results || []).map(r => ({ json: r })));
```

Things that trip people up:
- GAQL text is snake_case (`metrics.cost_micros`), the JSON response is camelCase (`metrics.costMicros`).
- Numeric fields such as `costMicros` and `id` arrive as strings (unverified but standard for int64 in JSON). Convert with `Number(x) / 1e6` before giving figures to the LLM, so it reasons in baht rather than micros.
- Always select the IDs and resource names a later mutate will need (`campaign.id`, `campaign.campaign_budget`, `ad_group.id`, `ad_group_criterion.criterion_id`). A proposal without them cannot be executed.
- `search_term_view` excludes Performance Max campaigns.

Ready-made queries (campaign metrics, keywords, search terms, budgets, account check) are in `references/requests.md`.

## Mutating safely

Pattern: `POST .../customers/{cid}/{collection}:mutate` with `{ "operations": [...], "validateOnly": bool, "partialFailure": bool }`. An update needs `updateMask` listing exactly the fields being changed; fields not in the mask are left alone.

This project's rule (CLAUDE.md) is that nothing changes in Google Ads without an approved proposal, and only the `ads-execute` sub-workflow sends a mutate. The API supports that flow directly:

1. **At proposal time** build the exact operations JSON and send it with `"validateOnly": true`. Google validates without changing anything. If it fails, do not send a card.
2. **Store** that exact body on the proposal.
3. **After approval** re-read the current value, confirm it still equals the proposal's `change.from`, then send the same body with `"validateOnly": false`.
4. **Log** the response and the `request-id` (response header, also inside error details).

Prefer pause over remove: a paused entity can be re-enabled, a removed one cannot. Before changing a budget, check `campaign_budget.explicitly_shared`, because a shared budget changes every campaign that uses it.

Full bodies for pause campaign, change budget, pause keyword, change bid and add negative keyword are in `references/requests.md`.

## When a call fails

Read `error.details[0].errors[0].errorCode` - it is a one-key object like `{ "authorizationError": "USER_PERMISSION_DENIED" }` - and look it up in `references/errors.md`. The four that account for most first-week failures:

| Symptom | Usual cause |
|---|---|
| `USER_PERMISSION_DENIED` | `login-customer-id` missing or not the manager ID |
| `invalid_grant` after about a week | OAuth consent screen is External + Testing, so the refresh token expired after 7 days |
| `NOT_ADS_USER` | The Google user who clicked "Sign in with Google" has no Google Ads access |
| `CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION` | Test-level Cloud project calling a real account |

Report the error code and `requestId` to the user in plain Thai; do not guess a cause that the code does not support.

## Demo constraints worth knowing

- A Test-level project can only touch **test accounts**, and test accounts never serve ads, so their metrics are empty. Mutates do work on them. To demo analysis, either feed mock metrics in the same camelCase shape behind a demo-mode flag, or get Explorer access and read a real account while keeping writes on the test account.
- Explorer access allows only 2,880 operations per day on production accounts. One search call is one operation and each mutate operation is one, so query once per run and batch, rather than looping a request per campaign.
- n8n's built-in Google Ads node pins API v25 (from n8n 2.36.0). Our own HTTP calls pin v26 independently, so check the sunset page each quarter.

## Reference files

- `references/setup.md` - Google Cloud project, OAuth consent screen, n8n credential fields and redirect URL, access levels, test accounts, service-account alternative. Read when setting up or when auth fails.
- `references/requests.md` - copy-pasteable GAQL queries and mutate bodies, response shapes, pagination. Read when building a request.
- `references/errors.md` - error shape and the lookup table. Read when a call fails.
- `references/sources.md` - official pages behind each claim, and the list of things not verified.
