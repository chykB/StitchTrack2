# Task 11 — Agreement Data Model and Integrity Handoff

## Implementation status

Task 11A–11G are complete and verified.

Agreement draft readiness, atomic submission, idempotency,
authorized retrieval, private historical image delivery,
HTTP endpoints, and tailor/client review interfaces are implemented.

References below to deferred Task 11 services and interfaces
describe the original design handoff and are no longer outstanding.

Draft readiness is advisory. Submission independently revalidates
all requirements, including optional note constraints.

Approval, rejection, withdrawal, effective agreement selection,
change requests, and amendments remain deferred to Tasks 12 and 13.

Development-server timing and streaming diagnostics have been
observed without automated test failures. Their exact triggers
remain unconfirmed. An intermittent business-setup error also
remains under observation.

These notes record the approved Task 11 data-model decisions and the obligations
for later agreement services. They do not change the authoritative requirements
in `PRD.md`, `technical-design.md`, or `implementation-tasks.md`. This sub-task
implements only schema, constraints, migration preparation and tests.

## Draft and submitted model

- `ClothingItem` remains the single editable draft. There is no separate
  `Agreement` parent or draft table.
- A submitted proposal is one immutable `AgreementVersion` for one clothing item.
- Draft editing remains allowed after submission. Editing `ClothingItem` values
  does not modify any `AgreementVersion`.
- Submitted terms stored on `AgreementVersion`: description, optional general,
  fabric and style notes, exact `DECIMAL(12,2)` price, calendar `DATE` delivery
  date, exact `MeasurementVersion` reference, `sourceRevision`, submission
  timestamp, idempotency key and request fingerprint.
- `AgreementVersionState` contains only `SUBMITTED`. Decision states (approved,
  rejected, withdrawn) and effective-version selection belong to Task 12 and
  must be added in a later reviewed migration.
- `AgreementVersionImage` stores the exact immutable `ImageAsset` references
  presented for review, including the image kind.

## Database relationships and constraints

- `Order` has a reviewed composite unique key `[id, customerId, businessId]` so
  `AgreementVersion` can reference its order, customer and business in one
  foreign key.
- `AgreementVersion` has three restrictive composite ownership foreign keys:
  - `[orderId, customerId, businessId]` -> `Order[id, customerId, businessId]`
  - `[clothingItemId, orderId]` -> `ClothingItem[id, orderId]`
  - `[measurementVersionId, customerId]` -> `MeasurementVersion[id, customerId]`
- `AgreementVersionImage` has two restrictive composite ownership foreign keys:
  - `[agreementVersionId, clothingItemId, orderId, businessId]` ->
    `AgreementVersion[id, clothingItemId, orderId, businessId]`
  - `[assetId, clothingItemId, orderId, businessId, kind]` ->
    `ImageAsset[id, clothingItemId, orderId, businessId, kind]`
- Uniqueness and indexes:
  - `[clothingItemId, version]` gives unique positive version numbering per item.
  - `[clothingItemId, idempotencyKey]` gives idempotency-key uniqueness per item.
  - `AgreementVersion_one_submitted_per_item_key` is a partial unique index on
    `clothingItemId` where `state = 'SUBMITTED'`, so at most one pending
    submitted version exists per item.
  - `[agreementVersionId, kind]` prevents duplicate image kinds for one version.
  - `[id, clothingItemId, orderId, businessId]` is the composite key used by
    agreement image ownership.
- CHECK constraints enforce positive version numbers, positive finite prices,
  non-empty trimmed descriptions, non-negative source revisions, non-empty
  trimmed idempotency keys, and a 64-character lowercase hexadecimal request
  fingerprint.
- All foreign keys use `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`. No
  triggers were added. A database role can still issue direct SQL updates or
  deletes; application modules must expose no update or delete path for
  submitted versions, submitted images, measurement versions or image assets.

## Idempotency contract for submission services

- A required client idempotency key is unique per clothing item.
- The service computes `requestFingerprint` as a SHA-256 digest of the canonical
  submission request, including the requested terms and the mandatory expected
  draft revision and expected fabric/style asset IDs. The digest is stored in
  the 64-character lowercase hexadecimal format enforced by the schema.
- Before evaluating the current draft, the service looks up
  `[clothingItemId, idempotencyKey]` in the same transaction as submission.
