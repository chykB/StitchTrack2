# StitchTrack Implementation Tasks

**Version:** 1.1
**Status:** Revised for approval
**Sources:** PRD v2.1 and Technical Design v1.2
**Target:** Complete, deployable V1 MVP

## 1. Implementation Rules

The PRD defines product requirements. The technical design defines the architecture. This document defines the implementation sequence and acceptance criteria.

### General Rules

1. Complete tasks in dependency order.
2. Implement only the assigned scope.
3. Deliver frontend, backend API, database changes, and tests together where required.
4. Enforce authorization, validation, and data integrity from the first relevant task.
5. Use the approved stack and avoid unnecessary infrastructure.
6. Do not introduce unapproved features, business rules, or architectural changes.
7. Keep the previous StitchTrack project and databases untouched.
8. The developer executes database migrations and authorizes provider or deployment operations.
9. Resolve material ambiguities before implementing the affected behavior.
10. Do not mark a task complete without verifying its acceptance criteria.

### Shared Definition of Done

Every implementation task must satisfy the following where applicable:

- Required functionality works through the intended UI and API.
- Authentication and authorization are enforced.
- Data is validated and persisted correctly.
- Loading, empty, success, and error states are handled.
- Relevant automated tests pass.
- Existing functionality remains operational.
- No unnecessary dependencies, abstractions, or infrastructure were introduced.

These requirements apply to all tasks without being repeated in every task description.

### Implementation Report

After each task, the coding agent must report:

- Changes made and files affected.
- Tests executed and results.
- Acceptance criteria verified.
- Outstanding issues or blockers.
- **Assumptions:** List assumptions or state `None`.

---

## M0: Project Foundation

**Outcome:** An independent Next.js project with working local development, database integration, and a repeatable staging deployment.

### Task 01: Application Scaffold

**Dependencies:** Approved planning documents.

**Implement:**

- Next.js App Router, TypeScript, npm, linting, type checking, and testing.
- CSS Modules, existing StitchTrack design tokens, DM Sans, and responsive layout.
- Basic landing page.
- `.gitignore`, `.env.example`, README, and standard development scripts.
- Initial project organization without generating unused modules.

**Acceptance criteria:**

- Application runs at `http://localhost:3000`.
- Landing page works on mobile and desktop.
- Build, linting, type checking, and initial tests pass.
- No local HTTPS, authentication gateway, or separate backend.
- No dependency on the previous project.

**Verification:** Build and landing-page smoke test.

### Task 02: Database Foundation

**Dependencies:** Task 01.

**Implement:**

- PostgreSQL and Prisma configuration.
- Separate development and test databases.
- Consistent configuration loading from one local `.env`.
- Initial identity and business schema required for M1.
- Migration and test-database procedures.

**Acceptance criteria:**

- Development and test databases remain isolated.
- Approved migrations and persistence checks succeed.
- Automated tests cannot target development or production accidentally.
- Credentials remain outside Git.
- No previous StitchTrack database is used.

**Verification:** Database integration and isolation tests.

**Owner action:** Review and execute migrations.

### Task 03: Staging and Deployment Baseline

**Dependencies:** Tasks 01–02.

**Implement:**

- Approved hosting configuration.
- Independent staging database and secrets.
- Production build and health check.
- Basic deployment instructions.
- Verified support for scheduled jobs and public webhooks.

**Acceptance criteria:**

- Staging deployment works over managed HTTPS.
- Database connectivity and health checks pass.
- Deployment is reproducible without custom infrastructure.
- Staging is isolated from production and the previous project.

**Verification:** Staging smoke test.

**Decision gate:** Approve hosting provider.

---

## M1: Tailor Authentication and Business Setup

**Outcome:** A new tailor can register, verify their email, sign in, create a business, and access a protected dashboard.

### Task 04: Tailor Authentication

**Dependencies:** Task 02.

**Implement:**

