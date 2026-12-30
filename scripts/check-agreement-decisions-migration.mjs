import assert from "node:assert/strict";

const MARKER = "-- Task 12 custom integrity constraints.";

const CHECK_CONSTRAINTS = [
  "AgreementDecision_actor_outcome_relationship_check",
  "AgreementDecision_reason_check",
];

const GENERATED_INDEXES = [
  'CREATE UNIQUE INDEX "AgreementDecision_agreementVersionId_key" ON "AgreementDecision"("agreementVersionId");',
  'CREATE INDEX "AgreementDecision_businessId_customerId_decidedAt_idx" ON "AgreementDecision"("businessId", "customerId", "decidedAt");',
  'CREATE INDEX "AgreementDecision_actorUserId_idx" ON "AgreementDecision"("actorUserId");',
  'CREATE INDEX "AgreementDecision_clientRelationshipId_idx" ON "AgreementDecision"("clientRelationshipId");',
  'CREATE UNIQUE INDEX "AgreementDecision_agreementVersionId_businessId_customerId__key" ON "AgreementDecision"("agreementVersionId", "businessId", "customerId", "orderId", "clothingItemId");',
  'CREATE INDEX "ClothingItem_effectiveAgreementVersionId_idx" ON "ClothingItem"("effectiveAgreementVersionId");',
  'CREATE UNIQUE INDEX "ClientRelationship_id_businessId_customerId_userId_key" ON "ClientRelationship"("id", "businessId", "customerId", "userId");',
  'CREATE UNIQUE INDEX "AgreementVersion_id_businessId_customerId_orderId_clothingI_key" ON "AgreementVersion"("id", "businessId", "customerId", "orderId", "clothingItemId");',
  'CREATE UNIQUE INDEX "AgreementVersion_id_clothingItemId_orderId_customerId_key" ON "AgreementVersion"("id", "clothingItemId", "orderId", "customerId");',
];

const ENUM_ADDITIONS = [
  'ALTER TYPE "AgreementVersionState" ADD VALUE \'APPROVED\';',
  'ALTER TYPE "AgreementVersionState" ADD VALUE \'REJECTED\';',
  'ALTER TYPE "AgreementVersionState" ADD VALUE \'WITHDRAWN\';',
];

// The Prisma schema cannot express CHECK constraints. The offline diff
// comparison removes only this independently verified custom block and never
// connects to PostgreSQL.
export function withoutAgreementDecisionStatements(sql) {
  const normalized = sql.replaceAll("\r\n", "\n");
  const markerIndex = normalized.indexOf(MARKER);
  return markerIndex === -1 ? normalized : normalized.slice(0, markerIndex);
}