- If a row exists with the same fingerprint, return that existing version
  unchanged, even if the draft has since changed. This is the identical-retry
  case.
- If a row exists with a different fingerprint, reject the request as a
  conflict (for example HTTP 409 in a later endpoint task) without modifying
  stored terms.
- The unique key guards races between concurrent requests. A concurrent retry
  that loses the insert race must re-read the existing row and apply the same
  fingerprint comparison.

## Later submission transaction obligations

The database cannot enforce some required invariants without triggers or
multi-row constraints, which are not approved. Task 11 submission services
(Task 11C and later work) must enforce them in one transaction:

1. Verify the tailor's authorization and the expected draft revision against
   the current `ClothingItem` row under an appropriate lock.
2. Require and lock both current `ClothingItemImage` pointers (`FABRIC` and
   `STYLE`) and verify the supplied expected asset IDs still match.
3. Create one `AgreementVersion` and both required `AgreementVersionImage` rows
   (`FABRIC` and `STYLE`) atomically. A failed submission must leave no partial
   agreement version or partial image association.
4. Snapshot descriptions, optional notes, exact price, calendar delivery date,
   measurement version, submission metadata, source revision and idempotency
   information from the values presented for review.
5. Allocate the next version number for the item under concurrency control; rely
   on the unique version, unique idempotency and partial pending constraints as
   final safety nets.
6. Never update or delete a submitted version, its image references, its
   measurement version or an image asset through application code.
7. Reuse unchanged picture references in later versions only by creating new
   `AgreementVersionImage` rows that reference the same immutable `ImageAsset`
   rows. Replacing a current `ClothingItemImage` pointer does not alter any
   submitted version.

## Historical measurement and image retention

- Submitted agreements reference exact immutable `MeasurementVersion` and
  `ImageAsset` rows. Restrictive foreign keys prevent deleting a referenced
  measurement version, image asset, clothing item, order or agreement version
  through cascades.
- Existing measurement behavior exposes no update or deletion path, and image
  upload/reconciliation creates new immutable `ImageAsset` rows. Replacement
  updates only the current `ClothingItemImage` pointer; superseded assets remain
  stored.
- Review of the current image code found no provider delete operation and no
  cleanup job that deletes assets or previously confirmed assets. Reconciliation
  only verifies stored bytes and may regenerate a missing preview for a
  non-terminal upload operation; it does not delete or overwrite an existing
  confirmed asset referenced by an agreement.
- Future image cleanup or retention work must implement these safeguards before
  deleting anything:
  - treat any `AgreementVersionImage` reference as a retention blocker and
    re-check all database references immediately before provider deletion;
  - coordinate with concurrent agreement submission under a row lock or durable
    deletion state so an asset cannot be claimed for deletion while a submission
    still references it;
  - preserve required agreement history and non-image evidence when a file is
    eventually eligible for deletion, as required by PRD FR-25 and its privacy
    and legal review gate;
  - record deletion outcomes durably and never report uncertain provider results
    as deleted.

No deletion or retention policy is implemented by this sub-task. Adding a
deletion state or relaxing the restrictive `ImageAsset` reference for historical
images would require a later approved task and developer decision.

## Migration verification

- `prisma/baselines/task10.prisma` is the exact committed Task 10 schema.
- `prisma/migrations/20261222000000_agreement_versions/migration.sql` is the
  additive Task 11 migration generated from that baseline, followed by the
  reviewed custom constraints block (partial unique index and six CHECK
  constraints, no triggers).
- `scripts/check-initial-migration.mjs` verifies every prior migration against
  its correct baseline, including Task 10 against `task10.prisma`, and verifies
  Task 11 against `task10.prisma` and the current schema. All verification is
  offline.

## Deferred to later tasks

This sub-task does not implement agreement submission services, HTTP endpoints,
tailor or client screens, historical image delivery, approval, rejection,
withdrawal, effective-version selection, amendments, change requests, or Task
11C and subsequent tasks.

## Subsequent implementation update

Agreement approval, rejection, withdrawal, effective-version
selection and decision history have been implemented and
verified in Task 12.

The earlier decision-related deferrals in this document reflect
the Task 11 implementation checkpoint. Formal agreement
amendments remain deferred to Task 13.