- Better Auth with Argon2id.
- Registration and acceptance of approved Platform Terms.
- Email OTP verification using the PRD limits.
- Login, logout, password recovery, and reset.
- Fixed seven-day sessions and required revocation.
- Authentication forms, account settings, rate limits, and email delivery.

**Acceptance criteria:**

- Registration and verification work end to end.
- Passwords are hashed with Argon2id.
- Unverified users cannot access protected features.
- OTP expiry, invalid attempts, cooldown, and replay protections work.
- Login, logout, password reset, and session revocation work.
- Session expiry is absolute, without automatic renewal.
- Authentication works through normal local HTTP.

**Verification:** Authentication integration, security, and browser E2E tests.

**Decision gate:** Approved Platform Terms before real-user registration.

### Task 05: Business Setup and Authorization

**Dependencies:** Task 04.

**Implement:**

- Business profile creation and editing.
- Exactly one primary owner per business and at most one business per tailor account,
  enforced by a database uniqueness constraint. No business selection or switching.
- Reusable server-side authorization checks.
- Protected tailor dashboard shell.
- Business settings and subscription-setup entry point.

**Acceptance criteria:**

- Verified tailor creates a business and reaches the correct dashboard.
- Concurrent and duplicate business creation requests cannot create a second business
  for the same tailor or overwrite an existing profile. Matching retries return the
  existing business; conflicting requests are rejected safely.
- Business creation works without a logo. Logo-related request fields are rejected;
  logo upload/editing is explicitly deferred to Task 09.
- Unrelated users cannot access or modify the business.
- Unsubscribed owners retain access to permitted setup and billing pages.
- Business ownership is enforced through API requests.

**Verification:** Ownership, concurrency, and browser E2E tests.

**M1 acceptance:** Registration → email verification → login → business creation → protected dashboard must work before proceeding.

---

## M2: Customers, Orders, Measurements, and Images

**Outcome:** A tailor can prepare complete multi-item clothing orders with reusable measurements and private pictures.

### Task 06: Customer Management

**Dependencies:** Task 05.

**Implement:** Customer creation, listing, search, details, and editing. Support optional email and phone numbers.

**Acceptance criteria:**

- Customers belong to the correct business.
- Missing optional contact information is supported.
- Matching contact details do not automatically merge records.
- Existing business history cannot be silently deleted.
- Cross-business access is rejected.

**Verification:** Customer API, authorization, and browser tests.

### Task 07: Measurement History

**Dependencies:** Task 06.

**Implement:** Measurement recording, units, reusable versions, and history views.

**Acceptance criteria:**

- Each measurement-taking event creates a new version.
- Historical versions remain unchanged.
- Measurements support centimetres and inches.
- Versions can be reused for later orders.
- Business isolation is enforced.

**Verification:** Versioning, immutability, and authorization tests.

### Task 08: Orders and Clothing Items

**Dependencies:** Tasks 06–07.

**Implement:** Order creation, multiple clothing items, draft item details, measurement selection, and order views.

**Acceptance criteria:**

- One order supports several independently managed items.
- Each order belongs to the correct customer and business.
- Draft information is distinguished from approved terms.
- Incomplete totals are not displayed as final payable amounts.
- Order views work through the UI and API.

**Verification:** Multi-item order and browser E2E tests.

### Task 09: Private Fabric and Style Images

**Dependencies:** Task 08.

**Implement:** Cloudinary uploads, file validation, private image access, asset ownership, and item-level image views.

**Deferred from Task 05:** Business logo upload/editing. Before implementing logos,
approve their visibility, supported formats/size limits, ownership and replacement
handling. Retain the existing nullable field until the secure approach is approved.

**Acceptance criteria:**

- JPEG, PNG, and WebP uploads respect the 3 MB limit.
- Every image belongs to the correct business and clothing item.
- Unauthorized image access is rejected.
- Existing historical assets cannot be overwritten.
- Failed uploads leave no falsely confirmed asset state.
- Fabric and style pictures appear correctly on item details.

