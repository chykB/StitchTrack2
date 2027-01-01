# Task 13 — Agreement Amendments and Change Requests

## Scope and implementation status

Tasks 13A–13F are complete. Task 13 implements client change requests, tailor
amendments, revised agreement versions, derived request and amendment statuses,
complete agreement history, and the supporting schema, services, HTTP endpoints,
tailor/client UI, and verification.

Implemented scope:

- Task 13A design, the ten approved business policies, and the clarifications
  listed below.
- Task 13B approved database model, one additive migration, offline migration
  verification, and focused schema/migration tests.
- Task 13C change-request and amendment domain services, shared submission
  internals, authorization, locking, idempotency/conflict handling, no-op
  rejection, effective-pointer preservation, and allowlisted retrieval
  extensions.
- Task 13D strict HTTP validation, handlers, route files, response allowlists,
  and API tests for change requests, tailor amendments, request
  decline/withdrawal, and reuse of the existing decision/withdrawal flows.
- Task 13E tailor and client workflows, derived status presentation, history
  views, sensitive-form hydration/non-GET safeguards, corrected picture-upload
  behavior, and the Prepare → Edit → Submit workflow refinement. No second
  draft editor, route, service, or data model was introduced.
- Task 13F final technical audit and the approved follow-up corrections.

Task 13 introduces no notification delivery, payment or billing behavior,
delivery or cancellation model, provider change, or Task 14 fitting work.
Notifications, payments, delivery, cancellation, and provider work remain
deferred to their approved later tasks.

The Task 13A design, all ten proposed business policies, and these clarifications
are approved:

1. Rejected or withdrawn amendments leave linked change requests open and
   actionable.
2. Every change request records the exact effective agreement version against
   which it was submitted.
3. Amendment approval resolves only its linked request.
4. Identical decline/withdrawal retries are idempotent; conflicting resolutions
   return `409`.
5. Unsubmitted drafts remain private to the tailor.

The approved policies are:

- Clients may request changes only for an item with an effective approved
  agreement. Pending, rejected, or unapproved agreements use the existing
  rejection/resubmission flow.
- Tailors may initiate an amendment without a prior client request.
- Every snapshotted agreement term requires client approval to change; there is
  no silent post-approval term edit. This includes fabric and style pictures by
  immutable `ImageAsset` reference, measurements by immutable
  `MeasurementVersion` reference, price, delivery date, description, and notes.
- A tailor amendment requires a nonblank reason visible to the client.
- Change requests carry a required nonblank free-text message. Tailor decline
  reasons are optional and nonblank when supplied. Clients withdraw requests
  without a reason while the request is open and has no pending or approved
  linked amendment.
- Multiple open requests per item are allowed; duplicate free-text requests are
  handled by tailor decline rather than content-based uniqueness.
- Rejected or withdrawn amendments may be followed by a new amendment linked to
  the same still-open request. Multiple amendments may therefore reference one
  change request.
- A no-op amendment that changes no agreement term is rejected by application
  validation. The database cannot compare all draft/version terms across
  tables.
- Delivered and cancelled items are not amendable once those states exist. Task
  16/application work must enforce that eligibility rule; Task 13 introduces no
  delivery or cancellation model.
- Clients do not withdraw pending amendments; rejection is the client decision.
- Notifications, payments, and delivery effects remain deferred.

All new user-facing text follows the established **500-character** bound. The
database rejects empty, space-only, tab-only, newline-only, and mixed-whitespace
values with `[^[:space:]]` and `char_length(...) <= 500`; it does not rely on
`btrim()`.

## Lifecycle and derived states

### Change requests

`AgreementChangeRequestState` contains exactly `OPEN`, `DECLINED`, and
`WITHDRAWN`. The stored state records only final actions on the request itself.
Resolution metadata consists of nullable `resolutionReason`, `resolvedByUserId`,
and `resolvedAt`. `DECLINED` is the tailor decline path; `WITHDRAWN` is the
client withdrawal path.

Proposal and resolution progress is derived from linked immutable agreement
versions and amendments without storing a duplicate request status:

- Stored `DECLINED` or `WITHDRAWN` is terminal.
- Stored `OPEN` with at least one linked approved amendment is displayed as
  resolved.
- Stored `OPEN` with a linked `SUBMITTED` amendment (and no approved linked
  amendment) is displayed as proposed/awaiting client decision.
- Stored `OPEN` with no pending or approved amendment, including after only
  rejected or withdrawn amendment attempts, remains open and actionable.

### Amendments

`AgreementAmendment` has **no stored state**. Amendment state is derived from
the existing replacement `AgreementVersion.state` and the item's effective
pointer:

- Replacement `SUBMITTED`: proposed and awaiting client decision.
- Replacement `APPROVED` and selected by
  `ClothingItem.effectiveAgreementVersionId`: current effective amendment.
- Replacement `APPROVED` but no longer selected: historical approved amendment.
- Replacement `REJECTED`: rejected; earlier effective agreement remains.
- Replacement `WITHDRAWN`: withdrawn by tailor; earlier effective agreement
  remains.

The existing `AgreementVersionState` (`SUBMITTED`, `APPROVED`, `REJECTED`,
`WITHDRAWN`), `AgreementDecision`, decision reason rules, and effective pointer
are unchanged.

## Schema design

### `AgreementChangeRequest`

- Exact scope: `businessId`, `customerId`, `orderId`, `clothingItemId`.
- Immutable original reference: required `effectiveAgreementVersionId` naming
  the exact effective agreement version at submission time. It is historical
  evidence, not a live pointer, and may differ from the item's current effective
  version after later approvals.
- Immutable payload: required nonblank `message` and `requestFingerprint`.
- Actor evidence: required `submittedByUserId` and `clientRelationshipId`.
- Idempotency: required `idempotencyKey`, unique per clothing item.
- Stored lifecycle: `state` defaulting to `OPEN`; optional `resolutionReason`,
  nullable `resolvedByUserId`, nullable `resolvedAt`.
- `createdAt` defaults to the database timestamp. There is no `updatedAt`,
  delete path, or application update path for immutable fields.

### `AgreementAmendment`

- Exact scope: `businessId`, `customerId`, `orderId`, `clothingItemId`.
- Unique replacement version reference: required `agreementVersionId`, unique
  so one submitted version has at most one amendment record.
- Base reference: required `baseAgreementVersionId` naming the effective version
  the tailor proposed to replace.
- Optional linked request: nullable `changeRequestId`.
- Required nonblank client-visible `reason`.
- Required recording identity `recordedByUserId` and database-defaulted
  `createdAt`.
- No stored state, update path, or delete path.

## Database-enforced constraints

All new foreign keys use `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`. No
triggers were introduced.

### Change-request constraints

- `[orderId, customerId, businessId]` references
  `Order[id, customerId, businessId]`.
- `[clothingItemId, orderId]` references `ClothingItem[id, orderId]`.
- `[effectiveAgreementVersionId, businessId, customerId, orderId, clothingItemId]`
  references
  `AgreementVersion[id, businessId, customerId, orderId, clothingItemId]`,
  proving that the recorded original effective version belongs to the exact
  business, customer, order, and clothing item.
- `submittedByUserId` references `User.id`.
- `[clientRelationshipId, businessId, customerId, submittedByUserId]` references
  `ClientRelationship[id, businessId, customerId, userId]`, proving actor and
  relationship scope. When present, the resolver `resolvedByUserId` references
  `User.id`.
- `[clothingItemId, idempotencyKey]` is unique; the same idempotency key may be
  reused on another item. Exact retry conflict detection is by fingerprint in
  application code.
- `[id, businessId, customerId, orderId, clothingItemId]` is unique to support
  the amendment-to-request composite foreign key.
- Supporting indexes cover business/customer history, item/state, effective
  version, submitter, relationship, and resolver references.
- `AgreementChangeRequest_message_check` requires a non-whitespace character
  and at most 500 characters.
