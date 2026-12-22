# Client Authentication and Authorization API

These narrowly scoped Route Handlers expose the verified client authentication
and authorization services. All responses use `Cache-Control: no-store` and
`Referrer-Policy: no-referrer`. Sensitive values (invitation tokens, OTPs,
challenge identifiers, session tokens) are accepted only in JSON request bodies
or HttpOnly cookies; they are never accepted through URL query parameters and
are never returned in JSON. Every endpoint rejects non-empty query strings with
`400`.

All mutation endpoints require same-origin (`Origin` matching the configured
application origin and not a cross-site fetch), bounded JSON bodies
(`application/json`, default 8 KB limit), and strict schemas that reject unknown
fields. Mutation endpoints are listed below; `GET` endpoints are read-only and
require a persisted verified `CLIENT` session.

## Endpoint contracts

| Method and path | Request fields | Response fields | Authentication | Error statuses |
| --- | --- | --- | --- | --- |
| `POST /api/client/invitations/challenge` | `email` (normalized email), `invitationToken` (43-character base64url token) | `{ "challengeId": "<opaque UUID>" }` | None. Same-origin required. | `400` invalid JSON/body/query; `403` cross-origin; `405` method not allowed; `429` email/IP rate limit or 60-second resend cooldown (`Retry-After: 60`); `503` temporary/config failure. |
| `POST /api/client/invitations/accept` | `invitationToken`, `email`, `challengeId` (opaque identifier from issuance), `otp` (6 digits), `termsVersion` (exact current version), `termsAccepted` (`true`) | `{ "success": true }` plus `Set-Cookie` (HttpOnly session cookie) only after the acceptance transaction commits and the cookie is written | None, but an active conflicting session is refused without replacement; explicit logout is required before switching identity or capability. Same-origin required. | `400` invalid input, expired/cancelled/superseded/exhausted challenge, incorrect/expired OTP or generic acceptance failure; `403` cross-origin or conflicting existing session (`Sign out before signing in with a different account or capability.`); `405` method not allowed; `429` verification rate limit (`Retry-After: 60`); `503` temporary/config failure or post-commit cookie failure (no cookie forwarded). |
| `POST /api/client/returning-login/challenge` | `email` (normalized email). Reusing the endpoint after the cooldown performs a resend. | `{ "challengeId": "<opaque UUID>" }` | None. Same-origin required. | Same as invitation challenge. |
| `POST /api/client/returning-login/authenticate` | `email`, `challengeId`, `otp` (6 digits) | `{ "success": true }` plus `Set-Cookie` (HttpOnly session cookie) only after the authentication transaction commits and the cookie is written | None, with the same conflicting-session refusal as invitation acceptance. Same-origin required. | `400` invalid input/challenge/OTP or unknown/ineligible identity (generic `Unable to sign in.`); `403` cross-origin or conflicting existing session (`Sign out before signing in with a different account or capability.`); `405` method not allowed; `429` verification rate limit (`Retry-After: 60`); `503` temporary/config failure or post-commit cookie failure (no cookie forwarded). |
| `GET /api/client/session` | None | `{ "user": { "id", "email" }, "session": { "capability": "CLIENT", "expiresAt" } }` (`expiresAt` ISO-8601) | Persisted verified `CLIENT` session with an independently authorized active relationship. Available before current Terms acceptance. | `400` query; `401` missing/expired/revoked session; `403` non-`CLIENT` capability, unverified identity or no active relationship; `405` method not allowed; `503` temporary/config failure. |
| `GET /api/client/relationships` | None | `{ "relationships": [{ "relationshipId", "businessId", "businessName", "customerId", "customerName", "authorizedAt" }] }` (`authorizedAt` ISO-8601) | Persisted verified `CLIENT` session, current client Terms acceptance and active relationship eligibility revalidated against the database. | `400` query; `401` missing/expired/revoked session; `403` non-`CLIENT` capability, unverified identity, no active relationship or current Terms not accepted; `405` method not allowed; `503` temporary/config failure. Revoked relationships are omitted. |
| `GET /api/client/terms` | None | `{ "version", "title", "notice", "sections": [{ "heading", "paragraphs": [] }], "accepted", "acceptedAt" }` (`acceptedAt` ISO-8601 or `null`) | Persisted verified `CLIENT` session with an independently authorized active relationship. Deliberately available before current Terms acceptance. | `400` query; `401` missing/expired/revoked session; `403` non-`CLIENT` capability, unverified identity or no active relationship; `405` method not allowed; `503` temporary/config failure. |
| `POST /api/client/terms` | `termsVersion` (exact current version), `termsAccepted` (`true`) | `{ "termsVersion", "acceptedAt" }` (`acceptedAt` ISO-8601; repeated/concurrent acceptance is idempotent and preserves the original timestamp) | Persisted verified `CLIENT` session with an independently authorized active relationship. Current Terms acceptance is not required beforehand. Same-origin required. | `400` invalid JSON/body/query/version; `401` missing/expired/revoked session; `403` cross-origin, non-`CLIENT` capability, unverified identity or no active relationship; `405` method not allowed; `503` temporary/config failure. |