**Verification:** Upload, private-access, and browser tests.

**M2 acceptance:** Customer → measurements → multi-item order → fabric and style pictures must work end to end.

---

## M3: Client Access and Agreements

**Outcome:** Clients can securely access their orders, approve agreements, request changes, and review historical terms.

### Task 10: Client Invitations and Authentication

**Dependencies:** Tasks 04, 06.

**Implement:**

- Single-use invitations with 72-hour expiry.
- Client email OTP authentication.
- Verified client-to-customer relationships.
- Secure invitation correction and reissue.
- Client sessions and protected portal shell.
- Multiple separately authorized business relationships.

**Acceptance criteria:**

- Invitation acceptance and email verification work.
- Expired or reused invitations fail.
- Matching contact information never grants automatic access.
- Clients can access multiple businesses only through verified relationships.
- Invalid relationships and cross-client requests are rejected.
- Client sessions expire after seven days.

**Verification:** Invitation, OTP, authorization, and browser E2E tests.

### Task 11: Agreement Drafts and Submission

**Dependencies:** Tasks 07–10.

**Implement:** Editable drafts, required-field validation, immutable submitted versions, and client review screens.

**Acceptance criteria:**

- Submission requires valid descriptions, measurements, both pictures, price, and delivery date.
- Submitted versions preserve exact historical references.
- Drafts remain distinct from submitted agreements.
- Submitted agreements cannot be edited.
- Only the authorized client can view the agreement.
- Failed submission cannot create partially effective terms.

**Verification:** Validation, immutability, transaction, and browser tests.

### Task 12: Agreement Decisions

**Dependencies:** Task 11.

**Implement:** Client approval, rejection, tailor withdrawal where permitted, decision history, and effective-version selection.

**Acceptance criteria:**

- Only the authorized client can approve or reject.
- Every submitted version receives at most one final resolution.
- Concurrent decisions cannot create conflicting effective terms.
- Approved versions become effective.
- Rejected or withdrawn versions do not.
- Decisions remain historically accessible.

**Verification:** Authorization, concurrency, and decision E2E tests.

### Task 13: Changes and Amendments

**Dependencies:** Task 12.

**Implement:** Client change requests, tailor review, revised agreement versions, and complete agreement history.

**Acceptance criteria:**

- Clients can request changes.
- Changes to approved fabric, style, measurements, price, or date require a new approval.
- The existing approved agreement remains effective until replacement approval.
- Rejected amendments preserve existing terms.
- All versions and decisions remain accessible.

**Verification:** Amendment lifecycle, historical integrity, and browser E2E tests.

**M3 acceptance:** Invitation → client authentication → agreement review → approval/rejection → change request → amendment must work end to end.

---

## M4: Fittings, Payments, and Delivery

**Outcome:** Tailors can manage production, record external customer payments, and complete delivery commitments.

### Task 14: Fittings and Adjustments

**Dependencies:** Tasks 08, 13.

**Implement:** Fitting records, adjustment notes, item history, and links to the amendment workflow where needed.

**Acceptance criteria:**

- Fittings and adjustments belong to the correct item.
- History remains available.
- Simple adjustments do not modify approved terms.
- Changes affecting approved terms require client approval.

**Verification:** History, authorization, and browser tests.

### Task 15: Manual Customer Payments

**Dependencies:** Tasks 08, 12.

**Implement:**

- External payment entries.
- Approved order totals and balances.
- Reversals, corrections, and recorded refunds.
- Duplicate-request protection.
- Client payment history and required disclaimer.

**Acceptance criteria:**

- Tailors record payments without a payment gateway.
- Monetary calculations use exact values.
- Incomplete approved totals are identified.
- Duplicate requests cannot duplicate payment records.
- Corrections preserve original history and recorded reasons.
- Refunds and overpayments are represented correctly.
- Clients see the required unverified-payment disclaimer.

