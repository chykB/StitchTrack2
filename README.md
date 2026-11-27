# StitchTrack

One Next.js App Router application for a personal, non-commercial portfolio demonstration.
Use synthetic data and, when billing is implemented, Paystack **TEST** credentials only.
The landing page, database foundation, and deployment baseline are prepared. Authentication,
billing, webhooks, and reminders are not implemented.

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
initial migration comparison are offline. Default tests never query a database;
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

All database variables are server-only; never use a `NEXT_PUBLIC_` prefix. No auth,
SMTP, Cloudinary, Paystack, or cron secrets are required yet. Future tasks will
introduce their documented server secrets; use only Paystack test keys in this project.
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
timeout, and environment effects were not independently varied. This result does
not establish that a migration has been applied or that Vercel-to-Neon access works.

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

- `src/app/`: landing page and minimal health Route Handler.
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
