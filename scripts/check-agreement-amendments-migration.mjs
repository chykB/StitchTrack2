import assert from "node:assert/strict";

const MARKER = "-- Task 13 custom integrity constraints.";

const CHECK_CONSTRAINTS = [
  "AgreementChangeRequest_message_check",
  "AgreementChangeRequest_resolution_state_check",
  "AgreementChangeRequest_resolution_reason_check",
  "AgreementAmendment_reason_check",
  "AgreementAmendment_versions_differ_check",
];

const GENERATED_INDEXES = [
  'CREATE INDEX "AgreementChangeRequest_businessId_customerId_createdAt_idx" ON "AgreementChangeRequest"("businessId", "customerId", "createdAt");',
  'CREATE INDEX "AgreementChangeRequest_clothingItemId_state_idx" ON "AgreementChangeRequest"("clothingItemId", "state");',
  'CREATE INDEX "AgreementChangeRequest_effectiveAgreementVersionId_idx" ON "AgreementChangeRequest"("effectiveAgreementVersionId");',
  'CREATE INDEX "AgreementChangeRequest_submittedByUserId_idx" ON "AgreementChangeRequest"("submittedByUserId");',
  'CREATE INDEX "AgreementChangeRequest_clientRelationshipId_idx" ON "AgreementChangeRequest"("clientRelationshipId");',
  'CREATE INDEX "AgreementChangeRequest_resolvedByUserId_idx" ON "AgreementChangeRequest"("resolvedByUserId");',
  'CREATE UNIQUE INDEX "AgreementChangeRequest_clothingItemId_idempotencyKey_key" ON "AgreementChangeRequest"("clothingItemId", "idempotencyKey");',
  'CREATE UNIQUE INDEX "AgreementChangeRequest_id_businessId_customerId_orderId_clo_key" ON "AgreementChangeRequest"("id", "businessId", "customerId", "orderId", "clothingItemId");',
  'CREATE UNIQUE INDEX "AgreementAmendment_agreementVersionId_key" ON "AgreementAmendment"("agreementVersionId");',
  'CREATE INDEX "AgreementAmendment_baseAgreementVersionId_idx" ON "AgreementAmendment"("baseAgreementVersionId");',
  'CREATE INDEX "AgreementAmendment_changeRequestId_idx" ON "AgreementAmendment"("changeRequestId");',
  'CREATE INDEX "AgreementAmendment_recordedByUserId_idx" ON "AgreementAmendment"("recordedByUserId");',
  'CREATE INDEX "AgreementAmendment_businessId_customerId_createdAt_idx" ON "AgreementAmendment"("businessId", "customerId", "createdAt");',
  'CREATE INDEX "AgreementAmendment_clothingItemId_baseAgreementVersionId_idx" ON "AgreementAmendment"("clothingItemId", "baseAgreementVersionId");',
  'CREATE UNIQUE INDEX "AgreementAmendment_agreementVersionId_businessId_customerId_key" ON "AgreementAmendment"("agreementVersionId", "businessId", "customerId", "orderId", "clothingItemId");',
];

