# StitchTrack Technical Design

**Version:** 1.2
**Status:** Proposed for approval
**Source:** PRD v2.1
**Architecture:** Modular monolith
**Target:** Complete V1 MVP

## 1. Purpose

This document defines how StitchTrack V1 will be built, tested, and deployed.

The PRD defines product requirements. This document defines the architecture and technical decisions. The implementation-task document will define the work required to deliver them.

The priorities are simplicity, security, maintainability, and reliable deployment.

The rebuild will use a new project folder, independent databases, and independent configuration. The existing StitchTrack project remains untouched and serves only as a reference.

## 2. Technology Stack

| Area | Technology |
|---|---|
| Frontend | Next.js App Router |
| Backend API | Next.js Route Handlers |
| Language | TypeScript |
| Runtime | Node.js LTS |
| Database | PostgreSQL |
| ORM | Prisma |
| Validation | Zod |
| Authentication | Better Auth |
| Password hashing | Argon2id |
| Client authentication | Better Auth Email OTP |
| Email | Nodemailer |
| Image storage | Cloudinary |
| Subscription billing | Paystack |
| Styling | CSS Modules, StitchTrack design tokens |
| Typography | DM Sans |
| Testing | Node.js test runner, Playwright |
| Package manager | npm |

Use compatible, pinned dependency versions.

Do not add another framework, authentication system, ORM, payment provider, or infrastructure service without an approved need.

## 3. Application Architecture

StitchTrack uses one Next.js application containing the frontend, backend API, and business logic.

```text
Browser
   |
Next.js Application
   |
   +-- Pages and Components
   |
   +-- API Route Handlers
   |       |
   +-- Domain Services
           |
           +-- Prisma --> PostgreSQL
           +-- Nodemailer --> SMTP
           +-- Cloudinary
           +-- Paystack

Managed Scheduler
   |
   +-- Protected Application Job Endpoint
```

### Responsibilities

**Frontend:** Displays information, handles navigation, forms, and user feedback.

**API:** Authenticates requests, validates input, enforces authorization, and calls domain services.

**Domain services:** Implement business rules, state transitions, transactions, and integration logic.

**Database:** Maintains persistent records, relationships, constraints, and transactional integrity.

Server-rendered pages may call domain services directly instead of making HTTP calls to the application's own API.

### API Structure

Route handlers live under `src/app/api/`.

The API will support authentication, businesses, customers, orders, measurements, images, agreements, changes, manual payments, deliveries, notifications, and subscriptions.

External callbacks, including Paystack webhooks, also use API routes.

Use standard HTTP methods and consistent JSON responses.

Create routes only when their features are implemented.

### Project Structure

```text
stitchtrack-v2/
├── AGENTS.md
├── docs/
│   ├── PRD.md
│   ├── technical-design.md
│   └── implementation-tasks.md
├── prisma/
├── public/
├── src/
│   ├── app/
│   │   ├── (public)/
│   │   ├── (auth)/
│   │   ├── (tailor)/
│   │   ├── (client)/
│   │   └── api/
│   ├── components/
│   ├── modules/
│   ├── lib/
│   └── styles/
├── tests/
├── scripts/
├── .env.example
└── package.json
```

Organize business logic by domain. Do not create every directory during scaffolding.

Avoid unnecessary repositories, factories, adapters, and service layers.

## 4. Local Development and Configuration

Local development uses standard HTTP:

```bash
npm run dev
```

Application address:

`http://localhost:3000`

No local HTTPS gateway, self-signed certificates, custom proxy, or certificate installation.

### Environment Configuration

Use:

- `.env` for local secrets and settings.
- `.env.example` as a committed, secret-free template.
- Hosting-platform environment variables for deployment.

Separate database connection variables identify development and test databases.

No overlapping local environment files or complex activation flags.

Environment loading must be consistent across Next.js, Prisma, and test commands.

### Databases

Use independent PostgreSQL databases for development, automated tests, staging, and production as applicable.

The new project must never use the old project's databases.

Developers control migration execution. Coding agents may prepare migrations but cannot apply them without authorization.

Automated tests must be restricted to their dedicated test database.

## 5. Authentication and Authorization

### 5.1 Authentication