**Verification:** Arithmetic, concurrency, reversals, authorization, and browser tests.

### Task 16: Delivery and Cancellation

**Dependencies:** Tasks 08, 12–13.

**Implement:**

- Five approved delivery states.
- Production progress and delivery history.
- Actual delivery confirmation.
- Effective approved delivery dates.
- Pre-approval cancellation with reasons.
- Post-approval cancellation proposal, client decision, and payment-consequence recording.

**Acceptance criteria:**

- State transitions follow the PRD.
- Delivery confirmation records actor and time.
- Approved delivery dates change only through amendments.
- Post-approval cancellation cannot complete without explicit client agreement.
- Rejection preserves existing commitments.
- Payment consequences are recorded appropriately.
- Delivered and cancelled items are excluded from future reminders.

**Verification:** Transition, cancellation-consent, authorization, and browser E2E tests.

**M4 acceptance:** Approved order → fitting → recorded payment → production progress → delivery must work, including post-approval cancellation when applicable.

---

## M5: Notifications and Dashboards

**Outcome:** Tailors can monitor operations and receive reminders independently of active browser sessions.

### Task 17: In-App Notifications

**Dependencies:** Tasks 12, 16.

**Implement:** Persistent delivery notifications, unread counts, read actions, and notification centre.

**Acceptance criteria:**

- Notifications belong to the correct business.
- Duplicate logical notifications are prevented.
- Read state persists.
- Cross-business access is rejected.

**Verification:** Persistence, idempotency, and authorization tests.

### Task 18: Scheduled Email Reminders

**Dependencies:** Tasks 03, 16–17.

**Implement:**

- Reminder generation using approved delivery dates and business timezones.
- Persistent email jobs.
- Protected scheduler endpoint.
- Safe job claiming, bounded retries, and attempt history.
- Obsolete reminder suppression.

**Acceptance criteria:**

- Upcoming and overdue reminders follow the PRD's calendar rules.
- Delivered, cancelled, or rescheduled items receive no obsolete reminders.
- Repeated or concurrent processing does not duplicate logical reminders.
- Failed delivery attempts remain traceable.
- Eligible retries work.
- Reminder processing runs without active users.

**Verification:** Timezone boundaries, concurrency, email failure, and staging scheduler test.

### Task 19: Complete Tailor and Client Dashboards

**Dependencies:** Tasks 06–18.

**Implement:**

- Upcoming and overdue deliveries.
- Orders in progress.
- Pending approvals.
- Outstanding balances.
- Notifications.
- Complete client order views across linked businesses.
- Responsive layouts and relevant empty, loading, and error states.

**Acceptance criteria:**

- Dashboard summaries match persisted data.
- Tailors see only their business records.
- Clients see only authorized customer relationships.
- Clients can view order details, pictures, agreements, payments, and delivery progress.
- Mobile layouts are usable.
- Subscription status has an appropriate dashboard entry point.

**Verification:** Aggregation, authorization, responsive, and browser E2E tests.

**M5 acceptance:** Both dashboards work, and eligible delivery reminders run independently.

---

## M6: Subscription Billing

**Outcome:** Tailoring businesses can subscribe, renew, cancel, and resolve payment uncertainty safely.

### Task 20: Paystack Checkout

**Dependencies:** Tasks 03–05.

**Implement:**

- Approved monthly subscription plan.
- Hosted Paystack checkout.
- Explicit recurring billing consent.
- Durable checkout attempts and unique operation IDs.
- Pricing, checkout, and billing-status pages.
- Protection against conflicting checkout initiation.

**Acceptance criteria:**

- A business owner can initiate the correct subscription checkout.
- Plan, amount, currency, and consent are validated.
- Checkout attempts are persisted before provider calls.
- Duplicate requests cannot produce duplicate checkout operations.
- Timeouts preserve the original operation rather than automatically starting another.
- Checkout works using Paystack TEST credentials.