const EXPECTED_FOREIGN_KEYS = [
  /ALTER TABLE "AgreementChangeRequest" ADD CONSTRAINT "AgreementChangeRequest_orderId_customerId_businessId_fkey" FOREIGN KEY \("orderId", "customerId", "businessId"\) REFERENCES "Order"\("id", "customerId", "businessId"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
  /ALTER TABLE "AgreementChangeRequest" ADD CONSTRAINT "AgreementChangeRequest_clothingItemId_orderId_fkey" FOREIGN KEY \("clothingItemId", "orderId"\) REFERENCES "ClothingItem"\("id", "orderId"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
  /ALTER TABLE "AgreementChangeRequest" ADD CONSTRAINT "AgreementChangeRequest_effectiveAgreementVersionId_busines_fkey" FOREIGN KEY \("effectiveAgreementVersionId", "businessId", "customerId", "orderId", "clothingItemId"\) REFERENCES "AgreementVersion"\("id", "businessId", "customerId", "orderId", "clothingItemId"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
  /ALTER TABLE "AgreementChangeRequest" ADD CONSTRAINT "AgreementChangeRequest_submittedByUserId_fkey" FOREIGN KEY \("submittedByUserId"\) REFERENCES "User"\("id"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
  /ALTER TABLE "AgreementChangeRequest" ADD CONSTRAINT "AgreementChangeRequest_clientRelationshipId_businessId_cus_fkey" FOREIGN KEY \("clientRelationshipId", "businessId", "customerId", "submittedByUserId"\) REFERENCES "ClientRelationship"\("id", "businessId", "customerId", "userId"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
  /ALTER TABLE "AgreementChangeRequest" ADD CONSTRAINT "AgreementChangeRequest_resolvedByUserId_fkey" FOREIGN KEY \("resolvedByUserId"\) REFERENCES "User"\("id"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
  /ALTER TABLE "AgreementAmendment" ADD CONSTRAINT "AgreementAmendment_agreementVersionId_businessId_customerI_fkey" FOREIGN KEY \("agreementVersionId", "businessId", "customerId", "orderId", "clothingItemId"\) REFERENCES "AgreementVersion"\("id", "businessId", "customerId", "orderId", "clothingItemId"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
  /ALTER TABLE "AgreementAmendment" ADD CONSTRAINT "AgreementAmendment_baseAgreementVersionId_businessId_custo_fkey" FOREIGN KEY \("baseAgreementVersionId", "businessId", "customerId", "orderId", "clothingItemId"\) REFERENCES "AgreementVersion"\("id", "businessId", "customerId", "orderId", "clothingItemId"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
  /ALTER TABLE "AgreementAmendment" ADD CONSTRAINT "AgreementAmendment_changeRequestId_businessId_customerId_o_fkey" FOREIGN KEY \("changeRequestId", "businessId", "customerId", "orderId", "clothingItemId"\) REFERENCES "AgreementChangeRequest"\("id", "businessId", "customerId", "orderId", "clothingItemId"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
  /ALTER TABLE "AgreementAmendment" ADD CONSTRAINT "AgreementAmendment_recordedByUserId_fkey" FOREIGN KEY \("recordedByUserId"\) REFERENCES "User"\("id"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
];

// The Prisma schema cannot express CHECK constraints. The offline diff
// comparison removes only this independently verified custom block and never
// connects to PostgreSQL.
export function withoutAgreementAmendmentStatements(sql) {
  const normalized = sql.replaceAll("\r\n", "\n");
  const markerIndex = normalized.indexOf(MARKER);
  return markerIndex === -1 ? normalized : normalized.slice(0, markerIndex);
}

// Independent invariants for the prepared Task 13 migration. The complete
// Prisma diff comparison still runs separately; this never connects to PostgreSQL.
export function assertAgreementAmendmentsMigration(sql) {
  const normalized = sql.replaceAll("\r\n", "\n");
  assert.equal(
    normalized.indexOf(MARKER),
    normalized.lastIndexOf(MARKER),
    "Task 13 custom SQL must appear in one marked block.",
  );
  const markerIndex = normalized.indexOf(MARKER);
  assert.notEqual(markerIndex, -1, "Task 13 custom SQL marker is required.");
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
    /\b(?:DELETE\s+FROM|TRUNCATE|INSERT\s+INTO|UPDATE\s+"|DROP\s+(?:TABLE|COLUMN|INDEX|CONSTRAINT|TYPE|SCHEMA)|ALTER\s+COLUMN|ALTER\s+TYPE|RENAME\s+)/i,
    "Task 13 must be additive and must preserve all existing agreements, decisions, measurements, pictures and relationships.",
  );
  assert.doesNotMatch(
    statements,
    /ON (?:DELETE|UPDATE) (?:CASCADE|SET NULL|SET DEFAULT)/i,
    "New foreign keys must be restrictive.",
  );
  assert.doesNotMatch(statements, /CREATE\s+TRIGGER/i, "Task 13 must not introduce database triggers.");
  assert.doesNotMatch(
    statements,
    /AgreementVersion_one_submitted_per_item_key/i,
    "The existing Task 11 pending-version partial unique index must remain untouched.",
  );
  assert.doesNotMatch(
    statements,
    /\bWHERE\b/i,
    "Task 13 must not create or replace partial indexes.",
  );
  for (const existingTable of [
    "AgreementVersion",
    "AgreementDecision",
    "AgreementVersionImage",
    "ClothingItem",
    "ClothingItemImage",
    "ImageAsset",
    "MeasurementVersion",
    "Order",
    "Customer",
    "ClientRelationship",
    "User",
  ]) {
    assert.doesNotMatch(
      statements,
      new RegExp('ALTER TABLE "' + existingTable + '"'),
      "Task 13 must not alter existing table " + existingTable + ".",
    );
  }

  const generatedStatements = generatedSql.replace(/--[^\n]*/g, "");
  assert.doesNotMatch(
    generatedStatements,
    /\b(?:INSERT\s+INTO|DELETE\s+FROM|TRUNCATE|UPDATE\s+")/i,
    "Task 13 must not migrate or rewrite existing data.",
  );

  assert.equal((statements.match(/CREATE TYPE /g) || []).length, 1, "Task 13 must add only its one change-request enum.");
  assert.match(
    statements,
    /CREATE TYPE "AgreementChangeRequestState" AS ENUM \('OPEN', 'DECLINED', 'WITHDRAWN'\);/,
  );
  assert.equal((statements.match(/CREATE TABLE /g) || []).length, 2, "Task 13 must add only its two tables.");

  const request = statements.split('CREATE TABLE "AgreementChangeRequest" (')[1]?.split("\n);")[0];
  const amendment = statements.split('CREATE TABLE "AgreementAmendment" (')[1]?.split("\n);")[0];
  assert.ok(request, "AgreementChangeRequest table must be created.");
  assert.ok(amendment, "AgreementAmendment table must be created.");

  const requiredTextFields = [
    "id",
    "businessId",
    "customerId",
    "orderId",
    "clothingItemId",
    "effectiveAgreementVersionId",
    "message",
    "submittedByUserId",
    "clientRelationshipId",
    "idempotencyKey",
    "requestFingerprint",
    "createdAt",
  ];
  for (const field of requiredTextFields) {
    assert.match(
      request,
      new RegExp('"' + field + '" (?:TEXT|TIMESTAMP\\(3\\)) NOT NULL'),
      "AgreementChangeRequest." + field + " must be required.",
    );
  }
  assert.match(request, /"state" "AgreementChangeRequestState" NOT NULL DEFAULT 'OPEN'/);
  assert.match(request, /"resolutionReason" TEXT,/);
  assert.match(request, /"resolvedByUserId" TEXT,/);
  assert.match(request, /"resolvedAt" TIMESTAMP\(3\),/);
  assert.match(request, /"createdAt" TIMESTAMP\(3\) NOT NULL DEFAULT CURRENT_TIMESTAMP/);
  assert.match(request, /CONSTRAINT "AgreementChangeRequest_pkey" PRIMARY KEY \("id"\)/);

  for (const field of [
    "id",
    "businessId",
    "customerId",
    "orderId",
    "clothingItemId",
    "agreementVersionId",
    "baseAgreementVersionId",
    "reason",
    "recordedByUserId",
    "createdAt",
  ]) {
    assert.match(
      amendment,
      new RegExp('"' + field + '" (?:TEXT|TIMESTAMP\\(3\\)) NOT NULL'),
      "AgreementAmendment." + field + " must be required.",
    );
  }
  assert.match(amendment, /"changeRequestId" TEXT,/);
  assert.match(amendment, /"createdAt" TIMESTAMP\(3\) NOT NULL DEFAULT CURRENT_TIMESTAMP/);
  assert.match(amendment, /CONSTRAINT "AgreementAmendment_pkey" PRIMARY KEY \("id"\)/);
  assert.doesNotMatch(
    amendment,
    /"state"/,
    "AgreementAmendment must not store a redundant state.",
  );
  assert.doesNotMatch(
    statements,
    /CREATE TYPE "AgreementAmendmentState"/,
    "Task 13 must not add a stored amendment state enum.",
  );

  for (const index of GENERATED_INDEXES) {
    assert.ok(statements.includes(index), "Missing reviewed index: " + index);
  }
  assert.equal(
    (statements.match(/CREATE (?:UNIQUE )?INDEX /g) || []).length,
    15,
    "Task 13 must create only the reviewed fifteen indexes.",
  );
  assert.equal(
    (statements.match(/CREATE UNIQUE INDEX /g) || []).length,
    4,
    "Task 13 must create only the reviewed four unique indexes.",
  );

  assert.equal(
    (statements.match(/ADD CONSTRAINT "[^"]+" FOREIGN KEY/g) || []).length,
    10,
    "Task 13 must add only the ten reviewed foreign keys.",
  );
  assert.equal(
    (statements.match(/ON DELETE RESTRICT ON UPDATE RESTRICT/g) || []).length,
    10,
    "Every new foreign key must be restrictive in both directions.",
  );
  for (const pattern of EXPECTED_FOREIGN_KEYS) assert.match(statements, pattern);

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
    "AgreementChangeRequest_message_check",
    `"message" ~ '[^[:space:]]' AND char_length("message") <= 500`,
  );
  assertCheck(
    "AgreementChangeRequest_resolution_state_check",
    `("state" = 'OPEN' AND "resolvedByUserId" IS NULL AND "resolvedAt" IS NULL AND "resolutionReason" IS NULL) OR ("state" = 'DECLINED' AND "resolvedByUserId" IS NOT NULL AND "resolvedAt" IS NOT NULL) OR ("state" = 'WITHDRAWN' AND "resolvedByUserId" IS NOT NULL AND "resolvedAt" IS NOT NULL AND "resolutionReason" IS NULL)`,
  );
  assertCheck(
    "AgreementChangeRequest_resolution_reason_check",
    `"resolutionReason" IS NULL OR ("resolutionReason" ~ '[^[:space:]]' AND char_length("resolutionReason") <= 500)`,
  );
  assertCheck(
    "AgreementAmendment_reason_check",
    `"reason" ~ '[^[:space:]]' AND char_length("reason") <= 500`,
  );
  assertCheck(
    "AgreementAmendment_versions_differ_check",
    `"agreementVersionId" <> "baseAgreementVersionId"`,
  );

  assert.ok(
    !statements.includes('btrim("message")') &&
      !statements.includes('btrim("reason")') &&
      !statements.includes('btrim("resolutionReason")'),
    "Task 13 nonblank checks must not rely on btrim(), which accepts tabs and newlines as nonblank.",
  );

  const customStatements = customSql.replace(/--[^\n]*/g, "");
  assert.equal((customStatements.match(/;/g) || []).length, 5, "Custom block may contain only the five reviewed statements.");
}