Better Auth manages identities, credential accounts, verification, recovery, and sessions.

Tailors authenticate with email and password. Clients authenticate through verified invitations and email OTP.

Authentication runs inside the main Next.js application.

### 5.2 Password Hashing

Tailor passwords use Argon2id through Better Auth's supported custom password-hashing configuration.

Initial parameters:

| Setting | Value |
|---|---|
| Memory | 64 MiB |
| Iterations | 3 |
| Parallelism | 1 |
| Salt | Unique random salt |

Benchmark the parameters against the production environment before launch.

Store self-describing hashes. Never store or log plaintext passwords.

### 5.3 Verification and Sessions

Enforce the PRD's OTP rules:

- Six-digit codes.
- Five-minute expiry.
- Three invalid attempts per code.
- Sixty-second resend cooldown.
- Account/email and IP rate limits.
- Single-use verification.

Use persistent, securely protected verification state. Where Better Auth does not enforce a required limit directly, add the smallest server-side mechanism needed.

Tailor and client sessions have fixed seven-day absolute lifetimes without automatic renewal.

Logout revokes the current session. Password reset revokes existing sessions.

Production authentication cookies use appropriate HttpOnly, Secure, and SameSite=Lax settings.

### 5.4 Client Invitations

Each invitation is linked to a specific customer and business, expires after 72 hours, and is single-use.

Store invitation tokens securely.

After email OTP verification, create the authorized client relationship transactionally.

Matching email addresses or phone numbers must never grant access automatically.

### 5.5 Authorization

Authorization is enforced on every protected server operation.

Tailors may access only the business they own. V1 permits a maximum of one business
per tailor account and exactly one primary owner per business. Do not introduce
business switching or selection.

Clients may access only customer records linked through verified invitations.

Subscription entitlement is checked for paid business features.

Centralize these checks in small reusable helpers. Do not introduce advanced staff permissions for V1.

## 6. Database and Data Integrity

Use Prisma with PostgreSQL.

The schema must support these logical domains:

| Domain | Main records |
|---|---|
| Identity | Authentication accounts, sessions, verification |
| Business | Business and owner |
| Customers | Customer, invitation, verified client link |
| Orders | Order, clothing item |
| Measurements | Measurement version and entries |
| Images | Private image assets |
| Agreements | Draft, immutable version, decision, change request |
| Work history | Fitting, adjustment, delivery event |
| Manual payments | Payment and correction entries |
| Notifications | In-app notification and email job |
| Billing | Subscription, checkout attempt, payment, billing event |

These are logical records, not a requirement to create one table for every item.

The schema should be designed and reviewed as the relevant domain is implemented, with core relationships considered upfront.

### Integrity Rules

- Business-owned records must be scoped to the correct business.
- Each business has a required owner foreign key; a unique owner constraint enforces
  at most one business per tailor. Concurrent creation must rely on that constraint.
  Repeated matching creation requests return the existing business; conflicting
  creation requests cannot overwrite it.
- Approved agreements retain exact measurements, pictures, prices, and delivery dates.
- Submitted agreement versions are immutable.
- Only one final decision is permitted per submitted version.
- Concurrent actions cannot create conflicting effective agreements.
- Financial values use exact decimal arithmetic.
- Manual payment corrections use reversing entries.
- Duplicate requests cannot create duplicate financial records.
- Subscription events preserve verified payment history.
- Critical multi-record updates use transactions.
- Essential invariants use database constraints.

Prefer standard Prisma transactions and PostgreSQL constraints. Add specialized locking or database-level protections only where required for correctness.

## 7. Core Product Workflows

### 7.1 Customers and Orders

A business owner creates customers, orders, and individual clothing items.

Each order belongs to one customer and may contain several clothing items.

Customer records are not automatically merged based on matching contact details.

Business logo upload/editing is deferred to Task 09 pending approval of its secure
Cloudinary handling requirements. Keep the nullable logo field, omit Task 05 logo
controls, and reject logo-related profile request fields.

### 7.2 Measurements and Images

Each measurement-taking event creates a new version. Historical versions referenced by agreements remain immutable.

Fabric and style pictures are stored privately in Cloudinary.

