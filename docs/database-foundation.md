# Database foundation (M0 Task 02)

This document records the Task 02 baseline. Task 04 adds Terms evidence and rate limiting;
Task 05 adds the approved unique business-owner constraint. See README.md for the
current separate migrations and guarded test commands.

Task 02 prepares database files and tests. Database creation, migration application,
and persistence verification are developer-controlled. The developer has since confirmed
foundation and authentication integration checks passed; Task 05 checks remain pending.
Run commands from the existing StitchTrack project using Node 24 LTS.

## Configuration and schema

Prisma 7 uses `prisma.config.ts` for its PostgreSQL URL, the `prisma-client`
generator for TypeScript output, and `@prisma/adapter-pg` at runtime. The generated
client is ignored by Git and regenerated during installation, type checking,
and production builds. Construction of the server-only application client is lazy;
public pages and builds do not need database credentials.

The schema contains Better Auth's standard User, Session, Account, and Verification
models, plus Business. It preserves the core adapter field names, opaque string
identity IDs, unique emails/session tokens/provider identities, and user foreign
keys. Business has one required owner, the PRD's profile fields, and the Africa/Lagos
timezone default. Deleting an owner cannot cascade into business history. There is
no cardinality limit in the original Task 02 migration. The approved V1 decision in
Task 05 now limits each tailor to one business through a separate unique owner index;
each business still requires exactly one owner. Do not rewrite the original migration.

Authentication, authorization flows, password hashing, OTP policy, terms acceptance,
and plugin-specific schema additions remain M1 work. Compatibility with an actual
configured Better Auth instance must be checked when Task 04 is implemented.

References: [Prisma 7 configuration](https://www.prisma.io/docs/orm/v7/reference/prisma-config-reference),
[PostgreSQL adapter](https://www.prisma.io/docs/orm/v7/core-concepts/supported-databases/postgresql),
[Better Auth core schema](https://better-auth.com/docs/concepts/database).

Prisma packages are pinned to 7.10.1. A scoped npm override uses Effect 3.22.1
inside @prisma/config to address [GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw).
Only the reviewed, version-pinned Prisma install scripts are allowed by npm.

## One private environment file

Copy the template only if `.env` does not already exist:

```sh
cp -n .env.example .env
```

Edit `.env` with NEW project credentials for DATABASE_URL and TEST_DATABASE_URL.
The proposed database and role names in the template are new names to reserve;
they are not assertions about existing databases. Choose other fresh names if
any already exist. Test database names must end in `_test`.
Percent-encode reserved characters in URL passwords. Never reuse credentials or
databases from the previous project.

Next.js, Prisma, and standalone commands use Next.js's environment loader and
process-environment precedence. Keep only this one local `.env`; do not create
`.env.local`, `.env.test`, or other variants. Neither private URLs nor credentials
are committed or printed by the test guards.

## Offline verification (no database access)

```sh
npm ci
npm run db:validate
npm run db:generate
npm run db:migration:check
npm run lint
npm run typecheck
npm run build
npm test
```

Prepare the current un-applied migration with this entirely schema-based command:

```sh
npm run db:migration:prepare
```

At Task 02 this ran `prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script`
with a file output. The command now compares the frozen Task 04 schema against the
current schema and outputs only the separate Task 05 unique-owner migration. It does not inspect a live database, use a shadow database,
or apply SQL. Review the prepared SQL before applying it. The comparison command
checks the initial, Task 04, and Task 05 diffs against their successive schema snapshots,
without a database connection. The Task 02 and Task 04 migrations remain unchanged.
After the initial migration is applied, preserve it; prepare separate migrations
for future schema changes rather than rewriting the initial file.

If another application instance uses port 3000, run `PORT=3001 npm test` with a free port.

The default test command runs offline configuration/schema tests and Task 01 HTTP
smoke tests. It excludes database integration tests. Unit tests run in test mode;
the application database accessor refuses to use DATABASE_URL in that mode.
Browser checks remain `npm run test:e2e` after the Task 01 browser setup and are
page-only, with no database access. Future browser journeys that write records
must use a separately guarded test-server setup when those features are implemented.

## Developer action: create fresh databases and roles

**Requires explicit authorization and PostgreSQL administrator credentials.**
The commands below create roles/databases and alter privileges. Do not have an
agent execute them without task-specific authorization. First confirm all four
proposed names are unused. Do not drop, reset, or reuse an existing database.

Review `prisma/bootstrap-local.sql`, then run it as a file with your independently
chosen local administrator role. File execution stops on the first error.
Its preflight refuses all existing proposed names before any role/database change.
It prompts privately for two NEW passwords; it contains no saved credentials.

```sh
read -r -p "PostgreSQL administrator role: " STITCHTRACK_PG_ADMIN
psql --host=localhost --port=5432 --username="$STITCHTRACK_PG_ADMIN" \
  --dbname=postgres --password --set=ON_ERROR_STOP=1 --file=prisma/bootstrap-local.sql
```

The script creates `stitchtrack_mvp_dev` and `stitchtrack_mvp_test`, owned by
distinct new roles, and removes public and cross-role access. Schema privileges
are changed only inside those newly created databases.

If any name exists, stop and choose fresh names in the SQL and `.env`; update the
approved test name consistently. Do not drop or modify the existing object.
A later failure may leave newly created objects for developer review; there is
no automatic cleanup, retry, or reset.

## Developer action: apply reviewed migrations

**Requires authorization for DDL and the new owner credentials in `.env`.**
Review every pending file in `prisma/migrations/` first. For Task 05, run the
duplicate-owner preflight in README.md before applying its unique index.

```sh
npm run db:migrate:dev
npm run db:migrate:test -- --allow-write --database stitchtrack_mvp_test
```

Development uses DATABASE_URL and Prisma's standard `migrate deploy`. The guarded
test command checks approval before invoking the same migration command with
TEST_DATABASE_URL as its only datasource. No reset, schema push, shadow database,
or development migration command is used.

Test guards require an explicit matching approved name ending in `_test`, a
loopback test host, explicit ports, different development/test database names,
and different roles. They reject URL query target overrides; only `schema=public`
is permitted. Production-mode invocations are refused. These checks deliberately
support the local Task 02 environment; remote test infrastructure is outside scope.

## Developer action: verify persistence and constraints

**Requires explicit authorization for writes and fixture cleanup in the isolated
test database.** After applying its migration:

```sh
npm run test:db -- --allow-write --database stitchtrack_mvp_test
```

Before writing, the integration test checks the actual database and role on both
connections, rejects privileged roles, and verifies the test role cannot connect
to the development database. It then commits a user and owned business, reads them
through a separate client, checks unique-email and owner constraints, and removes
only its randomly identified fixtures. It never resets or truncates tables.
An interrupted run may leave those test fixtures for developer review.

Without approval arguments, both test write commands exit before importing a
database driver or creating a connection. URL labels and generic diagnostic
messages are used instead of printing connection strings or provider errors.

Until the developer runs these authorized commands, migration application,
role/privilege isolation on PostgreSQL, and actual persistence remain unverified.