**Verification:** Checkout, authorization, idempotency, failure, and browser tests.

**Decision gate:** Approve production price and subscription disclosures before live checkout.

### Task 21: Payment Verification and Webhooks

**Dependencies:** Task 20.

**Implement:**

- Server-side transaction verification.
- Signed webhook intake.
- Provider-event validation and idempotency.
- Verified payment records and subscription activation.
- Payment return/status handling.

**Acceptance criteria:**

- Redirect parameters cannot activate paid access.
- Invalid webhook signatures are rejected.
- Duplicate and out-of-order events are handled safely.
- Payment attribution, amount, currency, environment, and plan are verified.
- Only verified evidence grants entitlement.
- Paystack TEST payment succeeds end to end.

**Verification:** Provider mocks, webhook security, reconciliation, concurrency, and sandbox tests.

### Task 22: Subscription Lifecycle and Access

**Dependencies:** Task 21.

**Implement:**

- Verified renewals and failed-renewal handling.
- Cancellation request and provider confirmation.
- Billing history.
- Expiry and reactivation.
- Centralized subscription entitlement checks.
- Restricted-account billing access.

**Acceptance criteria:**

- Renewal records and paid coverage reflect verified evidence.
- Failed or pending payments do not grant unsupported access.
- Owners can manage cancellation.
- Confirmed cancellation preserves paid access according to policy.
- Expired subscriptions do not delete business data.
- Non-subscribed businesses can still access permitted setup, billing, and support pages.
- Paid features are restricted according to approved rules.
- Business owners cannot manage another business's subscription.

**Verification:** Lifecycle, access-control, cancellation, and sandbox tests.

**Decision gate:** Approve grace-period, cancellation, refund, and access policies.

### Task 23: Billing Reconciliation and Recovery

**Dependencies:** Tasks 21–22.

**Implement:**

- Reconciliation of uncertain checkout and renewal outcomes.
- Original-reference preservation.
- Safe handling of delayed events and lost responses.
- Operational review procedure.
- Proven-safe automatic recovery only where supported.

**Acceptance criteria:**

- Unknown outcomes remain identifiable.
- Reconciliation is idempotent.
- Late successful payments are handled correctly.
- An unresolved payment cannot trigger unsafe duplicate billing.
- Conflicting provider evidence does not silently overwrite financial history.
- Operators can inspect the required sanitized evidence.
- Unsafe automatic closure is prohibited.
- A documented support path exists for unresolved cases.

**Verification:** Timeout, abandonment, delayed-success, duplicate-event, and recovery-concurrency tests.

**M6 acceptance:** A new business can subscribe through Paystack TEST and obtain verified access. Renewal, cancellation, expiry, and failure handling behave consistently.

---

## M7: Privacy, Final Verification, and Launch

**Outcome:** Complete the required privacy controls, verify the full MVP, and deploy it safely.

### Task 24: Retention and Account Deletion

**Dependencies:** Relevant M1–M6 functionality.

**Implement:**

- Account deletion requests and session revocation.
- Order archival.
- Image-retention eligibility and advance notices.
- Approved image cleanup.
- Preservation blockers and verified cleanup outcomes.
- Approved data export and privacy information.

**Acceptance criteria:**

- Account deletion follows the approved policy.
- Access is restricted and sessions revoked as required.
- Outstanding orders, disputes, and unrelated business records are protected.
- Uncertain retention eligibility prevents irreversible deletion.
- External image cleanup is verified before completion is reported.
- Archival and deletion notices follow approved schedules.
- Data export enforces identity and authorization.

**Verification:** Retention, erasure, external cleanup, revocation, and export tests.

**Decision gate:** Approve privacy, retention, and deletion policies before irreversible operations.

### Task 25: Full End-to-End and Security Review

