# StitchTrack

One Next.js App Router application for a personal, non-commercial portfolio demonstration.
Use synthetic data and, when billing is implemented, Paystack **TEST** credentials only.
The landing page, database foundation, deployment baseline, and tailor authentication
implementation are present. The developer confirmed Task 04 is deployed through ea269e5
and the foundation/authentication integration tests passed. Task 05 business setup is
implemented but only partially verified until its developer-controlled checks below pass.
Billing, webhooks, and reminders are not implemented.

## Local development

Use Node.js 24 LTS (24.12 or newer), npm, and the Linux Node installation in WSL:

```sh
cd /home/bmalik/StitchTrack
nvm use
npm ci
npm run dev
```

Open http://localhost:3000. Keep the existing private `.env`, `DATABASE_URL`, and
`TEST_DATABASE_URL` unchanged. If starting a fresh checkout, copy `.env.example` to
`.env` once and configure new local databases using [Database Foundation](docs/database-foundation.md).
There is only one local environment file. Do not download Vercel environment files
into this checkout or copy hosted credentials over local database settings.

## Verification

```sh
npm run db:validate
npm run db:migration:check
npm run lint
npm run typecheck
npm run build
npm test
npm run test:e2e
```

`npm run check` runs the same sequence. Prisma validation, generation, and the
migration comparisons are offline. Default tests never query a database;
`npm run test:db` is a separate, guarded, explicitly authorized writing test.
Builds regenerate Prisma Client and download DM Sans. No install/build command
applies migrations. Commit `package-lock.json` and use `npm ci`.

The smoke tests start the production application; build first and leave port 3000
free. If that port is occupied, `PORT=3001 npm test` runs smoke tests on 3001 without
changing local development. Playwright uses desktop/mobile Chromium and port 3000;
install its browser with `npx playwright install chromium --only-shell` and, on Linux
if needed, `npx playwright install-deps chromium`.

`GET /api/health` is a dynamic Node.js Route Handler returning only
`{"status":"ok"}` with `Cache-Control: no-store`. It checks application liveness,
not database readiness. It never contacts a database or exposes secrets, hostnames,
versions, or exception details.

## Deployment baseline: Vercel Hobby and Neon Free

These are developer-controlled steps. Creating resources, changing dashboard settings,
applying migrations, and deploying require authorization; none is performed by the
repository's checks. This baseline does not establish production readiness.

### 1. Create an independent Neon database

1. In the Neon console, create a **new Free project** for this demonstration, for
   example `stitchtrack-portfolio-staging`. Do not connect an existing/previous
   StitchTrack project or branch. Choose a region close to the Vercel function region.
2. Within this new project, select its staging branch (the initial branch may be
   renamed `staging`). Create the database **`stitchtrack_staging`** and use a new
   role/password belonging only to this project. Never import real customer data.
3. In **Connect**, select that branch, database, and role. Copy both the connection
   string with **Connection pooling enabled** and the direct string with it disabled.
   The pooled hostname contains `-pooler`; the direct hostname does not.
4. Use `sslmode=verify-full` in both URLs. Keep an optional `channel_binding=require`
   and `schema=public`; remove other connection options. URL-encode special password
   characters. Keep these stored URLs in this form: the native Prisma engine URL
   is derived in memory after target validation, as described below.
5. Record the exact direct endpoint hostname as `STAGING_DATABASE_HOST`. Verify in
   the console that it belongs to the **new** project before approving it. The guard
   checks the hostname, database name, TLS, URL options, and paired endpoints; it
   cannot prove account ownership or the history of an operator-selected project.