- `AgreementChangeRequest_resolution_state_check` requires:
  - `OPEN`: `resolvedByUserId`, `resolvedAt`, and `resolutionReason` all null.
  - `DECLINED`: `resolvedByUserId` and `resolvedAt` non-null.
  - `WITHDRAWN`: `resolvedByUserId` and `resolvedAt` non-null and
    `resolutionReason` null.
- `AgreementChangeRequest_resolution_reason_check` permits null (optional
  decline reason) or a nonblank value of at most 500 characters.

### Amendment constraints

- `[agreementVersionId, businessId, customerId, orderId, clothingItemId]`
  references
  `AgreementVersion[id, businessId, customerId, orderId, clothingItemId]` for
  the replacement version.
- `[baseAgreementVersionId, businessId, customerId, orderId, clothingItemId]`
  references the same exact-scope agreement key for the base version.
- `[changeRequestId, businessId, customerId, orderId, clothingItemId]`
  references
  `AgreementChangeRequest[id, businessId, customerId, orderId, clothingItemId]`
  when a request is linked; `MATCH SIMPLE` skips the optional reference when
  `changeRequestId` is null.
- `recordedByUserId` references `User.id`.
- `agreementVersionId` is unique and the composite
  `[agreementVersionId, businessId, customerId, orderId, clothingItemId]` is
  unique to support Prisma's one-to-one scope mapping. Multiple amendments may
  share a base version or a change request, including repeated attempts linked
  to the same open request.
- Supporting indexes cover base version, change request, recorder, business/
  customer history, and item/base history.
- `AgreementAmendment_reason_check` requires a non-whitespace character and at
  most 500 characters.
- `AgreementAmendment_versions_differ_check` requires
  `agreementVersionId <> baseAgreementVersionId`, preventing a self-replacement.

These constraints restrict deletion of referenced agreements, requests, orders,
items, users, and client relationships through cascades. They do not make rows
immutable against direct SQL updates or deletes by a database role, and they do
not enforce cross-table lifecycle rules such as "base version must equal the
current effective pointer." As with Tasks 11 and 12, application modules must
expose no update or delete path for immutable evidence.

## Implemented transactional behavior

Tasks 13C and 13D implement these obligations in the domain services and HTTP
handlers:

1. **Authorization and exact-scope revalidation.** Client request creation,
   withdrawal, and amendment decisions require the persisted session,
   `CLIENT` capability, current verified identity/email, current Terms
   acceptance, and an `ACTIVE` relationship scoped to the exact
   business/customer/order/item. Tailor amendment submission, request decline,
   and amendment withdrawal require the `TAILOR` capability and exact business,
   order, and item ownership. Contact-detail matching never grants access.
2. **Eligibility and permitted changes.** A client request requires an item with
   an effective approved agreement. An amendment proposal requires that same
   effective pointer, no pending `SUBMITTED` version for the item (the partial
   unique index is the final safety net), full Task 11 readiness validation
   after the existing draft-edit and image-upload flows, and at least one term
   changed relative to the effective version. The amendment's
   `baseAgreementVersionId` must equal the current effective pointer when
   submitted. Picture changes are compared by exact immutable image asset
   identity, never by file metadata (format, dimensions, or file size). The
   tailor UI consumes a server-computed boolean comparison
   (`AgreementDraftReadiness.effectivePictureChanges`) so a replacement picture
   with identical metadata is still recognized as changed while effective asset
   IDs remain server-side; the service remains the transactional no-op
   authority. Task 16 must add delivered/cancelled eligibility when those states
   exist.
3. **Request transitions.** Only `OPEN` requests may be declined or withdrawn.
   Tailor decline may record an optional nonblank reason; client withdrawal
   records a non-null resolver/timestamp and no reason. Decline or withdrawal is
   allowed only when the request has no linked `SUBMITTED` or `APPROVED`
   amendment; rejected/withdrawn amendment history does not close the request.
   Identical retries are idempotent; conflicting resolutions return `409`.
