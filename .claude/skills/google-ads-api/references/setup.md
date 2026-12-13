# Setup: Google Cloud, n8n credential, access levels, test accounts

## Contents
1. What changed on 2026-09-09
2. Google Cloud Console steps
3. n8n credential
4. OAuth redirect URL
5. The 7-day token expiry
6. Access levels and quotas
7. Test accounts
8. Service-account alternative
9. API versions

## 1. What changed on 2026-09-09

Google sunset developer tokens. API access now belongs to the **Google Cloud project** that issued the OAuth client (or owns the service account), and is managed on the Google Ads API Overview page: https://console.cloud.google.com/google/ads-apis/overview

- A manager account is no longer needed just to sign up for API access.
- The `developer-token` header is optional and ignored. Google has said a future major version will reject it.
- Known issue reported by Google: some projects upgraded to Explorer or Basic after 9 September still get `AUTHORIZATION_ERROR`.

n8n has not caught up: its credential still has a required "Developer Token" field, and the built-in node always sends the header. If a future API version rejects the header, the built-in node and its credential test may break while HTTP Request calls (which do not send it) keep working.

## 2. Google Cloud Console steps

1. Create or pick a Cloud project. Billing is optional; the API is free.
2. APIs & Services > Library > "Google Ads API" > Enable. This grants **Test** access automatically.
3. Open the Google Ads API Overview page and confirm the access level. Apply for **Explorer** there if real accounts are needed.
4. OAuth consent screen > Get started: app name, support email, audience.
   - Internal = Workspace users only. External apps start in **Testing**, where only listed test users can authorize.
   - Add the people who will click "Sign in with Google" under Test users.
5. Credentials > Create credentials > OAuth client ID > **Web application**. Paste n8n's redirect URL into Authorized redirect URIs.
6. In n8n, paste Client ID and Secret into the credential, click **Sign in with Google**, and sign in as a Google user who has access to the Ads account (ideally the manager account's user).

## 3. n8n credential

- Display name: **Google Ads OAuth2 API**; type id `googleAdsOAuth2Api`. It is the only Google Ads credential type. Service accounts are listed as not supported for Google Ads.
- Typed by the user: Client ID, Client Secret, Developer Token (required field; legacy value or placeholder - placeholder is unverified).
- Filled automatically: scope `https://www.googleapis.com/auth/adwords`, auth URL `https://accounts.google.com/o/oauth2/v2/auth`, token URL `https://oauth2.googleapis.com/token`, `access_type=offline&prompt=consent` (this is what yields a refresh token).
- The credential itself injects **no headers** other than the bearer token. In the built-in node, `developer-token` and `login-customer-id` are added by the node, not the credential. In the HTTP Request node, add `login-customer-id` by hand.
- Token refresh is automatic (n8n refreshes on a 401 and retries - unverified in source). Access tokens last about an hour.

## 4. OAuth redirect URL

- Self-hosted: `<n8n base URL>/rest/oauth2-credential/callback`, e.g. `http://localhost:5678/rest/oauth2-credential/callback`. It must match exactly, including protocol and port.
- Behind a reverse proxy: set `WEBHOOK_URL` / `N8N_EDITOR_BASE_URL` so n8n displays the public URL (unverified).
- n8n Cloud: copy whatever the credential dialog shows. Community reports mention `https://oauth.n8n.cloud/oauth2/callback`; if `redirect_uri_mismatch` appears, register both that and the instance's own callback URL (unverified).

## 5. The 7-day token expiry

With an **External** consent screen in **Testing** status, consent and refresh tokens expire after seven days. The symptom is `invalid_grant` "Token has been expired or revoked". Fixes:
- Set publishing status to **In production** and reconnect the credential (unverified apps show a warning screen at sign-in), or
- Use an Internal app if everyone is in one Workspace, or
- Accept reconnecting weekly during the demo, or
- Use the service-account alternative below.

Whether the `adwords` scope requires Google's app verification for production is not verified.

## 6. Access levels and quotas

| Level | Accounts | Daily operations | How to get it |
|---|---|---|---|
| Test | Test accounts only | 15,000 | Automatic on enabling the API |
| Explorer | Test + production | 2,880 production / 15,000 test | Apply on the Overview page; mostly automated review. No account creation, user management, billing, or planning services such as KeywordPlanIdeaService |
| Basic | Test + production | 15,000 combined | Apply once at Explorer; brand verification required |
| Standard | Test + production | Unlimited (rate limits still apply) | Apply once at Basic; manual audit, about 10 business days |

Counting: each search/searchStream call = 1 operation; each operation inside a mutate = 1; failed requests that return a GoogleAdsFailure also count. Follow-up pages fetched with a valid `pageToken` do not count. Max 10,000 operations per mutate request.

## 7. Test accounts

1. Create a **test manager account** using a Google account not linked to a production manager account. Confirm the red "Test account" label.
2. Inside it, Accounts > Create new account. Client accounts created there are test accounts automatically.
3. Create test campaigns, ad groups and keywords.
4. Use the client account ID as the customer ID and the test manager ID as `login-customer-id`.

Limits: ads never serve, so impressions/clicks/cost/conversions are empty; no bid simulations, conversion uploads or billing; up to 50 test accounts per test manager hierarchy. Detect with `SELECT customer.test_account FROM customer`.

## 8. Service-account alternative (untested)

Google Ads API supports service accounts: create one with a JSON key, then add its email in Google Ads under Admin > Access and security > Users with a real access level. In n8n the Google Ads credential does not support this, but the generic **Google Service Account API** credential (`googleApi`) has a "Set up for use in HTTP Request node" toggle and a scope field; with scope `https://www.googleapis.com/auth/adwords` it adds a bearer token to HTTP Request calls. This has no 7-day expiry, which suits an unattended demo. Each part is documented, but the combination has not been tested end to end.

## 9. API versions

- Current: **v26** (released 2026-10-14; sunset November 2027). Still live: v23 (Feb 2027), v24 (May/June 2027), v25 (Aug 2027). v27 is due January 2027.
- Cadence: a major version roughly every three months, each living about twelve months. Calls to a major version are served by its latest minor.
- Check https://developers.google.com/google-ads/api/docs/sunset-dates before pinning a new version.
