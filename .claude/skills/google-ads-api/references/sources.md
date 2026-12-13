# Sources and verification status

Researched 2026-11-17. Re-read the relevant page when a fact here is in doubt.

## Google
- Version sunset dates: https://developers.google.com/google-ads/api/docs/sunset-dates
- Access levels: https://developers.google.com/google-ads/api/docs/api-policy/access-levels
- Developer token sunset: https://developers.google.com/google-ads/api/docs/api-policy/developer-token
- Deprecations: https://developers.google.com/google-ads/api/docs/deprecations
- Onboarding change blog post (2026-09-10): https://developers.google.com/ads/blog/posts/2026/09/new-onboarding-experience-for-google-ads-api
- Quotas: https://developers.google.com/google-ads/api/docs/best-practices/quotas
- REST auth headers: https://developers.google.com/google-ads/api/rest/auth
- Call structure: https://developers.google.com/google-ads/api/docs/concepts/call-structure
- REST examples: https://developers.google.com/google-ads/api/rest/examples
- REST search / searchStream: https://developers.google.com/google-ads/api/rest/common/search
- REST mutate: https://developers.google.com/google-ads/api/rest/common/mutate
- JSON mappings: https://developers.google.com/google-ads/api/rest/design/json-mappings
- search_term_view fields: https://developers.google.com/google-ads/api/fields/v26/search_term_view
- Error handling: https://developers.google.com/google-ads/api/docs/get-started/handle-errors
- Partial failures: https://developers.google.com/google-ads/api/docs/best-practices/partial-failures
- Common errors: https://developers.google.com/google-ads/api/docs/best-practices/common-errors
- Test accounts: https://developers.google.com/google-ads/api/docs/best-practices/test-accounts
- Service accounts: https://developers.google.com/google-ads/api/docs/oauth/service-accounts
- Cloud project setup: https://developers.google.com/google-ads/api/docs/oauth/cloud-project

## n8n
- Google credentials overview: https://docs.n8n.io/integrations/builtin/credentials/google/
- OAuth single-service setup: https://docs.n8n.io/integrations/builtin/credentials/google/oauth-single-service/
- Service account credential: https://docs.n8n.io/integrations/builtin/credentials/google/service-account/
- Google Ads node: https://docs.n8n.io/integrations/builtin/app-nodes/n8n-nodes-base.googleads/
- Credential source: https://github.com/n8n-io/n8n/blob/master/packages/nodes-base/credentials/GoogleAdsOAuth2Api.credentials.ts
- Node source: https://github.com/n8n-io/n8n/blob/master/packages/nodes-base/nodes/Google/Ads/GoogleAds.node.ts
- v21 to v25 bump: https://github.com/n8n-io/n8n/pull/36255

## Not verified - test before relying on
- A placeholder value in n8n's required Developer Token field works.
- n8n Cloud redirect URL and whether Managed OAuth covers Google Ads.
- Whether the `adwords` scope needs Google app verification to publish.
- camelCase vs snake_case in `updateMask` for multi-word fields.
- int64 fields returned as strings; exact success-response shape of mutates.
- How the HTTP Request node splits a top-level array response into items.
- n8n's refresh-on-401 behaviour.
- The service-account credential working end to end with Google Ads.
- Exact labels in the HTTP Request node UI (pagination, response options).