// Independent invariants for the prepared Task 12 migration. The complete
// Prisma diff comparison still runs separately; this never connects to PostgreSQL.
export function assertAgreementDecisionsMigration(sql) {
  const normalized = sql.replaceAll("\r\n", "\n");
  assert.equal(
    normalized.indexOf(MARKER),
    normalized.lastIndexOf(MARKER),
    "Task 12 custom SQL must appear in one marked block.",
  );
  const markerIndex = normalized.indexOf(MARKER);
  assert.notEqual(markerIndex, -1, "Task 12 custom SQL marker is required.");
  const generatedSql = normalized.slice(0, markerIndex);
  const customSql = normalized.slice(markerIndex);

  const statements = normalized.replace(/--[^\n]*/g, "");
  const compact = statements
    .replace(/\s+/g, " ")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .trim();

  assert.doesNotMatch(
    statements,
    /\b(?:DELETE\s+FROM|TRUNCATE|INSERT\s+INTO|UPDATE\s+"|DROP\s+(?:TABLE|COLUMN|INDEX|CONSTRAINT|TYPE|SCHEMA)|ALTER\s+COLUMN|RENAME\s+)/i,
    "Task 12 must be additive and must preserve all existing agreements, measurements, pictures and relationships.",
  );
  assert.doesNotMatch(
    statements,
    /ON (?:DELETE|UPDATE) (?:CASCADE|SET NULL|SET DEFAULT)/i,
    "New foreign keys must be restrictive.",
  );
  assert.doesNotMatch(statements, /CREATE\s+TRIGGER/i, "Task 12 must not introduce database triggers.");
  assert.doesNotMatch(
    statements,
    /AgreementVersion_one_submitted_per_item_key/i,
    "The existing Task 11 pending-version partial unique index must remain untouched.",
  );
  assert.doesNotMatch(
    statements,
    /ALTER TABLE "AgreementVersion"/,
    "Task 12 must not alter existing immutable agreement versions.",
  );

  const generatedStatements = generatedSql.replace(/--[^\n]*/g, "");
  assert.doesNotMatch(
    generatedStatements,
    /\b(?:INSERT\s+INTO|DELETE\s+FROM|TRUNCATE|UPDATE\s+")/i,
    "Task 12 must not migrate or rewrite existing data.",
  );

  assert.equal((statements.match(/CREATE TYPE /g) || []).length, 2, "Task 12 must add only its two decision enums.");
  assert.match(
    statements,
    /CREATE TYPE "AgreementDecisionOutcome" AS ENUM \('APPROVED', 'REJECTED', 'WITHDRAWN'\);/,
  );
  assert.match(statements, /CREATE TYPE "AgreementDecisionActorType" AS ENUM \('CLIENT', 'TAILOR'\);/);

  for (const addition of ENUM_ADDITIONS) {
    assert.ok(statements.includes(addition), "Missing enum addition: " + addition);
  }
  assert.equal((statements.match(/ALTER TYPE /g) || []).length, 3, "Task 12 must add only the three lifecycle states.");
  assert.equal(
    (statements.match(/"AgreementVersionState"/g) || []).length,
    3,
    "New AgreementVersionState labels must not be used later in the migration.",
  );

  assert.equal((statements.match(/CREATE TABLE /g) || []).length, 1, "Task 12 must add only its one decision table.");
  const decision = statements.split('CREATE TABLE "AgreementDecision" (')[1]?.split("\n);")[0];
  assert.ok(decision, "AgreementDecision table must be created.");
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
    "decidedAt",
  ]) {
    assert.match(
      decision,
      new RegExp('"' + field + '" (?:TEXT|"AgreementDecisionOutcome"|"AgreementDecisionActorType"|TIMESTAMP\\(3\\)) NOT NULL'),
      "AgreementDecision." + field + " must be required.",
    );
  }
  assert.match(decision, /"outcome" "AgreementDecisionOutcome" NOT NULL/);
  assert.match(decision, /"actorType" "AgreementDecisionActorType" NOT NULL/);
  assert.match(decision, /"clientRelationshipId" TEXT,/);
  assert.match(decision, /"reason" TEXT,/);
  assert.match(decision, /"decidedAt" TIMESTAMP\(3\) NOT NULL DEFAULT CURRENT_TIMESTAMP/);
  assert.match(decision, /CONSTRAINT "AgreementDecision_pkey" PRIMARY KEY \("id"\)/);

  assert.equal(
    (statements.match(/ALTER TABLE "ClothingItem" ADD COLUMN/g) || []).length,
    1,
    "Task 12 must add only the effective-version pointer to ClothingItem.",
  );
  assert.match(
    compact,
    /ALTER TABLE "ClothingItem" ADD COLUMN "effectiveAgreementVersionId" TEXT;/,
  );
  assert.doesNotMatch(
    statements,
    /"effectiveAgreementVersionId" TEXT NOT NULL|"effectiveAgreementVersionId" TEXT DEFAULT/,
    "Existing items must keep no effective pointer until an approval establishes one.",
  );

  for (const index of GENERATED_INDEXES) {
    assert.ok(statements.includes(index), "Missing reviewed index: " + index);
  }
  assert.equal((statements.match(/CREATE (?:UNIQUE )?INDEX /g) || []).length, 9, "Task 12 must create only the reviewed nine indexes.");
  assert.doesNotMatch(statements, /CREATE (?:UNIQUE )?INDEX [^\n]+ WHERE /, "Task 12 must not replace the existing partial index.");
  assert.equal((statements.match(/CREATE UNIQUE INDEX /g) || []).length, 5, "Task 12 must create only the reviewed unique indexes.");

  assert.equal(
    (statements.match(/ADD CONSTRAINT "[^"]+" FOREIGN KEY/g) || []).length,
    4,
    "Task 12 must add only the four reviewed foreign keys.",
  );
  assert.equal(
    (statements.match(/ON DELETE RESTRICT ON UPDATE RESTRICT/g) || []).length,
    4,
    "Every new foreign key must be restrictive in both directions.",
  );
  const expectedForeignKeys = [
    /ALTER TABLE "ClothingItem" ADD CONSTRAINT "ClothingItem_effectiveAgreementVersionId_id_orderId_custom_fkey" FOREIGN KEY \("effectiveAgreementVersionId", "id", "orderId", "customerId"\) REFERENCES "AgreementVersion"\("id", "clothingItemId", "orderId", "customerId"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
    /ALTER TABLE "AgreementDecision" ADD CONSTRAINT "AgreementDecision_agreementVersionId_businessId_customerId_fkey" FOREIGN KEY \("agreementVersionId", "businessId", "customerId", "orderId", "clothingItemId"\) REFERENCES "AgreementVersion"\("id", "businessId", "customerId", "orderId", "clothingItemId"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
    /ALTER TABLE "AgreementDecision" ADD CONSTRAINT "AgreementDecision_actorUserId_fkey" FOREIGN KEY \("actorUserId"\) REFERENCES "User"\("id"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
    /ALTER TABLE "AgreementDecision" ADD CONSTRAINT "AgreementDecision_clientRelationshipId_businessId_customer_fkey" FOREIGN KEY \("clientRelationshipId", "businessId", "customerId", "actorUserId"\) REFERENCES "ClientRelationship"\("id", "businessId", "customerId", "userId"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
  ];
  for (const pattern of expectedForeignKeys) assert.match(statements, pattern);

  for (const name of CHECK_CONSTRAINTS) {
    assert.match(statements, new RegExp('ADD CONSTRAINT "' + name + '" CHECK'), name + " must be present.");
  }
  const assertCheck = (name, body) => {
    assert.ok(
      compact.includes('ADD CONSTRAINT "' + name + '" CHECK (' + body + ')'),
      name + " must enforce: " + body,
    );
  };
  assertCheck(
    "AgreementDecision_actor_outcome_relationship_check",
    `("outcome" IN ('APPROVED', 'REJECTED') AND "actorType" = 'CLIENT' AND "clientRelationshipId" IS NOT NULL) OR ("outcome" = 'WITHDRAWN' AND "actorType" = 'TAILOR' AND "clientRelationshipId" IS NULL)`,
  );
  assertCheck(
    "AgreementDecision_reason_check",
    `("reason" IS NULL OR ("reason" ~ '[^[:space:]]' AND char_length("reason") <= 500)) AND (("outcome" = 'APPROVED' AND "reason" IS NULL) OR "outcome" = 'REJECTED' OR ("outcome" = 'WITHDRAWN' AND "reason" IS NOT NULL))`,
  );

  const customStatements = customSql.replace(/--[^\n]*/g, "");
  assert.equal((customStatements.match(/;/g) || []).length, 2, "Custom block may contain only the two reviewed statements.");
}