4. **Amendment submission and linkage.** One transaction creates the next
   immutable `AgreementVersion` in `SUBMITTED`, its two exact
   `AgreementVersionImage` rows, and the `AgreementAmendment` row. An optional
   `changeRequestId` must be `OPEN` on the same item; rejected or withdrawn
   attempts leave it open and may be followed by another link. The existing
   initial-submission block after approval remains; amendment submission is the
   only post-approval path.
5. **Decisions and effective pointer.** Reuse the Task 12 decision service
   unchanged for client approval/rejection and tailor withdrawal. Rejection or
   withdrawal leaves the effective pointer on the earlier approved version.
   Approval moves the pointer only after verifying under the item lock that the
   amendment's stored base still equals the current effective pointer; a stale
   base returns `409`. Approval resolves only its linked request; other open
   requests stay open. Historical approved versions and their decisions remain
   accessible after later approvals supersede them.
6. **Locking, concurrency, and transactions.** Preserve the documented lock
   order `User -> Customer -> ClientRelationship -> ClothingItem` and the
   Task 11 item/image lock order. Serialize amendment submission and decisions
   with draft edits, image finalization, submissions, decisions, relationship
   revocation, and each other. Use guarded conditional updates for request
   transitions so concurrent decline, withdrawal, or linking yields one success
   and conflicts return `409`. No provider, email, or notification call runs
   inside a transaction.
7. **Idempotency and fingerprints.** Change-request submission uses a per-item
   idempotency key and canonical fingerprint covering scope, relationship, item,
   message, and key. Amendment submission uses the existing per-item agreement
   version key namespace and a versioned fingerprint covering scope, expected
   draft revision, expected picture asset IDs, expected effective version,
   amendment reason, optional linked request, and key. Identical retries return
   the original result even after later changes; same key with a different
   fingerprint returns `409`. No content-based duplicate rejection beyond exact
   idempotency is added.
8. **Immutability and private drafts.** No application path may update or delete
   request messages, fingerprints, submitter/relationship evidence, the
   original effective agreement reference, amendments, agreement versions,
   decisions, measurements, or image assets. Only guarded request state/
   resolution metadata updates are permitted. Unsubmitted drafts remain private
   to the tailor; client retrieval exposes only allowlisted effective, pending,
   historical, and request/amendment fields without internal actor/relationship
   IDs.
9. **Boundaries.** Task 15 payments and balances use only the effective approved
   price; pending, rejected, or withdrawn amendments alter no payable amount or
   recorded payment. Task 16 delivery uses only the effective approved delivery
   date; post-approval cancellation remains its separate client-consent
   workflow. Task 17/18 notifications read persisted state; Task 13 adds no
   outbox or delivery mechanism.

## Migration strategy and verification

- `prisma/baselines/task12.prisma` is the exact committed Task 12 schema from
  commit `2dfb6db`.
- `prisma/migrations/20261230000000_agreement_amendments/migration.sql` is one
  additive migration generated from that baseline. It creates the
  `AgreementChangeRequestState` enum, the two tables, their reviewed indexes,
  ten restrictive foreign keys, and a marked custom block containing five
  CHECK constraints. It does not alter existing tables, enums, historical
  migrations, or existing data.
- `scripts/prepare-agreement-amendments-migration.mjs` prepares the migration
  offline. `scripts/check-agreement-amendments-migration.mjs` independently
  verifies the generated statements, scope foreign keys, indexes, custom CHECK
  bounds, and absence of destructive/rewrite/trigger SQL.
  `scripts/check-initial-migration.mjs` now compares Task 12 against its frozen
  baseline and Task 13 against the current schema.
- `tests/unit/agreement-amendments-migration.test.ts` covers schema shape,
  derived-state absence, baseline freeze, migration text, and negative fixture
  mutations.
