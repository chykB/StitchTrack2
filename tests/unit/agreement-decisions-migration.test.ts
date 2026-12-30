import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  assertAgreementDecisionsMigration,
  withoutAgreementDecisionStatements,
} from "../../scripts/check-agreement-decisions-migration.mjs";

const schema = readFileSync("prisma/schema.prisma", "utf8");
const baseline = readFileSync("prisma/baselines/task11.prisma", "utf8");
const migration = readFileSync(
  "prisma/migrations/20261223000000_agreement_decisions/migration.sql",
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

test("Task 12 extends lifecycle states and records one immutable decision per agreement version", () => {
  const state = schema.match(/enum AgreementVersionState \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(state, "AgreementVersionState enum must exist");
  assert.deepEqual(state.trim().split(/\s+/), ["SUBMITTED", "APPROVED", "REJECTED", "WITHDRAWN"]);

  const outcome = schema.match(/enum AgreementDecisionOutcome \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(outcome, "AgreementDecisionOutcome enum must exist");
  assert.deepEqual(outcome.trim().split(/\s+/), ["APPROVED", "REJECTED", "WITHDRAWN"]);

  const actorType = schema.match(/enum AgreementDecisionActorType \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(actorType, "AgreementDecisionActorType enum must exist");
  assert.deepEqual(actorType.trim().split(/\s+/), ["CLIENT", "TAILOR"]);

  const decision = model("AgreementDecision");
  for (const field of [
    "id",
    "agreementVersionId",
    "businessId",
    "customerId",
    "orderId",
    "clothingItemId",
    "outcome",
    "actorType",
    "actorUserId",
    "clientRelationshipId",
    "reason",
    "decidedAt",
  ]) {
    assert.match(decision, new RegExp(field + "\\s+"), "AgreementDecision." + field + " must exist");
  }
  assert.match(decision, /agreementVersionId\s+String\s+@unique/);
  assert.match(decision, /outcome\s+AgreementDecisionOutcome/);
  assert.match(decision, /actorType\s+AgreementDecisionActorType/);
  assert.match(decision, /clientRelationshipId\s+String\?/);
  assert.match(decision, /reason\s+String\?/);
  assert.match(decision, /decidedAt\s+DateTime\s+@default\(now\(\)\)/);
  assert.doesNotMatch(decision, /updatedAt|deletedAt/);

  assert.match(
    decision,
    /agreementVersion\s+AgreementVersion\s+@relation\(fields: \[agreementVersionId, businessId, customerId, orderId, clothingItemId\], references: \[id, businessId, customerId, orderId, clothingItemId\], onDelete: Restrict, onUpdate: Restrict\)/,
  );
  assert.match(
    decision,
    /actorUser\s+User\s+@relation\(fields: \[actorUserId\], references: \[id\], onDelete: Restrict, onUpdate: Restrict\)/,
  );
  assert.match(
    decision,
    /clientRelationship\s+ClientRelationship\?\s+@relation\(fields: \[clientRelationshipId, businessId, customerId, actorUserId\], references: \[id, businessId, customerId, userId\], onDelete: Restrict, onUpdate: Restrict\)/,
  );
  assert.match(decision, /@@unique\(\[agreementVersionId, businessId, customerId, orderId, clothingItemId\]\)/);
  assert.match(decision, /@@index\(\[businessId, customerId, decidedAt\]\)/);
  assert.match(decision, /@@index\(\[actorUserId\]\)/);
  assert.match(decision, /@@index\(\[clientRelationshipId\]\)/);

  assert.match(model("AgreementVersion"), /decision\s+AgreementDecision\?/);
  assert.match(model("User"), /agreementDecisions\s+AgreementDecision\[\]/);
  assert.match(model("ClientRelationship"), /agreementDecisions\s+AgreementDecision\[\]/);
});

test("Task 12 binds effective selection and decision scope to exact immutable ownership", () => {
  const item = model("ClothingItem");
  assert.match(item, /effectiveAgreementVersionId\s+String\?/);
  assert.match(
    item,
    /effectiveAgreementVersion\s+AgreementVersion\?\s+@relation\("EffectiveAgreementVersion", fields: \[effectiveAgreementVersionId, id, orderId, customerId\], references: \[id, clothingItemId, orderId, customerId\], onDelete: Restrict, onUpdate: Restrict\)/,
  );
  assert.match(item, /@@index\(\[effectiveAgreementVersionId\]\)/);

  const agreement = model("AgreementVersion");
  assert.match(agreement, /@@unique\(\[id, businessId, customerId, orderId, clothingItemId\]\)/);
  assert.match(agreement, /@@unique\(\[id, clothingItemId, orderId, customerId\]\)/);
  assert.match(agreement, /effectiveForClothingItems\s+ClothingItem\[\]\s+@relation\("EffectiveAgreementVersion"\)/);

  const relationship = model("ClientRelationship");
  assert.match(relationship, /@@unique\(\[id, businessId, customerId, userId\]\)/);
});

test("the frozen Task 11 baseline predates decisions and preserves the committed Task 11 schema", () => {
  for (const name of [
    "AgreementDecision",
    "AgreementDecisionOutcome",
    "AgreementDecisionActorType",
    "effectiveAgreementVersionId",
  ]) {
    assert.doesNotMatch(baseline, new RegExp(name), "Task 11 baseline must not contain " + name);
  }
  const state = baseline.match(/enum AgreementVersionState \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(state, "Task 11 baseline must contain AgreementVersionState");
  assert.deepEqual(state.trim().split(/\s+/), ["SUBMITTED"]);
  assert.match(baseline, /model AgreementVersion\s*\{/);
  assert.match(baseline, /model AgreementVersionImage\s*\{/);
  assert.match(baseline, /@@unique\(\[id, clothingItemId, orderId, businessId\]\)/);
  assert.doesNotMatch(baseline, /enum AgreementDecision/);
});

test("the prepared agreement-decisions migration is one additive verified migration", () => {
  assertAgreementDecisionsMigration(migration);
  assert.doesNotMatch(migration, /[ \t]+$/m);
  assert.doesNotMatch(migration, /\bCREATE TRIGGER\b|\bDROP\s+(?:TABLE|COLUMN|INDEX|CONSTRAINT|TYPE)\b/i);
  assert.doesNotMatch(migration, /\b(?:INSERT INTO|UPDATE "|DELETE FROM|TRUNCATE)\b/);
  assert.doesNotMatch(migration, /ALTER TABLE "AgreementVersion"/);
  assert.doesNotMatch(migration, /AgreementVersion_one_submitted_per_item_key/);

  assert.match(migration, /CREATE TYPE "AgreementDecisionOutcome" AS ENUM \('APPROVED', 'REJECTED', 'WITHDRAWN'\);/);
  assert.match(migration, /CREATE TYPE "AgreementDecisionActorType" AS ENUM \('CLIENT', 'TAILOR'\);/);
  for (const state of ["APPROVED", "REJECTED", "WITHDRAWN"]) {
    assert.match(migration, new RegExp(`ALTER TYPE "AgreementVersionState" ADD VALUE '${state}';`));
  }
  assert.equal((migration.match(/"AgreementVersionState"/g) || []).length, 3);
  assert.equal((migration.match(/CREATE TABLE /g) || []).length, 1);
  assert.equal((migration.match(/CREATE (?:UNIQUE )?INDEX /g) || []).length, 9);
  assert.equal((migration.match(/ADD CONSTRAINT "[^"]+" FOREIGN KEY/g) || []).length, 4);
  assert.equal((migration.match(/ON DELETE RESTRICT ON UPDATE RESTRICT/g) || []).length, 4);
  assert.equal((migration.match(/WHERE /g) || []).length, 0);

  assert.match(
    migration,
    /ALTER TABLE "ClothingItem" ADD COLUMN\s+"effectiveAgreementVersionId" TEXT;/,
  );
  assert.match(migration, /"clientRelationshipId" TEXT,/);
  assert.match(migration, /"reason" TEXT,/);
  assert.match(migration, /"decidedAt" TIMESTAMP\(3\) NOT NULL DEFAULT CURRENT_TIMESTAMP/);
  assert.match(
    migration,
    /ALTER TABLE "AgreementDecision" ADD CONSTRAINT "AgreementDecision_actor_outcome_relationship_check" CHECK/,
  );
  assert.match(
    migration,
    /ALTER TABLE "AgreementDecision" ADD CONSTRAINT "AgreementDecision_reason_check" CHECK/,
  );
  assert.ok(
    migration.includes(`"reason" ~ '[^[:space:]]'`),
    "Task 12 reasons must contain a non-whitespace character, rejecting every whitespace-only value.",
  );
  assert.ok(
    !migration.includes(`btrim("reason")`),
    "Task 12 reasons must not rely on btrim(), which accepts tabs and newlines as nonblank.",
  );

  const generatedOnly = withoutAgreementDecisionStatements(migration);
  assert.match(generatedOnly, /CREATE TABLE "AgreementDecision"/);
  assert.doesNotMatch(
    generatedOnly,
    /Task 12 custom integrity constraints|AgreementDecision_actor_outcome_relationship_check|AgreementDecision_reason_check/,
  );
});

for (const [name, sql] of [
  ["a destructive table drop", migration + '\nDROP TABLE "AgreementDecision";'],
  ["a truncate", migration + '\nTRUNCATE "AgreementVersion";'],
  ["a data deletion", migration + '\nDELETE FROM "AgreementVersion";'],
  ["a data rewrite", migration + '\nUPDATE "ClothingItem" SET "description" = "description";'],
  ["a cascading deletion", migration.replace("ON DELETE RESTRICT", "ON DELETE CASCADE")],
  ["a cascading update", migration.replace("ON UPDATE RESTRICT", "ON UPDATE CASCADE")],
  [
    "a database trigger",
    migration + '\nCREATE TRIGGER "AgreementDecision_lock" BEFORE UPDATE ON "AgreementDecision" FOR EACH ROW EXECUTE FUNCTION lock_decision();',
  ],
  [
    "a missing agreement outcome enum",
    removeLine(migration, 'CREATE TYPE "AgreementDecisionActorType" AS ENUM'),
  ],
  [
    "a missing approved lifecycle state",
    removeLine(migration, `ALTER TYPE "AgreementVersionState" ADD VALUE 'APPROVED';`),
  ],
  [
    "using a new lifecycle label later in the migration",
    migration + `\nALTER TABLE "AgreementVersion" ALTER COLUMN "state" SET DEFAULT 'APPROVED';`,
  ],
  [
    "a non-null effective pointer default",
    migration.replace(
      '"effectiveAgreementVersionId" TEXT;',
      '"effectiveAgreementVersionId" TEXT NOT NULL;',
    ),
  ],
  [
    "a missing decision uniqueness index",
    removeLine(migration, 'CREATE UNIQUE INDEX "AgreementDecision_agreementVersionId_key"'),
  ],
  [
    "a missing decision scope uniqueness index",
    removeLine(migration, 'CREATE UNIQUE INDEX "AgreementDecision_agreementVersionId_businessId_customerId__key"'),
  ],
  [
    "a missing effective pointer index",
    removeLine(migration, 'CREATE INDEX "ClothingItem_effectiveAgreementVersionId_idx"'),
  ],
  [
    "a missing client relationship exact-scope key",
    removeLine(migration, 'CREATE UNIQUE INDEX "ClientRelationship_id_businessId_customerId_userId_key"'),
  ],
  [
    "a missing agreement decision scope key",
    removeLine(migration, 'CREATE UNIQUE INDEX "AgreementVersion_id_businessId_customerId_orderId_clothingI_key"'),
  ],
  [
    "a missing effective agreement scope key",
    removeLine(migration, 'CREATE UNIQUE INDEX "AgreementVersion_id_clothingItemId_orderId_customerId_key"'),
  ],
  [
    "a missing effective agreement foreign key",
    removeLine(migration, 'ADD CONSTRAINT "ClothingItem_effectiveAgreementVersionId_id_orderId_custom_fkey"'),
  ],
  [
    "an effective pointer missing the customer scope",
    migration.replace(
      'FOREIGN KEY ("effectiveAgreementVersionId", "id", "orderId", "customerId") REFERENCES "AgreementVersion"("id", "clothingItemId", "orderId", "customerId")',
      'FOREIGN KEY ("effectiveAgreementVersionId", "id", "orderId") REFERENCES "AgreementVersion"("id", "clothingItemId", "orderId")',
    ),
  ],
  [
    "a missing decision agreement scope foreign key",
    removeLine(migration, 'ADD CONSTRAINT "AgreementDecision_agreementVersionId_businessId_customerId_fkey"'),
  ],
  [
    "a decision scope omitting the business",
    migration.replace(
      'FOREIGN KEY ("agreementVersionId", "businessId", "customerId", "orderId", "clothingItemId") REFERENCES "AgreementVersion"("id", "businessId", "customerId", "orderId", "clothingItemId")',
      'FOREIGN KEY ("agreementVersionId", "customerId", "orderId", "clothingItemId") REFERENCES "AgreementVersion"("id", "customerId", "orderId", "clothingItemId")',
    ),
  ],
  [
    "a missing actor user foreign key",
    removeLine(migration, 'ADD CONSTRAINT "AgreementDecision_actorUserId_fkey"'),
  ],
  [
    "a missing client relationship scope foreign key",
    removeLine(migration, 'ADD CONSTRAINT "AgreementDecision_clientRelationshipId_businessId_customer_fkey"'),
  ],
  [
    "a client relationship foreign key omitting the actor identity",
    migration.replace(
      'FOREIGN KEY ("clientRelationshipId", "businessId", "customerId", "actorUserId") REFERENCES "ClientRelationship"("id", "businessId", "customerId", "userId")',
      'FOREIGN KEY ("clientRelationshipId") REFERENCES "ClientRelationship"("id")',
    ),
  ],
  [
    "a missing actor outcome relationship check",
    removeLine(migration, 'ADD CONSTRAINT "AgreementDecision_actor_outcome_relationship_check"'),
  ],
  [
    "a missing reason check",
    removeLine(migration, 'ADD CONSTRAINT "AgreementDecision_reason_check"'),
  ],
  [
    "a withdrawal without a client relationship",
    migration.replace(
      `OR ("outcome" = 'WITHDRAWN' AND "actorType" = 'TAILOR' AND "clientRelationshipId" IS NULL)`,
      `OR ("outcome" = 'WITHDRAWN' AND "actorType" = 'TAILOR')`,
    ),
  ],
  [
    "a client outcome without a client relationship",
    migration.replace(
      `"clientRelationshipId" IS NOT NULL)`,
      `"clientRelationshipId" IS NOT NULL) OR ("outcome" = 'APPROVED' AND "actorType" = 'CLIENT')`,
    ),
  ],
  [
    "a tailor-approved agreement",
    migration.replace(
      `"actorType" = 'CLIENT' AND "clientRelationshipId" IS NOT NULL)`,
      `"actorType" = 'TAILOR' AND "clientRelationshipId" IS NOT NULL)`,
    ),
  ],
  [
    "an approval with a reason",
    migration.replace(
      `("outcome" = 'APPROVED' AND "reason" IS NULL)`,
      `("outcome" = 'APPROVED')`,
    ),
  ],
  [
    "a withdrawal without a reason",
    migration.replace(
      `OR ("outcome" = 'WITHDRAWN' AND "reason" IS NOT NULL)`,
      `OR ("outcome" = 'WITHDRAWN')`,
    ),
  ],
  [
    "a blank reason accepted",
    migration.replace(
      `"reason" ~ '[^[:space:]]'`,
      'char_length("reason") >= 0',
    ),
  ],
  [
    "only spaces rejected while tabs and newlines are accepted",
    migration.replace(
      `"reason" ~ '[^[:space:]]'`,
      `"reason" ~ '[^ ]'`,
    ),
  ],
  [
    "the previous trimmed reason check restored",
    migration.replace(
      `"reason" ~ '[^[:space:]]'`,
      'char_length(btrim("reason")) > 0',
    ),
  ],
  [
    "an unbounded reason",
    migration.replace('char_length("reason") <= 500', 'char_length("reason") >= 0'),
  ],
  [
    "a larger reason limit",
    migration.replace('char_length("reason") <= 500', 'char_length("reason") <= 501'),
  ],
  [
    "an existing pending-version partial index replacement",
    migration + '\nDROP INDEX "AgreementVersion_one_submitted_per_item_key";',
  ],
  [
    "an unreviewed extra custom statement",
    migration + '\nALTER TABLE "AgreementDecision" ADD CONSTRAINT "AgreementDecision_extra_check" CHECK ("reason" <> \'x\');',
  ],
  [
    "a duplicated custom block marker",
    migration + '\n-- Task 12 custom integrity constraints.\n',
  ],
  [
    "a missing custom block marker",
    removeLine(migration, "-- Task 12 custom integrity constraints."),
  ],
]) {
  test("independent agreement-decisions migration check rejects " + name, () => {
    // Fixture strings only; never mutate migrations or connect to PostgreSQL.
    assert.throws(() => assertAgreementDecisionsMigration(sql));
  });
}