The application uses Neon's PgBouncer endpoint through `@prisma/adapter-pg` and `pg`.
The Prisma CLI uses the direct endpoint for migration/session compatibility. No
Neon-specific adapter or separate backend is needed for Node.js TCP connections.
See [Neon pooling](https://neon.com/docs/connect/connection-pooling) and
[Prisma configuration](https://www.prisma.io/docs/orm/reference/prisma-config-reference).

### 2. Configure Vercel before the first deployment

1. Publish this project to your own Git repository, excluding `.env`, generated
   files, and `.vercel`. In your personal Vercel Hobby account, import that repository
   as a **new project**. Do not reuse the previous StitchTrack Vercel project.
2. Select **Next.js**, repository root `.`, **Node.js 24.x**, and the standard Next.js
   output directory. `vercel.json` specifies install `npm ci` and build `npm run build`.
   Keep development `npm run dev`. Use the built-in Node.js/Fluid Compute runtime;
   do not select Edge. Select the function region closest to the Neon region in
   project settings. Managed HTTPS is supplied by Vercel.
3. In **Settings > Environment Variables**, add the following to **Production only**
   for this dedicated portfolio project. Vercel calls the stable deployment environment
   Production; its data here is still staging/synthetic, not a commercial production DB.

| Variable | Hosted value | Local value |
| --- | --- | --- |
| `DATABASE_URL` | New Neon **pooled** URL, database `stitchtrack_staging` | Existing local development URL |
| `DATABASE_URL_UNPOOLED` | Matching Neon **direct** URL | Unset |
| `STAGING_DATABASE_HOST` | Exact direct Neon hostname, no protocol/path/port | Unset |
| `TEST_DATABASE_URL` | **Do not set** | Existing isolated local test URL |
| `VERCEL` | Vercel-provided `1`; ensure system environment variables are exposed | Unset |
| `STITCHTRACK_DB_IPV4` | Leave unset by default; not required by this Vercel baseline | Optional shell-scoped `1` for affected network environments |

All database variables are server-only; never use a `NEXT_PUBLIC_` prefix. Task 04 also
requires the authentication and SMTP variables below. Cloudinary, Paystack, and cron
secrets remain outside this task; use only Paystack test keys when billing is implemented.
Do not manually set `NODE_ENV`. Configure secrets before deploying and redeploy after
any change. Environment variable edits do not update already deployed functions.

4. Disable automatic deployments for unapproved branches in Git settings. Do not
   attach Production database secrets to Preview or Development. If previews are
   later needed, provision an independent synthetic-only Neon branch/database and
   scoped credentials/host setting after approval. A Vercel build without its required
   staging settings intentionally fails closed during Prisma generation.
5. Review and apply the prepared migration using the next section, then deploy the
   approved commit from Vercel. Git pushes to the configured deployment branch can
   trigger deployments; treat those pushes as deployment actions.

Node.js 24 is [supported by Vercel](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions).
Prisma 7.10.1, its generated TypeScript client, and `pg` use Node.js, not Edge.
`postinstall` and `build` regenerate the client, including on cached deployments.
The shared lazy pool uses at most three connections per warm instance, a 5-second
idle timeout and a 10-second connection timeout. Vercel's pinned `@vercel/functions`
helper attaches pool cleanup before suspension; local development does not use that
hook. See [Vercel pool guidance](https://vercel.com/kb/guide/connection-pooling-with-functions)
and [Prisma Vercel deployment](https://www.prisma.io/docs/orm/v7/prisma-client/deployment/serverless/deploy-to-vercel).

### PostgreSQL connectivity configuration

The shared pool configuration keeps the application's pooled URL at
`sslmode=verify-full`. The original Neon hostname remains the TLS server name;
certificate and hostname verification are not disabled. Both the application and
`db:check:staging` use this configuration. Their connection limits remain three
and one respectively, with a 10-second connection timeout; the application also
retains its 5-second idle timeout and Vercel pool cleanup.

For networks requiring explicit IPv4, opt in for the command only:

```sh
STITCHTRACK_DB_IPV4=1 npm run db:check:staging
# If the local application also needs the workaround:
STITCHTRACK_DB_IPV4=1 npm run dev
```

Only the exact value `1` enables the pg stream factory, which uses
`family: 4` and `autoSelectFamily: false` at socket connection time. It still
resolves the hostname; no IP address is stored. Top-level pg pool family options
are insufficient in pg 8.16.3. Leave the flag unset on Vercel unless separately
needed and approved. No global Node, OS, DNS, WSL, or certificate-store changes are
made. Default local development and test database URLs remain unchanged.

The pg pools set `enableChannelBinding: true` to negotiate SCRAM-SHA-256-PLUS when
offered. This is **not strict channel-binding enforcement** in pinned pg 8.16.3;
the URL's `channel_binding=require` does not by itself enforce it in pg. See
[node-postgres SSL/channel binding](https://node-postgres.com/features/ssl).

Prisma migrations use a separate native engine. After validating both original
staging URLs, `getPrismaDatabaseUrl` derives the direct URL in memory with:

```text
sslmode=require&sslaccept=strict&channel_binding=require&connect_timeout=30
```

This is the native engine's supported strict TLS configuration; it retains the
original host, credentials, database, and optional public schema. The engine does
not interpret `verify-full` like pg does. Neither stored URL nor the private
`.env` is rewritten. Do not manually add native-only options to the stored URLs;
the target validator rejects them. The pg IPv4 flag does not affect this native
engine. See the [pinned engine URL parser](https://github.com/prisma/prisma-engines/blob/d1b3f377ca835d73fd50954a5e22128b9ebdd6b8/quaint/src/connector/postgres/url.rs).

The developer's read-only diagnostic with corrected native settings connected
successfully and reported one pending migration in approximately 15.7 seconds.
The exact cause of the original P1001 has **not** been isolated: TLS settings,
timeout, and environment effects were not independently varied. This result did
not establish migration application or Vercel-to-Neon access. The developer subsequently
confirmed that the initial migration was applied, pooled connectivity was verified, and
the foundation was deployed. Vercel-to-Neon authentication runtime verification is still pending.

### 3. Apply staging migrations separately (authorization required)

Run from this checkout in a trusted **Bash/WSL terminal** after reviewing the SQL in
`prisma/migrations/`. The subshell prompts keep secrets out of shell history and
restore the original environment afterward. Do not paste credentials into commands,
chat, screenshots, or logs. Do not enable shell tracing (`set -x`).

```bash
(
  read -r -p 'Approved NEW direct Neon hostname: ' STAGING_DATABASE_HOST
  read -r -s -p 'New staging POOLED URL: ' DATABASE_URL; printf '\n'
  read -r -s -p 'New staging DIRECT URL: ' DATABASE_URL_UNPOOLED; printf '\n'
  export STAGING_DATABASE_HOST DATABASE_URL DATABASE_URL_UNPOOLED

  # Offline validation; no database connection.
  npm run db:validate || exit

  # AUTHORIZED DATABASE WRITE: apply only reviewed, committed migrations.
  npm run db:migrate:staging -- --allow-write --host "$STAGING_DATABASE_HOST" || exit

  # AUTHORIZED HOSTED READ: Prisma connects through the pooler and checks the
  # actual database identity and presence of the Business table; no data writes.
  STITCHTRACK_DB_IPV4=1 npm run db:check:staging
)
```

The staging migration command fails before invoking Prisma unless both URLs pass
validation and `--allow-write --host` matches the approved new host. Prisma 7 reads
the derived direct URL from `prisma.config.ts`; no `directUrl` field is added to the schema.
The verification command above opts into IPv4 for the affected local network only.
On a network that does not need it, omit `STITCHTRACK_DB_IPV4=1`.
A local command without staging settings continues using its existing local URL.
Never use `db:migrate:dev`, `db:migrate:test`, `migrate dev`, or `db push` for staging.
Migrations are intentionally excluded from Vercel install/build hooks. A failed
migration requires developer review; do not reset the database or regenerate the
initial migration to bypass a failure. Failures report only allowlisted Prisma codes
and fixed categories (for example, `connection`, `tls`, `failed_migrations`, or
`configuration`); unknown errors are labeled `unclassified_failure`. Raw provider
diagnostics, URLs, migration names, and credentials are not printed. Review migration
records in the Neon console privately if more context is needed. A failure report
does not prove whether a migration partially applied: review its state before retrying.

### 4. Verify the hosted deployment (pending)

After the authorized deploy, replace the example hostname with the Vercel project domain:

```sh
curl --fail --show-error --include https://YOUR-PROJECT.vercel.app/api/health
curl --fail --show-error --output /dev/null https://YOUR-PROJECT.vercel.app/
```

Expect health HTTP 200, JSON `{"status":"ok"}`, and `Cache-Control: no-store`. Open
`/` on mobile and desktop and check keyboard navigation. Check Vercel build/function
logs without logging secrets. If Deployment Protection intercepts these checks,
use authorized access; do not mistake a login page for a passing health response.
Run the read-only `db:check:staging` command in the scoped shell above to verify the
hosted pooler. This checks access from the developer machine, **not from Vercel**.
Actual Vercel-to-Neon connectivity remains pending until a database-backed feature
or an authorized temporary private diagnostic is exercised on the deployed runtime.
The public health endpoint deliberately makes no database-readiness claim.

### Future webhooks and reminders

- **Paystack:** the later billing task will implement `POST /api/webhooks/paystack`
  in this same Next.js application. Register its stable managed HTTPS URL in the
  Paystack **test-mode** dashboard only after that task is implemented. Ensure
  Deployment Protection does not prevent Paystack reaching this route. Verify
  `x-paystack-signature` as HMAC-SHA512 over the raw body with the server test secret,
  then process or durably record events idempotently before acknowledging them.
  Handle duplicate/out-of-order delivery and verify transaction/environment/business
  attribution before granting access. Do not rely on work continuing after a response.
  See [Paystack webhooks](https://paystack.com/docs/payments/webhooks/).
- **Reminders:** the future scheduler will call a protected Node.js application
  endpoint with a server secret (`CRON_SECRET` when using Vercel Cron). It will claim
  bounded PostgreSQL-backed work, recheck approved dates/timezones and eligibility,
  record attempts, and retry safely. No endpoint, worker, or cron schedule exists yet.
  [Vercel Hobby Cron](https://vercel.com/docs/cron-jobs/usage-and-pricing) runs at most
  once daily per job with hour-level precision; it cannot satisfy precise 9 AM
  business-timezone reminders and timely retries. Before the reminder task, approve
  suitable scheduling/hosting or explicitly revise demo requirements. This is an
  unresolved PRD limitation, not an implemented substitute. Do not add cron entries
  or another scheduler to work around it in this task.

[Vercel Hobby](https://vercel.com/docs/plans/hobby) is for personal, non-commercial
use. Free service quotas, cold starts, Neon suspension, and recovery/retention limits
must be reviewed before broader use. Production backup/restore, operational monitoring,
real-user policies, and provider verification remain separate launch requirements.

## Project layout and status

- `src/app/`: landing, authentication views, protected workspace and API Route Handlers.
- `src/lib/`: lazy database access and local/staging target validation.
- `src/styles/`: preserved Tailored Wine design tokens and global styles.
- `prisma/`: identity/business schema and developer-controlled migration files.
- `scripts/`: offline checks and explicitly separated database operations.
- `tests/`: Node.js unit/HTTP tests, guarded database tests, and Playwright.
- `docs/`: approved planning documents and database setup instructions.

Task 03 is prepared and locally verifiable; managed HTTPS, actual deployed Prisma
bundling/runtime behavior, hosted database access, and Vercel-to-Neon connectivity
must not be marked verified until developer-controlled deployment checks succeed.
Follow `AGENTS.md`. The previous StitchTrack project remains untouched.

## Task 04: tailor authentication

Routes share one persistent layout at /auth/[view]: login, signup, verify-email,
forgot-password, reset-password, terms, and privacy. /auth redirects to login;
unknown views return 404. Task 05 replaces the temporary /workspace authentication
checkpoint with business-aware routing. Name editing, verified email status, password
recovery, and current-session logout remain available at /workspace/account.

### Configuration and email delivery (developer controlled)

Add the following to the existing private .env yourself; do not create another local
environment file. Add hosted equivalents in the dedicated Vercel project's Production
scope. Never expose them through NEXT_PUBLIC_ or commit them.

| Variable | Local | Vercel |
| --- | --- | --- |
| BETTER_AUTH_URL | http://localhost:3000 | Stable HTTPS application origin, without a path |
| BETTER_AUTH_SECRET | Independently generated random secret, at least 32 characters | A different random secret, at least 32 characters |
| SMTP_HOST | smtp.gmail.com | smtp.gmail.com |
| SMTP_PORT | 465 | 465 |
| SMTP_SECURE | true | true |
| SMTP_USER | Gmail mailbox you control | Approved demonstration sender mailbox |
| SMTP_APP_PASSWORD | Gmail App Password | Sender's Gmail App Password |
| SMTP_FROM | StitchTrack followed by your actual sender address in angle brackets | Same approved sender identity |

Generate a secret privately, for example with openssl rand -base64 48; do not paste
its output into shared logs or chat. Keep it stable across application instances.
Secret rotation invalidates signed cookies and outstanding OTPs.

For Gmail, enable Google 2-Step Verification, create an App Password under the Google
account's Security settings, and use that password instead of the account login password.
If App Passwords are unavailable under the account's policy, resolve that with the account
owner; do not disable TLS or weaken account security. Use the authenticated mailbox as the
sender unless an alias is approved by Gmail. See [Google App Passwords](https://support.google.com/accounts/answer/185833)
and [Nodemailer's Gmail guidance](https://nodemailer.com/guides/using-gmail).

The transport uses implicit TLS on 465 with certificate verification enabled. Templates
support verification and recovery. Next.js after() schedules delivery after the request and
outside database transactions. Failure logs contain only auth_email_delivery_failed;
they never include SMTP exceptions, recipients, codes, or tokens. Generic responses do
not reveal whether an email/account exists or whether delivery succeeded. An unverified
account can request a new code after the cooldown. Real sending requires developer
authorization; automated tests always inject or preload mocked SMTP.

### Authentication behavior and security

Better Auth 1.7.28 owns credentials, sessions, verification, reset-token consumption,
and database-backed IP limiting. Its Prisma adapter has transactions enabled.
@node-rs/argon2 2.2.2 hashes passwords with Argon2id v1.3, 65536 KiB memory, three passes,
one lane, and independently generated salts. Passwords are 12-128 characters.

Email verification uses six-character numeric strings, including leading zeros, a
five-minute expiry, three invalid attempts, and atomic consumption. OTP values use
Better Auth's supported custom hash option with a secret-keyed HMAC; verification
identifiers, including reset tokens, are hashed using the supported storeIdentifier
option. A small conditional-update limiter adds per-email limits and a shared 60-second
signup/resend cooldown to the library's RateLimit table. Keys contain HMACs, not email
addresses. Database uniqueness and conditional increments protect concurrent requests.
The library prunes expired counters when rate-limit windows reset; no worker was added.

| Operation | Per email | Per trusted IP / 60 seconds |
| --- | --- | --- |
| Signup / verification resend | Shared 5 requests/hour and 1/60 seconds | 5 each |
| Verify email | 10 requests/5 minutes, plus 3 incorrect attempts per code | 10 |
| Login | 5 attempts/15 minutes | 10 |
| Request password recovery | 5/hour and 1/60 seconds | 5 |
| Reset password | Single-use token, 15-minute validity | 5 |
| Update name / logout | Requires the applicable session | 10 each |

These limits count requests, including failed requests. They are routine initial security
settings, not subscription or commercial policies. On Vercel only the provider-set
x-vercel-forwarded-for header is trusted. Local HTTP binds to localhost; local requests
share the loopback bucket, and client-supplied forwarding headers cannot evade it.
See [Vercel request headers](https://vercel.com/docs/headers/request-headers).

Sessions last exactly seven days, with refresh and cookie caching disabled. Cookies are
HttpOnly, SameSite=Lax, and Secure on HTTPS. Verification does not sign a user in.
Unverified users cannot establish sessions or access the protected checkpoint. Logout
revokes the current session; password reset consumes its token and updates the password
and revokes all sessions transactionally. Recovery messages are sent only to verified
accounts. Reset links put the token in the URL fragment, not a server-visible query/path;
the page removes the fragment after hydration and submits the token only in a POST body.
Refreshing after removal requires reopening the email link. Authentication pages use a
no-referrer policy. Passwords and OTPs never appear in URLs.

Only Task 04 endpoints are exposed. Requests require same-origin JSON, bounded bodies,
and server validation. Arbitrary redirects, client OTP sign-in, email changes, deletion,
and other out-of-scope Better Auth endpoints are not exposed. API responses omit session
tokens, raw user objects, and provider diagnostics. Account settings cannot rewrite Terms
evidence. Simulated Terms and Privacy pages are public; signup records the server's
version demo-2026-11-27 and acceptance timestamp. These policies are not approved for a
commercial launch. Use synthetic profile/business/customer data and an inbox you control.

### Sensitive form submission defect (confirmed and corrected)

Manual local testing on 2026-12-07 confirmed that submitting the login form before React
hydration caused the browser's default GET submission. The page reloaded, authentication
did not run, and the email and password appeared in the URL and the development server
access log. The shared forms had no `method` or `action` and relied only on the client
`onSubmit` handler. The same risk applied to signup, verification, code resend, password
recovery, password reset, account settings, business setup and business settings.

The correction declares `method="post"` on every sensitive form, keeps submit buttons
disabled until hydration, and retains explicit POST as the fallback if a native
submission still occurs. Unintended native POSTs cannot authenticate, change business
records, or place values in URLs: the same-origin JSON API remains the only
authentication and mutation path, and no form-encoded endpoint was added. Authentication
pages and the protected workspace show a concise `<noscript>` notice. Authentication
still requires JavaScript; this is fail-closed behavior, not no-JavaScript support.

Regression tests cover JavaScript disabled, blocked client bundles, delayed hydration
and pre-hydration submission by mouse and keyboard, rendered POST semantics, clean URLs
and access-log-facing request URLs, no pre-hydration API calls, normal hydrated JSON
submission, and existing client-navigation persistence. The guarded database browser
suite also contains prepared protected business and account form coverage; it was not
executed for this correction. The Task 04 deployment through `ea269e5` contains the
defective form and remains affected until a corrected commit is deployed.

**Credential rotation is required:** any real password, OTP, or personal value submitted
through the affected forms before this correction must be treated as exposed. Rotate the
password, revoke sessions where applicable, and clear browser history, terminal
scrollback, and development logs that contain the submission. Do not copy the value into
tickets, chat, issue reports, or shared logs.

Supported configuration was checked against the installed source and official docs:
[Email OTP](https://better-auth.com/docs/plugins/email-otp),
[email/password](https://better-auth.com/docs/authentication/email-password),
[sessions](https://better-auth.com/docs/concepts/session-management), and
[rate limits](https://better-auth.com/docs/concepts/rate-limit).

### Schema and migration steps (writes require authorization)

The new migration is prisma/migrations/20261128000000_tailor_authentication/migration.sql.
It adds nullable User.termsVersion and User.termsAcceptedAt and the RateLimit table.
Existing users are not assigned fabricated acceptance evidence and cannot establish
new tailor sessions without it. The initial migration is unchanged. The frozen Task 02
schema in prisma/baselines/task02.prisma allows both migration diffs to be verified
without a database. npm run db:migration:prepare now generates only the new Task 04 diff;
do not regenerate the applied initial migration.

After reviewing the SQL, with explicit permission to write to each local database:

~~~sh
npm run db:validate
npm run db:migration:check
npm run db:migrate:dev
npm run db:migrate:test -- --allow-write --database stitchtrack_mvp_test
~~~

Replace stitchtrack_mvp_test with the exact approved test database name from the existing
local configuration. The original role/isolation requirements in docs/database-foundation.md
still apply. Do not use migrate dev, db push, a reset, or the previous project's databases.

For Neon, use the existing **Apply staging migrations separately** subshell above with
the approved current endpoint and both strict-TLS URLs. Its write command is:

~~~sh
npm run db:migrate:staging -- --allow-write --host "$STAGING_DATABASE_HOST"
STITCHTRACK_DB_IPV4=1 npm run db:check:staging
~~~

The initial migration is already applied according to developer confirmation; review
and apply only pending committed migrations. Do not put hosted URLs into the local .env.

### Verification commands and boundaries

Offline checks, requiring no database or SMTP connection:

~~~sh
npm run db:validate
npm run db:migration:check
npm run lint
npm run typecheck
npm run build
npm test
npm run test:e2e
~~~

Unit tests run the actual Better Auth handlers against its memory adapter with mocked
email. They cover Terms, hashing, OTP policy, session/recovery behavior, rate limits, and
invalid requests. Browser tests cover desktop/mobile navigation, direct URLs, refresh,
layout persistence, loading/errors, and reset-fragment handling with intercepted requests.
They do not prove PostgreSQL transaction isolation, Gmail delivery, or hosted runtime access.

After applying migrations to the approved isolated test database, explicitly authorize:

~~~sh
npm run test:auth:db -- --allow-write --database stitchtrack_mvp_test
npm run test:auth:e2e -- --allow-write --database stitchtrack_mvp_test
~~~

Both refuse missing approval, hosted settings, mismatched database/role names, privileged
roles, or a test role with development-database CONNECT access. They verify the actual
server identity before fixture writes. Integration tests check concurrent initial limiter
inserts, OTP replay, reset-token consumption, committed persistence, and session revocation.
Run suites serially; cooldown counters remain until the library prunes expired rows.

The database browser launcher starts this same Next.js application on localhost:3000,
with process-only test URL/auth settings. Leave port 3000 free. A test-only Node preload
mocks Nodemailer; there is no public inbox/debug route or application mock switch. Synthetic
messages are encrypted in a temporary mailbox using a per-run key, read by the test runner,
and removed afterward. Browser traces/screenshots are disabled for this writing suite.
Only randomly identified synthetic users and their test businesses are cleaned up; no reset/truncate is used.
No private environment file is edited. The guarded browser suite requires Playwright's
Chromium installation and remains unverified until the developer runs it.

### Staging authentication acceptance (pending)

1. Authorize and apply the new migration; configure the auth/Gmail settings on the stable
   Vercel origin, then authorize deployment of the reviewed commit. Builds never migrate.
2. Explicitly authorize real demonstration email delivery. Register synthetic details with
   an inbox you control, accept the demo Terms, and confirm delivery of the six-digit code.
3. Verify the email and sign in. Reaching /workspace through the deployed app is the first
   Task 04 Vercel-to-Neon runtime connectivity check; health and the local pooler check are
   not substitutes. Confirm the Terms version/time privately in Neon without copying secrets.
4. Verify name updates, logout, and denied anonymous/unverified access. Use a second browser
   session, complete recovery, and confirm both old sessions are revoked and the reset link
   cannot be reused. Check cooldown/invalid-code states with synthetic accounts.
5. Confirm Secure/HttpOnly/SameSite cookie attributes, the seven-day server expiry, safe
   errors, and no secrets in logs. Do not enable request-body logging or capture reset links.

The developer confirmed the foundation and guarded authentication integration tests passed
and Task 04 was deployed through ea269e5. Do not infer Gmail delivery, browser acceptance,
or Vercel-to-Neon runtime success from deployment alone; retain any unverified checks above.

## Task 05: business setup and authorization (partially verified)

Approved V1 decision: one tailor account can own at most one business; every business
has exactly one primary owner. Business selection and switching are outside V1.
Business creation requires a verified, unexpired Better Auth session. The server derives
ownership from that session and checks it for every read and update. No subscription
state is required for these setup/account routes, and no paid features are enabled.

- /workspace redirects to /workspace/setup until the account owns a business, then
  displays its dashboard shell. Returning to setup redirects existing owners back.
- /workspace/business edits the name, contact email, optional phone and timezone.
  Africa/Lagos is the creation default; an explicit timezone must be valid.
- /workspace/account preserves name editing, password recovery and logout.
- /workspace/subscription is a permitted information/entry page, before and after
  setup. It cannot activate subscriptions or collect payments.

Business logo upload/editing is explicitly deferred to Task 09, pending approval of
secure Cloudinary logo handling. The nullable schema field is retained; Task 05 has
no logo controls and rejects logo URLs and all other logo-related request fields.
Business creation works without a logo. No image infrastructure was added.

### Business API and concurrency

GET /api/business returns the current owner's profile or null. POST /api/business
accepts name, contactEmail, optional phone and optional timezone. GET and PATCH
/api/business/[businessId] are scoped to the session owner. PATCH accepts the complete
editable profile (name, contactEmail, timezone, optional phone); it cannot transfer
ownership. Unknown fields, including ownerId, id, businessId and logoUrl, are rejected.
Input lengths are limited to 120/254/50/100 characters respectively. Empty phone is null.
JSON bodies are bounded to 8 KiB; mutations require the configured application Origin
and reject cross-site requests. Responses are no-store and exclude owner and logo data.
Cross-owner and nonexistent IDs return the same safe 404.

The unique Business.ownerId index arbitrates duplicate/concurrent creation. The first
valid create returns 201; a matching normalized retry returns the same profile with
200. Conflicting details return 409 and never overwrite the existing profile. Settings
updates must use PATCH. Duplicate contact details never merge different owners' records.

### Prepared migration and developer-controlled checks

The developer confirmed that both local duplicate-owner checks returned false, both
local migrations were applied, and database foundation, authentication integration and
business integration tests passed, including PostgreSQL ownership, concurrency, persistence
and authorization. The developer also confirmed the corrected authenticated desktop/mobile
browser suite passed (2/2). The coding agent has not executed database operations or
real email delivery. The
20261202000000_single_business_owner migration replaces the ordinary owner index with
a unique index. The required owner foreign key and nullable logo are unchanged.
The Task 02 and Task 04 migrations are preserved; prisma/baselines/task04.prisma freezes
the previous schema. The offline comparison validates all three migration steps with
full SQL equality. An independent Task 05 assertion also requires exactly the old-index
drop and unique-index creation; it fails if the drop is omitted even if generated SQL
were to omit it too. Schema-to-schema comparisons do not inspect a live database.

Before applying the migration to an approved target that has not yet been migrated,
run the read-only duplicate-owner preflight. The local checks and migrations above are
already complete; these commands are retained as reproducible instructions, not a request
to reapply completed migrations. Run in a Bash/WSL terminal without unrelated PG* overrides.
Do not put a connection URL in PGDATABASE or pass a Prisma URL to psql: Prisma's schema
query parameter is not a libpq connection option. The queries explicitly use public.Business.

**Local development and test:** use the approved database names and separate roles below.
Each --password option prompts interactively; never put passwords in commands or URLs.
No private environment file is sourced, modified or required by these psql commands.

~~~bash
psql -X --host=localhost --port=5432 --username=stitchtrack_mvp_dev_owner \
  --dbname=stitchtrack_mvp_dev --password --set=ON_ERROR_STOP=1 \
  --command='SELECT EXISTS (SELECT 1 FROM public."Business" GROUP BY "ownerId" HAVING count(*) > 1) AS duplicate_owners;'

psql -X --host=localhost --port=5432 --username=stitchtrack_mvp_test_owner \
  --dbname=stitchtrack_mvp_test --password --set=ON_ERROR_STOP=1 \
  --command='SELECT EXISTS (SELECT 1 FROM public."Business" GROUP BY "ownerId" HAVING count(*) > 1) AS duplicate_owners;'
~~~

**Neon staging (developer-authorized hosted read):** confirm the approved project's
DIRECT hostname and role in Neon first. Enter only the hostname and role at the prompts,
not a URL. The database remains stitchtrack_staging. psql prompts privately for the password;
no password appears in arguments, shell history, environment variables or a new file.

~~~bash
(
  read -r -p 'Approved direct Neon hostname: ' STITCHTRACK_PREFLIGHT_HOST
  read -r -p 'Approved staging database role: ' STITCHTRACK_PREFLIGHT_ROLE
  PGSSLMODE=verify-full PGSSLROOTCERT=system PGCHANNELBINDING=require \
    psql -X --host="$STITCHTRACK_PREFLIGHT_HOST" --port=5432 \
      --username="$STITCHTRACK_PREFLIGHT_ROLE" --dbname=stitchtrack_staging \
      --password --set=ON_ERROR_STOP=1 \
      --command='SELECT EXISTS (SELECT 1 FROM public."Business" GROUP BY "ownerId" HAVING count(*) > 1) AS duplicate_owners;'
)
~~~

The three PG* settings apply only to that psql process. They retain certificate/hostname
verification using the existing system trust roots and require channel binding. They do
not change certificate stores or the application's Prisma/pg configuration. Use a libpq
client supporting sslrootcert=system and channel_binding=require; do not weaken these
settings if a client cannot use them. See the PostgreSQL documentation for
[psql options](https://www.postgresql.org/docs/current/app-psql.html),
[libpq environment variables](https://www.postgresql.org/docs/current/libpq-envars.html)
and [TLS/channel-binding parameters](https://www.postgresql.org/docs/current/libpq-connect.html#LIBPQ-PARAMKEYWORDS).

If duplicate_owners is true, STOP and review the affected data privately. Reconciliation
requires an explicit product/data decision; this task does not delete, merge or reassign
existing businesses. The migration must not be bypassed or marked applied manually.

For a fresh local target only, apply pending migrations after SQL review, a false
duplicate-owner result, and authorization for database writes. The existing local targets
have already passed these steps; skip the completed migration and integration commands.
The guarded browser suite has also passed (2/2), according to developer confirmation.
Commands below are retained for future authorized reruns and use the existing local
.env (no hosted shell settings):

~~~bash
npm run db:migrate:dev
read -r -p 'Approved isolated test database name (ending _test): ' APPROVED_TEST_DATABASE
npm run db:migrate:test -- --allow-write --database "$APPROVED_TEST_DATABASE"
npm run test:db -- --allow-write --database "$APPROVED_TEST_DATABASE"
npm run test:auth:db -- --allow-write --database "$APPROVED_TEST_DATABASE"
npm run test:business:db -- --allow-write --database "$APPROVED_TEST_DATABASE"
npm run test:auth:e2e -- --allow-write --database "$APPROVED_TEST_DATABASE"
~~~

Run these individually, in order, stopping at any failure. All test commands authorize
synthetic fixture writes and cleanup **only** in the approved isolated test database.
The business integration suite reuses the existing database/role/isolation guards and
first checks the PostgreSQL index catalog for the unique owner index and absence of
the old non-unique index, then checks the real unique constraint, concurrent requests through independent clients,
committed persistence, validation and cross-owner reads/updates. Its injected identities
exercise domain/API authorization; real Better Auth cookie/session integration is exercised
by the authentication suite and browser workflow. No database test runs in npm test.

The guarded browser suite uses mocked Nodemailer and the real Next.js app, on desktop
and mobile. It now covers registration, verification, business-aware navigation,
creation without a logo, settings persistence, validation, responsive protected pages,
subscription entry without payment, account settings, password reset and logout.
Leave port 3000 free. Existing Playwright installation is reused. Default npm run test:e2e
remains database-free and checks public authentication/navigation plus anonymous rejection
from every workspace destination and business API.

For staging, use the existing scoped Neon commands under **Apply staging migrations
separately**, including its --allow-write --host guard; do not reuse local migration
commands or put Neon URLs in .env. After authorized migration and deployment, verify the
full synthetic signup -> verification -> setup -> dashboard -> settings workflow on
Vercel. Check a second account cannot read/update the first business using its ID and
cannot submit owner/logo fields. Confirm logout/recovery and refresh/direct URLs on
mobile and desktop. This deployed database-backed workflow must actually pass before
claiming Vercel-to-Neon runtime verification. Real demonstration email needs separate
authorization; local automated tests mock it.

Local migrations, database integration checks and authenticated desktop/mobile browser
workflows (2/2) are developer-confirmed as passed. Task 05 remains partially verified
until the remaining production/staging and developer acceptance checks pass.
No Task 06 work is included.

### Known development diagnostic: negative performance timestamp

Read-only investigation accepted on 2026-12-03. With Next.js 16.4.6 and React/React DOM
19.3.1, the developer's passing authenticated browser run logged an uncaught TypeError:
Failed to execute 'measure' on 'Performance': 'BusinessSetup' cannot have a negative
time stamp. At investigation time, the retained development log contained four occurrences, without exception
stacks or measurement arguments. The authenticated suite runs next dev and disables
traces/screenshots/video; passing functional assertions do not establish absence of
runtime errors, overlay interference, or accessibility problems.

After the persistence-test correction, the final npm run check completed successfully
(123 unit tests, 3 smoke tests, 16 database-free browser tests). No hydration warning
appeared, but the same negative-timestamp diagnostic occurred twice for AuthPage. Those
exceptions remained visible and unsuppressed; this run does not resolve the known issue.

Evidence supports a React Server Component development timing defect bundled with
Next.js, rather than application-owned Performance API code:

- Application source contains no explicit Performance API measurements.
- Next.js bundles React 19.3.0-canary-278794d7-20261002 separately from the top-level
  React dependency. Its RSC development client passes unchecked end timestamps to
  performance.measure in errored/aborted component paths; the normal path guards them.
- The timing flush runs in a deferred diagnostic callback. BusinessSetup awaits the
  workspace and redirects existing owners; the browser workflow exercises that path.
- The corresponding normal production RSC client excludes this timing code. React's
  documentation confirms that Server Component performance tracks are development-only.
- This matches [React issue #37561](https://github.com/react/react/issues/37561) and the
  [Next.js investigation](https://github.com/vercel/next.js/pull/88688). See also
  [React Performance tracks](https://react.dev/reference/dev-tools/react-performance-tracks).

The exact local failing invocation, rejected-versus-aborted branch, negative timestamp
value and any clock-alignment contribution remain unconfirmed. A redirect is a likely
trigger, not an established application defect. Do not change redirects, authorization,
application functionality, dependency versions or timing APIs merely to silence it.
Do not suppress exceptions or hydration warnings. Provisional severity is moderate for
development/test reliability; no authorization or persistence failure was demonstrated.
This is not a claim that the production application has been verified free of errors.

Before final Task 05 acceptance, developer-controlled verification must:

1. Capture a development exception stack and relevant numeric timing arguments with a
   debugger, without recording credentials, OTPs, cookies, reset tokens or raw auth payloads.
2. Exercise the authenticated production-mode/staging workflow with console/page-error
   monitoring. Check setup redirects, navigation, rendering, hydration, keyboard focus,
   route announcements and any overlay interference. These checks remain pending and
   require authorization for the associated database/provider activity.
3. If confirmed to be confined to upstream development instrumentation with no functional
   impact, retain it as a tracked framework diagnostic. Any later dependency correction
   requires separate approval and evidence that the relevant fix is included.

The earlier hydration warning was separate: its mismatch identified data-persisted="yes",
which the navigation persistence test injected into the shared layout DOM. The test now
retains browser-side references to the original aside and layout shell and verifies their
identity and attachment after navigation/history traversal. The verification-to-login test
uses the same mechanism. No React-managed attributes are mutated, and existing navigation,
form and no-document-reload assertions remain. The latest investigated authenticated log
contained no hydration warning; other future hydration diagnostics must be assessed on
their own evidence rather than attributed automatically to this timing issue.