**Dependencies:** Tasks 04–24.

**Implement:**

- Complete browser E2E suite.
- Cross-business and cross-client authorization review.
- Session and OTP security verification.
- Agreement and financial integrity testing.
- Subscription failure-path testing.
- Accessibility and responsive UI review.
- Defect resolution.

**Acceptance criteria:**

- Complete tailor and client journeys pass.
- Subscription onboarding and access controls pass.
- Important financial and agreement concurrency scenarios pass.
- Email and reminders are verified.
- Cross-business and cross-client access attempts are rejected.
- No known critical or high-severity defects remain.
- Production build and automated checks pass.

**Verification:** Automated suite, Playwright, targeted security tests, and manual acceptance review.

### Task 26: Production Deployment and Launch

**Dependencies:** Tasks 03, 24–25, and required approvals.

**Implement:**

- Production hosting and independent database.
- Approved migrations.
- Production email and image storage.
- Paystack live configuration and verified webhooks.
- Scheduler activation.
- Database backups, restore verification, and monitoring.
- Deployment and recovery instructions.
- Production acceptance checks.

**Acceptance criteria:**

- Production application works over HTTPS.
- Registration, authentication, and business setup work.
- Tailor and client workflows work.
- Private images remain authorized.
- Transactional email and reminders operate.
- Paystack is configured and verified through an authorized live test.
- Subscription access follows approved commercial rules.
- Backups and restore procedures are tested.
- Monitoring and operational recovery are documented.
- All required legal, privacy, and commercial decisions are approved.

**Verification:** Production smoke tests, authorized provider checks, scheduler verification, and restore test.

**M7 acceptance:** StitchTrack V1 is deployed, usable, secure, and operational.

---

## 2. Milestone Summary

| Milestone | Tasks | Deliverable |
|---|---|---|
| M0 | 01–03 | Development, database, and staging foundation |
| M1 | 04–05 | Registration, authentication, business setup |
| M2 | 06–09 | Customers, measurements, orders, images |
| M3 | 10–13 | Client portal, agreements, changes |
| M4 | 14–16 | Fittings, manual payments, delivery |
| M5 | 17–19 | Notifications, reminders, dashboards |
| M6 | 20–23 | Subscriptions, renewals, cancellation, recovery |
| M7 | 24–26 | Privacy, security, deployment, launch |

## 3. Task Handoffs and Change Control

Before implementation, the coding agent must read the relevant PRD and technical-design sections, inspect the current implementation, and confirm the task's dependencies.

Agents may choose minor implementation details within approved scope but must not invent business policies, introduce infrastructure, or redesign the architecture.

If a task reveals a material conflict or missing decision, report it and obtain approval before implementing the affected behavior.

Every task closes with its required tests, verified acceptance criteria, and implementation report.

Database migrations, destructive operations, deployments, and live provider actions require developer authorization.

## 4. V1 Definition of Done

StitchTrack V1 is complete when:

1. A tailor can register, verify their email, create a business, and pay for a subscription.
2. The tailor can manage customers, measurements, multi-item orders, private pictures, and agreements.
3. A client can securely access the portal, approve or reject agreements, request changes, and review history.
4. Fittings, external payments, refunds, balances, and delivery progress work correctly.
5. Post-approval changes and cancellations preserve client consent and historical evidence.
6. Email notifications and delivery reminders work without active user sessions.
7. Tailor and client dashboards display correct, authorized information.
8. Paystack checkout, renewals, cancellation, expiry, and uncertain-payment recovery operate safely.
9. Retention, deletion, and account privacy requirements follow approved policies.
10. Critical E2E, authorization, integrity, and security tests pass.
11. Production deployment, backups, monitoring, and recovery are verified.
12. The application has no dependency on the previous StitchTrack project.

**Final rule:** A task is complete only when its required functionality works and its acceptance criteria are verified. Passing tests alone is insufficient.