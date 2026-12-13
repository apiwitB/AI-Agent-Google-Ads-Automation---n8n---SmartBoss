# Errors

## Shape

```json
{"error": {"code": 400, "message": "Request contains an invalid argument.", "status": "INVALID_ARGUMENT",
  "details": [{"@type": "type.googleapis.com/google.ads.googleads.v26.errors.GoogleAdsFailure",
    "errors": [{"errorCode": {"requestError": "REQUIRED_FIELD_MISSING"},
                "message": "Required field is missing",
                "location": {"fieldPathElements": [{"fieldName": "operations", "index": 0}, {"fieldName": "update"}]}}],
    "requestId": "abc123"}]}}
```

- `errorCode` is a one-key object: `{<category>: <ENUM>}`.
- `requestId` is inside the failure detail and also in the `request-id` response header. Log it; Google support asks for it.
- The outer `{"error": ...}` wrapper and HTTP status are as commonly observed, not confirmed on the docs page.
- OAuth errors (`invalid_grant`) come from Google's token endpoint, not the Ads API, so they have a different shape: `{"error": "invalid_grant", "error_description": "..."}`.

Extracting in an n8n Code node:
```js
const e = $json.error ?? $json;
const f = (e.details ?? []).find(d => (d['@type'] ?? '').includes('GoogleAdsFailure'));
const first = f?.errors?.[0];
return [{ json: {
  code: first ? Object.values(first.errorCode)[0] : (e.status ?? e.error ?? 'UNKNOWN'),
  category: first ? Object.keys(first.errorCode)[0] : null,
  message: first?.message ?? e.message ?? e.error_description,
  request_id: f?.requestId ?? null,
}}];
```

## Lookup table

| Error | Cause | Fix |
|---|---|---|
| `USER_PERMISSION_DENIED` | Access is through a manager account but `login-customer-id` is missing or wrong, or the OAuth user lacks access | Set `login-customer-id` to the manager ID, digits only |
| `NOT_ADS_USER` | The Google user who authorized has no Google Ads account | Reconnect as a user with Ads access, or add that email under Access and security |
| `CUSTOMER_NOT_ENABLED` | Account signup unfinished, or account deactivated | Finish signup or reactivate in the UI |
| `CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION` | Test-level Cloud project calling a production account (v25+) | Use a test account or apply for Explorer |
| `ACTION_NOT_PERMITTED` | Same situation on versions before v25 | Same |
| `DEVELOPER_TOKEN_NOT_APPROVED` | Pre-sunset equivalent of the above; not expected after 2026-09-09 (unverified) | Same |
| `AUTHORIZATION_ERROR` after upgrading access | Known Google issue for projects upgraded after 9 September 2026 | Wait / contact Google support with the request ID |
| `OAUTH_TOKEN_INVALID` | Wrong or expired bearer token | Reconnect the credential |
| `invalid_grant` "Token has been expired or revoked" | Consent screen is External + Testing (7-day expiry), or access was revoked | Publish the app to "In production", then reconnect |
| `ACCESS_TOKEN_SCOPE_INSUFFICIENT` | Token lacks the adwords scope | Reconnect with the default scope |
| `CLIENT_CUSTOMER_ID_INVALID` | ID contains dashes or non-digits | Strip dashes |
| `CUSTOMER_NOT_FOUND` | Account was just created | Wait about 5 minutes and retry |
| `RESOURCE_NOT_FOUND` | Wrong resource name in a mutate | Query the resource name first |
| `RESOURCE_EXHAUSTED` (HTTP 429) | Daily operation quota or rate limit hit | Back off; fewer, larger requests; higher access level |
| `TOO_MANY_MUTATE_OPERATIONS` | More than 10,000 operations in one request | Split |
| `INTERNAL_ERROR`, `TRANSIENT_ERROR`, `DEADLINE_EXCEEDED` | Server side | Retry with exponential backoff |
| `redirect_uri_mismatch` (at sign-in) | Redirect URI in Cloud Console differs from the one n8n shows | Copy it exactly from the credential dialog |

## Retry policy for this project

- Retry automatically: 429, `INTERNAL_ERROR`, `TRANSIENT_ERROR`, `DEADLINE_EXCEEDED`.
- Do not retry: authorization, authentication and validation errors. These need a human or a fixed request, and retrying burns quota because failed requests still count.
- A mutate that fails after approval sets the proposal to `failed` with the error code and request ID, and the user is told in chat. Never re-send it silently.