Uploads require server-side authorization, file validation, and the PRD's size and format limits.

Each image belongs to the correct business and clothing item.

Submitted agreements preserve exact image references. Existing approved images cannot be overwritten.

Authorized users receive protected image access through an appropriate private-delivery mechanism.

### 7.3 Agreements and Changes

Draft agreements are editable.

Submission validates all required fields and creates an immutable agreement version.

Only the securely linked client may approve or reject.

The operation must be transactional and concurrency-safe.

Approved amendments become effective while previous approved versions remain available.

Changes to approved terms require new client approval. Fittings and adjustments that do not alter approved terms are recorded separately.

### 7.4 Manual Payments

Clients pay tailors outside StitchTrack.

The application records those payments using append-only entries and idempotent operations.

Corrections and refunds are recorded as separate entries.

Balances are calculated from effective approved prices and recorded transactions.

Incomplete approved totals must be clearly identified.

### 7.5 Delivery

Each clothing item follows the PRD's delivery states.

Server-side services validate transitions and preserve delivery history.

Effective delivery dates come from approved agreements.

Post-approval cancellation requires the client's recorded agreement.

## 8. Email and Background Jobs

Nodemailer handles verification, invitation, recovery, and reminder emails.

Use one email-sending module with reusable templates.

Authentication emails require timely delivery and safe failure handling.

### Background Processing

Use PostgreSQL-backed jobs and a managed scheduler for delivery reminders and eligible retries.

The scheduler invokes a protected application endpoint.

The processor:

1. Finds due work.
2. Claims work safely.
3. Rechecks eligibility.
4. Sends eligible messages.
5. Records outcomes.
6. Retries eligible failures within defined limits.

Reminder identity must prevent duplicate logical notifications.

Expired, cancelled, delivered, or superseded reminders must not be sent.

External email calls must not run inside long database transactions.

No Redis, message broker, or separate worker service is required initially.

The selected hosting platform must support reliable scheduled execution.

## 9. Paystack Subscription Billing

Paystack handles subscriptions from tailoring businesses to StitchTrack.

Customer-to-tailor payments remain outside the payment gateway.

### 9.1 Checkout

V1 uses one monthly NGN subscription plan.

The backend:

1. Authorizes the business owner.
2. Checks existing subscription and unresolved checkout state.
3. Records recurring billing consent.
4. Creates a durable checkout operation.
5. Initializes hosted checkout.
6. Returns the validated payment URL.

Every checkout has a unique operation identifier.

Provider timeouts or lost responses must not automatically initiate another charge.

The exact checkout integration must be validated against Paystack's supported recurring-subscription flow.

### 9.2 Payment Verification

A browser redirect is not proof of payment.

Before granting paid access, independently verify the transaction and its relationship to the correct business, plan, amount, currency, and provider environment.

Subscription billing periods must be based on reliable evidence rather than invented dates.

### 9.3 Webhooks

Paystack webhooks use:

`POST /api/webhooks/paystack`

The handler verifies the provider signature against the raw body, validates the event, and processes or durably records it idempotently.

Duplicate and out-of-order events must not corrupt billing state.

Retryable work must survive failed requests and application restarts.

Do not introduce a separate webhook server.

### 9.4 Subscription Lifecycle

Support initial payment, renewal, failed renewal, cancellation, expiry, and billing history.

Keep checkout-attempt status separate from subscription entitlement.

A pending or failed payment must not grant new paid access.

Verified existing access must not be incorrectly revoked by an unrelated uncertain event.

Cancellation follows the approved commercial policy and confirmed provider outcome.

### 9.5 Recovery

Persist checkout attempts and relevant provider evidence.

An abandoned checkout or timeout is not sufficient proof that a late payment is impossible.

Uncertain operations remain under review until safe resolution is supported.

Do not automatically initiate replacement checkouts or implement an unrestricted manual override.

The implementation must define a safe operator review procedure, including handling late successful payments.

Final billing states and transitions must be consistent with supported Paystack behavior and approved commercial rules.

## 10. Security, Retention, and Operations

### Security

Enforce:

- Server-side authorization.
- Input validation.
- Authentication rate limits.
- Session security.
- Appropriate CSRF and request protection.
- Private image access.
- Verified payment webhooks.
- Financial idempotency.
- Safe error messages.
- Secret protection.

Log significant failures and operation identifiers without exposing passwords, OTPs, cookies, provider keys, or private customer data.

### Retention

The application must support the PRD's archival, image-retention, and account-deletion policies.

Irreversible deletion requires approved eligibility rules and verified cleanup.

Do not activate automated deletion before the privacy and retention policies are approved.

### Monitoring

Use application logs and basic hosting-platform monitoring for authentication failures, email jobs, reminders, billing errors, and database failures.

Avoid a dedicated observability stack unless required.

## 11. Testing

Use the Node.js test runner for unit and integration tests, and Playwright for browser E2E testing.

### Required Coverage

**Unit tests**

Validation, calculations, authorization decisions, agreement transitions, reminder rules, and billing-state logic.

**Integration tests**

Database integrity, business isolation, client linking, concurrent approvals, payment idempotency, notifications, and billing reconciliation.

**Browser E2E tests**

Complete tailor and client journeys, including registration, business setup, orders, images, agreement approval, manual payments, delivery tracking, and subscription management.

**Security tests**

Cross-business access, cross-client access, invalid invitations, OTP replay, session revocation, unauthorized approvals, private images, and forged webhooks.

Use provider mocks for deterministic automated tests and separately authorized sandbox tests for actual external integrations.

A feature is complete only when its acceptance criteria and relevant user-facing workflows pass.

## 12. Deployment

Deploy one Next.js application with its backend API and a managed PostgreSQL database.

Use managed services for email, image storage, and subscription billing.

The hosting environment must provide:

- Node.js execution compatible with the selected Next.js version.
- Managed HTTPS.
- Secure environment variables.
- Reliable database connectivity.
- Public webhook endpoints.
- Scheduled job invocation.
- Application logs.

Choose and verify the hosting provider before implementing provider-specific scheduling or deployment configuration.

### Deployment Procedure

1. Run tests, linting, type checks, and production build.
2. Review and apply approved database migrations.
3. Deploy the application.
4. Verify essential routes and authentication.
5. Verify scheduler and webhook configuration.
6. Check application logs and operational health.

Production database backups, retention, and a tested restore procedure are mandatory before launch.

Local development uses HTTP. Deployed staging and production use managed HTTPS.

## 13. Implementation Boundaries and Open Decisions

### Excluded Infrastructure

Do not introduce the following without explicit justification:

- Separate authentication gateway or backend server.
- Microservices.
- Redis or message brokers.
- Custom workflow engine.
- Custom session framework.
- Multiple local environment files.
- Local self-signed HTTPS.
- Additional payment providers.
- Premature caching or distributed infrastructure.
- AI or vector-search services.

### Decisions Requiring Approval

| Decision | Required before |
|---|---|
| Hosting provider | Deployment-specific implementation |
| SMTP provider | Real email delivery |
| Platform Terms and Privacy Notice | Real user onboarding |
| Subscription price and access policy | Live billing |
| Cancellation, refund and grace-period rules | Subscription access enforcement |
| Safe billing recovery policy | Automatic checkout recovery |
| Image retention and erasure rules | Automated irreversible deletion |
| Backup and restore procedure | Production launch |

Unresolved decisions must be tracked in the implementation tasks.

Coding agents may not invent business policies or change the architecture without approval.

The previous StitchTrack project and databases must remain untouched.

## 14. Completion Standard

StitchTrack V1 is technically complete when:

1. The frontend and backend API work together in one deployed application.
2. Tailors can register, subscribe, and manage customers and orders.
3. Clients can securely access and approve their agreements.
4. Measurements, pictures, agreements, and changes preserve required history.
5. Manual payments and balances are correct and auditable.
6. Delivery tracking and reminders work reliably.
7. Paystack subscriptions support verified checkout, renewals, cancellation, and safe failure handling.
8. Business and client data remain isolated.
9. Essential automated and browser tests pass.
10. Deployment, backups, monitoring, and recovery procedures are verified.

**Engineering rule:** Implement the smallest maintainable solution that satisfies the PRD without weakening security, data integrity, or payment reliability.