## Challenge identifier and non-enumeration

Invitation and returning-login issuance always return `200` with exactly one
JSON field, an opaque UUID `challengeId`. Eligible requests return the identifier
of the committed pending challenge; ineligible or conflicting requests receive a
fresh random decoy UUID. Status, headers, body shape, and email side effects do
not distinguish eligibility, identity, invitation existence, or relationship
existence. Verification requires the exact `challengeId` in the JSON body and
binds it to purpose, email, invitation or identity evidence; it never looks up
by email alone and never selects the latest challenge.

Each issuance call consumes the existing persistent email/IP rate limits and
60-second resend cooldown, including requests for ineligible identities. The
same endpoint performs resend after the cooldown; a new successful challenge
supersedes the previous pending challenge. Challenges expire after five minutes,
allow three incorrect OTP attempts, and are single-use.

## Session and cookie handling

Custom Better Auth operations are invoked only through the explicit
server-side wrappers in `src/modules/client-auth/operations.ts`. Internal plugin
operations remain pathless/server-only and unreachable through
`/api/auth/*`; only the existing allowlisted Better Auth HTTP operations remain
public. `POST /api/auth/sign-out` remains the logout endpoint and revokes the
current `CLIENT` session.

Session cookies are forwarded only after the Better Auth operation reports
success, which occurs only after the underlying transaction has committed and
the session cookie has been written. Failed operations, rate limits, validation
failures, conflicting sessions, and post-commit cookie failures never forward a
session cookie. Session tokens never appear in JSON bodies, URLs, redirects,
logs, or error details. Sessions retain the fixed seven-day absolute lifetime,
disabled refresh, HttpOnly/SameSite=Lax cookie attributes, and HTTPS-only
`Secure` behavior from the existing Better Auth configuration. JSON responses
only include the allowlisted fields documented above.

## Session-switching policy

An active browser session never silently changes identity or capability.
Explicit logout through `POST /api/auth/sign-out` is required before:

- switching between `TAILOR` and `CLIENT` capability, including for the same
  email address in either direction;
- authenticating as a different identity, including between two different
  `CLIENT` or `TAILOR` identities.

Same-identity authentication that keeps the same verified capability remains
allowed. When no active session exists — including when the previous session
is missing, expired, revoked, or has an invalid identifier — normal
authentication proceeds unchanged. The existing seven-day absolute session
lifetime and disabled refresh behavior are unaffected.

The policy is enforced server-side before a new session is created or client
authentication work begins:

- Better Auth `POST /api/auth/sign-in/email` refuses an active conflicting
  session before credential verification or session creation, after the
  existing per-email login rate-limit consumption.
- Client invitation acceptance and returning-client authentication enforce the
  same check at the HTTP boundary and inside the server-only plugin operations,
  before challenge verification, invitation acceptance, OTP consumption, or
  session creation.

Rejected requests return `403` with the sanitized message
`Sign out before signing in with a different account or capability.` and never
forward a replacement cookie, create a session, consume a valid OTP or challenge
attempt, or partially accept an invitation. The existing session remains
active until the user explicitly signs out.
