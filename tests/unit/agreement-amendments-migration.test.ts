import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  assertAgreementAmendmentsMigration,
  withoutAgreementAmendmentStatements,
} from "../../scripts/check-agreement-amendments-migration.mjs";

const schema = readFileSync("prisma/schema.prisma", "utf8");
const baseline = readFileSync("prisma/baselines/task12.prisma", "utf8");
const migration = readFileSync(
  "prisma/migrations/20261230000000_agreement_amendments/migration.sql",
  "utf8",
);

const model = (name: string) => {
  const body = schema.match(new RegExp("model " + name + " \\{([\\s\\S]*?)\\n\\}"))?.[1];
  assert.ok(body, name + " model must exist");
  return body;
};

const removeLine = (sql: string, fragment: string) => {
  assert.ok(sql.includes(fragment), "Fixture mutation must target existing SQL: " + fragment);
  return sql.split("\n").filter((line) => !line.includes(fragment)).join("\n");
};

test("Task 13 adds change requests tied to one exact effective agreement and immutable actor and idempotency evidence", () => {
  const state = schema.match(/enum AgreementChangeRequestState \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(state, "AgreementChangeRequestState enum must exist");
  assert.deepEqual(state.trim().split(/\s+/), ["OPEN", "DECLINED", "WITHDRAWN"]);
  assert.doesNotMatch(schema, /enum AgreementAmendmentState/);
  assert.doesNotMatch(schema, /model AgreementAmendment[\s\S]*?\bstate\b/);

  const request = model("AgreementChangeRequest");
  for (const field of [
    "id",
    "businessId",
    "customerId",
    "orderId",
    "clothingItemId",
    "effectiveAgreementVersionId",
    "message",
    "state",
    "submittedByUserId",
    "clientRelationshipId",
    "resolutionReason",
    "resolvedByUserId",
    "resolvedAt",
    "idempotencyKey",
    "requestFingerprint",
    "createdAt",
  ]) {
    assert.match(request, new RegExp(field + "\\s+"), "AgreementChangeRequest." + field + " must exist");
  }
  assert.match(request, /effectiveAgreementVersionId\s+String/);
  assert.match(request, /message\s+String/);
  assert.match(request, /state\s+AgreementChangeRequestState\s+@default\(OPEN\)/);
  assert.match(request, /submittedByUserId\s+String/);
  assert.match(request, /clientRelationshipId\s+String/);
  assert.match(request, /resolutionReason\s+String\?/);
  assert.match(request, /resolvedByUserId\s+String\?/);
  assert.match(request, /resolvedAt\s+DateTime\?/);
  assert.match(request, /idempotencyKey\s+String/);
  assert.match(request, /requestFingerprint\s+String/);
  assert.match(request, /createdAt\s+DateTime\s+@default\(now\(\)\)/);
  assert.doesNotMatch(request, /updatedAt|deletedAt/);

  assert.match(
    request,
    /order\s+Order\s+@relation\(fields: \[orderId, customerId, businessId\], references: \[id, customerId, businessId\], onDelete: Restrict, onUpdate: Restrict\)/,
  );
  assert.match(
    request,
    /clothingItem\s+ClothingItem\s+@relation\(fields: \[clothingItemId, orderId\], references: \[id, orderId\], onDelete: Restrict, onUpdate: Restrict\)/,
  );
  assert.match(
    request,
    /effectiveAgreementVersion\s+AgreementVersion\s+@relation\("AgreementChangeRequestEffectiveVersion", fields: \[effectiveAgreementVersionId, businessId, customerId, orderId, clothingItemId\], references: \[id, businessId, customerId, orderId, clothingItemId\], onDelete: Restrict, onUpdate: Restrict\)/,
  );
  assert.match(
    request,
    /submittedByUser\s+User\s+@relation\("AgreementChangeRequestSubmitter", fields: \[submittedByUserId\], references: \[id\], onDelete: Restrict, onUpdate: Restrict\)/,
  );
  assert.match(
    request,
    /clientRelationship\s+ClientRelationship\s+@relation\("AgreementChangeRequestRelationship", fields: \[clientRelationshipId, businessId, customerId, submittedByUserId\], references: \[id, businessId, customerId, userId\], onDelete: Restrict, onUpdate: Restrict\)/,
  );
  assert.match(
    request,
    /resolvedByUser\s+User\?\s+@relation\("AgreementChangeRequestResolver", fields: \[resolvedByUserId\], references: \[id\], onDelete: Restrict, onUpdate: Restrict\)/,
  );
  assert.match(request, /@@unique\(\[clothingItemId, idempotencyKey\]\)/);
  assert.match(request, /@@unique\(\[id, businessId, customerId, orderId, clothingItemId\]\)/);
  assert.match(request, /@@index\(\[businessId, customerId, createdAt\]\)/);
  assert.match(request, /@@index\(\[clothingItemId, state\]\)/);
  assert.match(request, /@@index\(\[effectiveAgreementVersionId\]\)/);
  assert.match(request, /@@index\(\[submittedByUserId\]\)/);
  assert.match(request, /@@index\(\[clientRelationshipId\]\)/);
  assert.match(request, /@@index\(\[resolvedByUserId\]\)/);
});

test("Task 13 records append-only amendment links with no duplicate stored state", () => {
  const amendment = model("AgreementAmendment");
  for (const field of [
    "id",
    "businessId",
    "customerId",
    "orderId",
    "clothingItemId",
    "agreementVersionId",
    "baseAgreementVersionId",
    "changeRequestId",
    "reason",
    "recordedByUserId",
    "createdAt",
  ]) {
    assert.match(amendment, new RegExp(field + "\\s+"), "AgreementAmendment." + field + " must exist");
  }
  assert.match(amendment, /agreementVersionId\s+String\s+@unique/);
  assert.match(amendment, /baseAgreementVersionId\s+String/);
  assert.match(amendment, /changeRequestId\s+String\?/);
  assert.match(amendment, /reason\s+String/);
  assert.match(amendment, /recordedByUserId\s+String/);
  assert.match(amendment, /createdAt\s+DateTime\s+@default\(now\(\)\)/);
  assert.doesNotMatch(amendment, /state|updatedAt|deletedAt/);

  assert.match(
    amendment,
    /agreementVersion\s+AgreementVersion\s+@relation\("AgreementAmendmentReplacementVersion", fields: \[agreementVersionId, businessId, customerId, orderId, clothingItemId\], references: \[id, businessId, customerId, orderId, clothingItemId\], onDelete: Restrict, onUpdate: Restrict\)/,
  );
  assert.match(
    amendment,
    /baseAgreementVersion\s+AgreementVersion\s+@relation\("AgreementAmendmentBaseVersion", fields: \[baseAgreementVersionId, businessId, customerId, orderId, clothingItemId\], references: \[id, businessId, customerId, orderId, clothingItemId\], onDelete: Restrict, onUpdate: Restrict\)/,
  );
  assert.match(
    amendment,
    /changeRequest\s+AgreementChangeRequest\?\s+@relation\(fields: \[changeRequestId, businessId, customerId, orderId, clothingItemId\], references: \[id, businessId, customerId, orderId, clothingItemId\], onDelete: Restrict, onUpdate: Restrict\)/,
  );
  assert.match(
    amendment,
    /recordedByUser\s+User\s+@relation\("AgreementAmendmentRecorder", fields: \[recordedByUserId\], references: \[id\], onDelete: Restrict, onUpdate: Restrict\)/,
  );
  assert.match(amendment, /@@unique\(\[agreementVersionId, businessId, customerId, orderId, clothingItemId\]\)/);
  assert.match(amendment, /@@index\(\[baseAgreementVersionId\]\)/);
  assert.match(amendment, /@@index\(\[changeRequestId\]\)/);
  assert.match(amendment, /@@index\(\[recordedByUserId\]\)/);
  assert.match(amendment, /@@index\(\[businessId, customerId, createdAt\]\)/);
  assert.match(amendment, /@@index\(\[clothingItemId, baseAgreementVersionId\]\)/);
});

test("Task 13 wiring preserves existing Task 12 agreements, decisions and effective selection", () => {
  const agreement = model("AgreementVersion");
  assert.match(agreement, /effectiveForChangeRequests\s+AgreementChangeRequest\[\]\s+@relation\("AgreementChangeRequestEffectiveVersion"\)/);
  assert.match(agreement, /amendment\s+AgreementAmendment\?\s+@relation\("AgreementAmendmentReplacementVersion"\)/);
  assert.match(agreement, /amendmentsBasedOn\s+AgreementAmendment\[\]\s+@relation\("AgreementAmendmentBaseVersion"\)/);
  assert.doesNotMatch(agreement, /changeRequest|baseAgreement|reason\s+String|recordedBy/);

  assert.match(model("User"), /agreementChangeRequestsSubmitted\s+AgreementChangeRequest\[\]\s+@relation\("AgreementChangeRequestSubmitter"\)/);
  assert.match(model("User"), /agreementChangeRequestsResolved\s+AgreementChangeRequest\[\]\s+@relation\("AgreementChangeRequestResolver"\)/);
  assert.match(model("User"), /agreementAmendmentsRecorded\s+AgreementAmendment\[\]\s+@relation\("AgreementAmendmentRecorder"\)/);
  assert.match(model("ClientRelationship"), /agreementChangeRequests\s+AgreementChangeRequest\[\]\s+@relation\("AgreementChangeRequestRelationship"\)/);
  assert.match(model("Order"), /agreementChangeRequests\s+AgreementChangeRequest\[\]/);
  assert.match(model("ClothingItem"), /agreementChangeRequests\s+AgreementChangeRequest\[\]/);
  assert.match(model("ClothingItem"), /effectiveAgreementVersionId\s+String\?/);
  assert.match(model("ClothingItem"), /effectiveAgreementVersion\s+AgreementVersion\?\s+@relation\("EffectiveAgreementVersion"/);

  const states = schema.match(/enum AgreementVersionState \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(states, "AgreementVersionState must remain present");
  assert.deepEqual(states.trim().split(/\s+/), ["SUBMITTED", "APPROVED", "REJECTED", "WITHDRAWN"]);
  assert.match(model("AgreementDecision"), /outcome\s+AgreementDecisionOutcome/);
});

test("the frozen Task 12 baseline matches the committed pre-amendment schema", () => {
  for (const name of [
    "AgreementChangeRequest",
    "AgreementAmendment",
    "AgreementChangeRequestState",
    "AgreementAmendmentState",
    "AgreementChangeRequestSubmitter",
  ]) {
    assert.doesNotMatch(baseline, new RegExp(name), "Task 12 baseline must not contain " + name);
  }
  assert.match(baseline, /enum AgreementVersionState \{\s*SUBMITTED\s*APPROVED\s*REJECTED\s*WITHDRAWN\s*\}/);
  assert.match(baseline, /model AgreementDecision\s*\{/);
  assert.match(baseline, /effectiveAgreementVersionId\s+String\?/);
  assert.match(baseline, /effectiveForClothingItems\s+ClothingItem\[\]\s+@relation\("EffectiveAgreementVersion"\)/);
  assert.doesNotMatch(baseline, /AgreementVersionState_placeholder/);
});

test("the prepared agreement-amendments migration is one additive verified migration", () => {
  assertAgreementAmendmentsMigration(migration);
  assert.doesNotMatch(migration, /[ \t]+$/m);
  assert.doesNotMatch(migration, /\bCREATE TRIGGER\b|\bDROP\s+(?:TABLE|COLUMN|INDEX|CONSTRAINT|TYPE)\b/i);
  assert.doesNotMatch(migration, /\b(?:INSERT INTO|UPDATE "|DELETE FROM|TRUNCATE)\b/);
  assert.doesNotMatch(migration, /ALTER TABLE "(?:AgreementVersion|AgreementDecision|ClothingItem|Order|User|ClientRelationship)"/);
  assert.doesNotMatch(migration, /AgreementVersion_one_submitted_per_item_key/);
  assert.doesNotMatch(migration, /ALTER TYPE/);

  assert.match(migration, /CREATE TYPE "AgreementChangeRequestState" AS ENUM \('OPEN', 'DECLINED', 'WITHDRAWN'\);/);
  assert.equal((migration.match(/CREATE TYPE /g) || []).length, 1);
  assert.equal((migration.match(/CREATE TABLE /g) || []).length, 2);
  assert.equal((migration.match(/CREATE (?:UNIQUE )?INDEX /g) || []).length, 15);
  assert.equal((migration.match(/CREATE UNIQUE INDEX /g) || []).length, 4);
  assert.equal((migration.match(/ADD CONSTRAINT "[^"]+" FOREIGN KEY/g) || []).length, 10);
  assert.equal((migration.match(/ON DELETE RESTRICT ON UPDATE RESTRICT/g) || []).length, 10);
  assert.equal((migration.match(/WHERE /g) || []).length, 0);

  assert.match(migration, /"state" "AgreementChangeRequestState" NOT NULL DEFAULT 'OPEN'/);
  assert.match(migration, /"changeRequestId" TEXT,/);
  assert.match(migration, /"effectiveAgreementVersionId" TEXT NOT NULL/);
  assert.match(migration, /"agreementVersionId" TEXT NOT NULL/);
  assert.match(migration, /"baseAgreementVersionId" TEXT NOT NULL/);
  assert.doesNotMatch(migration, /AgreementAmendment[\s\S]*"state" "AgreementChangeRequestState"/);
  assert.match(
    migration,
    /ALTER TABLE "AgreementChangeRequest" ADD CONSTRAINT "AgreementChangeRequest_message_check" CHECK/,
  );
  assert.match(
    migration,
    /ALTER TABLE "AgreementChangeRequest" ADD CONSTRAINT "AgreementChangeRequest_resolution_state_check" CHECK/,
  );
  assert.match(
    migration,
    /ALTER TABLE "AgreementChangeRequest" ADD CONSTRAINT "AgreementChangeRequest_resolution_reason_check" CHECK/,
  );
  assert.match(
    migration,
    /ALTER TABLE "AgreementAmendment" ADD CONSTRAINT "AgreementAmendment_reason_check" CHECK/,
  );
  assert.match(
    migration,
    /ALTER TABLE "AgreementAmendment" ADD CONSTRAINT "AgreementAmendment_versions_differ_check" CHECK/,
  );
  for (const field of ["message", "reason", "resolutionReason"]) {
    assert.ok(
      migration.includes(`"${field}" ~ '[^[:space:]]'`),
      `Task 13 ${field} checks must contain a non-whitespace character, rejecting every whitespace-only value.`,
    );
    assert.ok(
      !migration.includes(`btrim("${field}")`),
      `Task 13 ${field} checks must not rely on btrim(), which accepts tabs and newlines as nonblank.`,
    );
  }

  const generatedOnly = withoutAgreementAmendmentStatements(migration);
  assert.match(generatedOnly, /CREATE TABLE "AgreementChangeRequest"/);
  assert.match(generatedOnly, /CREATE TABLE "AgreementAmendment"/);
  assert.doesNotMatch(
    generatedOnly,
    /Task 13 custom integrity constraints|AgreementChangeRequest_message_check|AgreementAmendment_reason_check/,
  );
});

for (const [name, sql] of [
  ["a destructive table drop", migration + '\nDROP TABLE "AgreementAmendment";'],
  ["a truncate", migration + '\nTRUNCATE "AgreementChangeRequest";'],
  ["a data deletion", migration + '\nDELETE FROM "AgreementVersion";'],
  ["a data rewrite", migration + '\nUPDATE "ClothingItem" SET "description" = "description";'],
  ["a cascading deletion", migration.replace("ON DELETE RESTRICT", "ON DELETE CASCADE")],
  ["a cascading update", migration.replace("ON UPDATE RESTRICT", "ON UPDATE CASCADE")],
  [
    "a database trigger",
    migration + '\nCREATE TRIGGER "AgreementAmendment_lock" BEFORE UPDATE ON "AgreementAmendment" FOR EACH ROW EXECUTE FUNCTION lock_amendment();',
  ],
  [
    "a missing change-request state enum",
    removeLine(migration, 'CREATE TYPE "AgreementChangeRequestState" AS ENUM'),
  ],
  [
    "an extra amendment state enum",
    migration + '\nCREATE TYPE "AgreementAmendmentState" AS ENUM (\'PROPOSED\');',
  ],
  [
    "an alter of an existing lifecycle enum",
    migration + '\nALTER TYPE "AgreementVersionState" ADD VALUE \'AMENDED\';',
  ],
  [
    "an alteration of an existing immutable agreement table",
    migration + '\nALTER TABLE "AgreementVersion" ADD COLUMN "amendmentReason" TEXT;',
  ],
  [
    "a missing change-request table",
    migration.replace(/CREATE TABLE "AgreementChangeRequest" \([\s\S]*?\n\);\n?/, ""),
  ],
  [
    "a missing amendment table",
    migration.replace(/CREATE TABLE "AgreementAmendment" \([\s\S]*?\n\);\n?/, ""),
  ],
  [
    "a nullable change-request action",
    migration.replace('"message" TEXT NOT NULL,', '"message" TEXT,'),
  ],
  [
    "a missing effective agreement reference",
    removeLine(migration, '"effectiveAgreementVersionId" TEXT NOT NULL,'),
  ],
  [
    "a default state other than open",
    migration.replace(
      `"state" "AgreementChangeRequestState" NOT NULL DEFAULT 'OPEN'`,
      `"state" "AgreementChangeRequestState" NOT NULL DEFAULT 'DECLINED'`,
    ),
  ],
  [
    "a missing amendment replacement uniqueness index",
    removeLine(migration, 'CREATE UNIQUE INDEX "AgreementAmendment_agreementVersionId_key"'),
  ],
  [
    "a missing change-request idempotency uniqueness index",
    removeLine(migration, 'CREATE UNIQUE INDEX "AgreementChangeRequest_clothingItemId_idempotencyKey_key"'),
  ],
  [
    "a missing change-request scope uniqueness index",
    removeLine(migration, 'CREATE UNIQUE INDEX "AgreementChangeRequest_id_businessId_customerId_orderId_clo_key"'),
  ],
  [
    "a missing amendment scope uniqueness index",
    removeLine(migration, 'CREATE UNIQUE INDEX "AgreementAmendment_agreementVersionId_businessId_customerId_key"'),
  ],
  [
    "a missing change-request effective-version index",
    removeLine(migration, 'CREATE INDEX "AgreementChangeRequest_effectiveAgreementVersionId_idx"'),
  ],
  [
    "a missing amendment base-version index",
    removeLine(migration, 'CREATE INDEX "AgreementAmendment_baseAgreementVersionId_idx"'),
  ],
  [
    "a missing change-request order/shipping scope index",
    removeLine(migration, 'CREATE INDEX "AgreementChangeRequest_clothingItemId_state_idx"'),
  ],
  [
    "a missing amendment change-request index",
    removeLine(migration, 'CREATE INDEX "AgreementAmendment_changeRequestId_idx"'),
  ],
  [
    "a missing change-request to order foreign key",
    removeLine(migration, 'ADD CONSTRAINT "AgreementChangeRequest_orderId_customerId_businessId_fkey"'),
  ],
  [
    "a missing change-request to item foreign key",
    removeLine(migration, 'ADD CONSTRAINT "AgreementChangeRequest_clothingItemId_orderId_fkey"'),
  ],
  [
    "a missing change-request effective-version foreign key",
    removeLine(migration, 'ADD CONSTRAINT "AgreementChangeRequest_effectiveAgreementVersionId_busines_fkey"'),
  ],
  [
    "a missing change-request submitter foreign key",
    removeLine(migration, 'ADD CONSTRAINT "AgreementChangeRequest_submittedByUserId_fkey"'),
  ],
  [
    "a missing change-request relationship foreign key",
    removeLine(migration, 'ADD CONSTRAINT "AgreementChangeRequest_clientRelationshipId_businessId_cus_fkey"'),
  ],
  [
    "a missing change-request resolver foreign key",
    removeLine(migration, 'ADD CONSTRAINT "AgreementChangeRequest_resolvedByUserId_fkey"'),
  ],
  [
    "a missing amendment replacement foreign key",
    removeLine(migration, 'ADD CONSTRAINT "AgreementAmendment_agreementVersionId_businessId_customerI_fkey"'),
  ],
  [
    "a missing amendment base foreign key",
    removeLine(migration, 'ADD CONSTRAINT "AgreementAmendment_baseAgreementVersionId_businessId_custo_fkey"'),
  ],
  [
    "a missing amendment change-request foreign key",
    removeLine(migration, 'ADD CONSTRAINT "AgreementAmendment_changeRequestId_businessId_customerId_o_fkey"'),
  ],
  [
    "a missing amendment recorder foreign key",
    removeLine(migration, 'ADD CONSTRAINT "AgreementAmendment_recordedByUserId_fkey"'),
  ],
  [
    "a change-request scope omitting the clothing item",
    migration.replace(
      'FOREIGN KEY ("effectiveAgreementVersionId", "businessId", "customerId", "orderId", "clothingItemId") REFERENCES "AgreementVersion"("id", "businessId", "customerId", "orderId", "clothingItemId")',
      'FOREIGN KEY ("effectiveAgreementVersionId", "businessId", "customerId", "orderId") REFERENCES "AgreementVersion"("id", "businessId", "customerId", "orderId")',
    ),
  ],
  [
    "a relationship foreign key omitting the submitting identity",
    migration.replace(
      'FOREIGN KEY ("clientRelationshipId", "businessId", "customerId", "submittedByUserId") REFERENCES "ClientRelationship"("id", "businessId", "customerId", "userId")',
      'FOREIGN KEY ("clientRelationshipId") REFERENCES "ClientRelationship"("id")',
    ),
  ],
  [
    "an amendment scope omitting the business",
    migration.replace(
      'FOREIGN KEY ("agreementVersionId", "businessId", "customerId", "orderId", "clothingItemId") REFERENCES "AgreementVersion"("id", "businessId", "customerId", "orderId", "clothingItemId")',
      'FOREIGN KEY ("agreementVersionId", "customerId", "orderId", "clothingItemId") REFERENCES "AgreementVersion"("id", "customerId", "orderId", "clothingItemId")',
    ),
  ],
  [
    "an amendment link omitting the item scope",
    migration.replace(
      'FOREIGN KEY ("changeRequestId", "businessId", "customerId", "orderId", "clothingItemId") REFERENCES "AgreementChangeRequest"("id", "businessId", "customerId", "orderId", "clothingItemId")',
      'FOREIGN KEY ("changeRequestId") REFERENCES "AgreementChangeRequest"("id")',
    ),
  ],
  [
    "a missing change-request message check",
    removeLine(migration, 'ADD CONSTRAINT "AgreementChangeRequest_message_check"'),
  ],
  [
    "a missing change-request resolution-state check",
    removeLine(migration, 'ADD CONSTRAINT "AgreementChangeRequest_resolution_state_check"'),
  ],
  [
    "a missing change-request resolution-reason check",
    removeLine(migration, 'ADD CONSTRAINT "AgreementChangeRequest_resolution_reason_check"'),
  ],
  [
    "a missing amendment reason check",
    removeLine(migration, 'ADD CONSTRAINT "AgreementAmendment_reason_check"'),
  ],
  [
    "a missing amendment version-difference check",
    removeLine(migration, 'ADD CONSTRAINT "AgreementAmendment_versions_differ_check"'),
  ],
  [
    "a blank change-request message accepted",
    migration.replace(`"message" ~ '[^[:space:]]'`, 'char_length("message") >= 0'),
  ],
  [
    "a message check accepting only spaces but not tabs",
    migration.replace(`"message" ~ '[^[:space:]]'`, `"message" ~ '[^ ]'`),
  ],
  [
    "the trimmed message check restored",
    migration.replace(`"message" ~ '[^[:space:]]'`, 'char_length(btrim("message")) > 0'),
  ],
  [
    "an unbounded change-request message",
    migration.replace('char_length("message") <= 500', 'char_length("message") >= 0'),
  ],
  [
    "a larger change-request message limit",
    migration.replace('char_length("message") <= 500', 'char_length("message") <= 501'),
  ],
  [
    "an open request carrying resolution metadata",
    migration.replace(
      `("state" = 'OPEN' AND "resolvedByUserId" IS NULL AND "resolvedAt" IS NULL AND "resolutionReason" IS NULL)`,
      `("state" = 'OPEN' AND "resolvedByUserId" IS NULL AND "resolvedAt" IS NULL)`,
    ),
  ],
  [
    "a terminal request without a resolver actor",
    migration.replace(
      `OR ("state" = 'DECLINED' AND "resolvedByUserId" IS NOT NULL AND "resolvedAt" IS NOT NULL)`,
      `OR ("state" = 'DECLINED' AND "resolvedAt" IS NOT NULL)`,
    ),
  ],
  [
    "a terminal request without a resolution timestamp",
    migration.replace(
      `OR ("state" = 'DECLINED' AND "resolvedByUserId" IS NOT NULL AND "resolvedAt" IS NOT NULL)`,
      `OR ("state" = 'DECLINED' AND "resolvedByUserId" IS NOT NULL)`,
    ),
  ],
  [
    "a withdrawn request carrying a reason",
    migration.replace(
      `OR ("state" = 'WITHDRAWN' AND "resolvedByUserId" IS NOT NULL AND "resolvedAt" IS NOT NULL AND "resolutionReason" IS NULL)`,
      `OR ("state" = 'WITHDRAWN' AND "resolvedByUserId" IS NOT NULL AND "resolvedAt" IS NOT NULL)`,
    ),
  ],
  [
    "a blank decline reason accepted",
    migration.replace(
      `"resolutionReason" IS NULL\n    OR ("resolutionReason" ~ '[^[:space:]]' AND char_length("resolutionReason") <= 500)`,
      `"resolutionReason" IS NULL\n    OR char_length("resolutionReason") >= 0`,
    ),
  ],
  [
    "an unbounded decline reason",
    migration.replace('char_length("resolutionReason") <= 500', 'char_length("resolutionReason") >= 0'),
  ],
  [
    "a blank amendment reason accepted",
    migration.replace(`"reason" ~ '[^[:space:]]'`, 'char_length("reason") >= 0'),
  ],
  [
    "the trimmed amendment reason check restored",
    migration.replace(`"reason" ~ '[^[:space:]]'`, 'char_length(btrim("reason")) > 0'),
  ],
  [
    "an unbounded amendment reason",
    migration.replace('char_length("reason") <= 500', 'char_length("reason") >= 0'),
  ],
  [
    "a larger amendment reason limit",
    migration.replace('char_length("reason") <= 500', 'char_length("reason") <= 501'),
  ],
  [
    "an amendment replacing its own base version",
    migration.replace(
      `"agreementVersionId" <> "baseAgreementVersionId"`,
      `"agreementVersionId" = "baseAgreementVersionId"`,
    ),
  ],
  [
    "an existing pending-version partial index replacement",
    migration + '\nDROP INDEX "AgreementVersion_one_submitted_per_item_key";',
  ],
  [
    "an unreviewed extra custom statement",
    migration + '\nALTER TABLE "AgreementAmendment" ADD CONSTRAINT "AgreementAmendment_extra_check" CHECK ("reason" <> \'x\');',
  ],
  [
    "a duplicated custom block marker",
    migration + '\n-- Task 13 custom integrity constraints.\n',
  ],
  [
    "a missing custom block marker",
    removeLine(migration, "-- Task 13 custom integrity constraints."),
  ],
]) {
  test("independent agreement-amendments migration check rejects " + name, () => {
    // Fixture strings only; never mutate migrations or connect to PostgreSQL.
    assert.throws(() => assertAgreementAmendmentsMigration(sql));
  });
}