- `tests/integration/agreement-amendments-schema.test.ts` covers valid
  requests/resolutions/amendments, 500-character bounds, whitespace-only
  rejection, state/resolution metadata consistency, version-difference checks,
  uniqueness/idempotency, exact-scope foreign keys, restrictive deletion,
  effective-pointer preservation, and Task 11/12 compatibility. The developer
  confirmed this guarded integration suite passed against the authorized
  isolated test database after migration application. It is intentionally not
  part of database-free verification; run it only with explicit test-database
  authorization and migration application to that isolated test database, for
  example
  `npm run test:agreement-amendments:db -- --allow-write --database <approved_name_test>`.

The Task 13F agent did not apply migrations or execute guarded database tests.

## Verification

### Database-free checks executed by the Task 13F agent

After the approved Task 13F corrections, the agent ran these database-free
checks in the WSL environment with the project Node runtime:

- `npm run db:validate` — passed.
- `npm run db:migration:check` — passed; verifies additive-only migration SQL,
  the two tables, one enum, reviewed indexes, restrictive foreign keys, CHECK
  constraints, and baseline/diff integration.
- `npm run lint` — passed.
- `npm run typecheck` — passed.
- `npm run test:unit` — passed, 737/737 unit tests.
- `npm run build` — passed; includes Prisma client generation and production
  Next.js compilation and route generation.
- Post-build smoke tests, `node --test tests/smoke/*.test.mjs` — passed, 3/3.
- `git diff --check` — passed with no output.

### Developer-confirmed guarded verification

The following checks were executed by the developer against the authorized
isolated test database/development environment; they were **not** executed by
the Task 13F agent:

- Guarded schema, amendment service, HTTP, and integration suites passed.
- Task 11 and Task 12 agreement regression suites passed.
- Focused Task 13E browser tests passed (2/2).
- Full desktop/mobile browser regression suite passed (24/24).
- Development database migration was applied and reported up to date.
- Manual amendment workflow passed end to end.

Following the final approved picture-comparison correction, the developer
reran the guarded agreement-readiness, amendment-service, agreement-HTTP
and amendment-HTTP integration suites. All passed.

The full desktop/mobile browser regression suite was also rerun and passed
24/24 tests. Final database-free verification passed 737/737 unit tests,
the production build and all three smoke tests.

Task 13 final acceptance verification is complete.

### Task 13F audit findings and corrections

The final technical audit identified **no blocking defects**. Two approved
non-blocking corrections were implemented:

1. **Exact amendment picture-change detection in the UI.** The tailor amendment
   UI now consumes the server-computed exact asset-identity comparison
   (`AgreementDraftReadiness.effectivePictureChanges`) instead of comparing
   picture format, dimensions, and byte size. A replacement picture with
   identical metadata is recognized as changed when its asset reference
   differs; unchanged pictures still produce the no-op result when no other
   agreement term changed. Only change booleans cross the tailor readiness
   boundary; effective internal asset IDs and provider metadata remain
   server-side, and the service-side no-op validation, authorization, and
   immutable history are unchanged. Focused service, HTTP, UI-helper, and
   submission-guard regression tests were added.
2. **Documentation freshness.** This document now reflects completed Task
   13A–13F implementation and verification, and the Task 12 historical notes
   were updated to acknowledge that amendments and change requests are now
   implemented.

Known unresolved observation:

- Intermittent development-server timing and streaming diagnostics
  (`Performance.measure` and destination-stream messages) remain under
  observation. Exact triggers are unconfirmed. No speculative fix, error
  suppression, or code-level cause was introduced; this remains an unresolved
  observation with no confirmed test failure.

## Deferred comprehensive UI/UX milestone

Core Task 13 functionality is complete. Developer feedback notes that broader
navigation remains confusing, so a dedicated comprehensive UI/UX milestone is
recorded after core functionality is complete. It covers:

- Information architecture and navigation.
- Tailor and client workflows.
- Visual hierarchy and consistent design.
- Clear, user-friendly language.
- Mobile usability and accessibility.
- End-to-end usability testing.

No Task 13 redesign was started; this milestone is tracked separately and does
not reopen Task 13 functional acceptance.

Notifications, payments, delivery, cancellation, and provider work remain
deferred to their approved later tasks (Tasks 14–18 where applicable). Task 13
makes no such changes.
