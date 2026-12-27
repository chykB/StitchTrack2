import assert from "node:assert/strict";

const MARKER = "-- Task 11 custom integrity constraints.";

const CHECK_CONSTRAINTS = [
  "AgreementVersion_version_check",
  "AgreementVersion_price_check",
  "AgreementVersion_description_check",
  "AgreementVersion_source_revision_check",
  "AgreementVersion_idempotency_key_check",
  "AgreementVersion_request_fingerprint_check",
];

const GENERATED_INDEXES = [
  'CREATE INDEX "AgreementVersion_orderId_customerId_idx" ON "AgreementVersion"("orderId", "customerId");',
  'CREATE INDEX "AgreementVersion_businessId_customerId_submittedAt_idx" ON "AgreementVersion"("businessId", "customerId", "submittedAt");',
  'CREATE INDEX "AgreementVersion_measurementVersionId_customerId_idx" ON "AgreementVersion"("measurementVersionId", "customerId");',
  'CREATE UNIQUE INDEX "AgreementVersion_clothingItemId_version_key" ON "AgreementVersion"("clothingItemId", "version");',
  'CREATE UNIQUE INDEX "AgreementVersion_clothingItemId_idempotencyKey_key" ON "AgreementVersion"("clothingItemId", "idempotencyKey");',
  'CREATE UNIQUE INDEX "AgreementVersion_id_clothingItemId_orderId_businessId_key" ON "AgreementVersion"("id", "clothingItemId", "orderId", "businessId");',
  'CREATE INDEX "AgreementVersionImage_assetId_idx" ON "AgreementVersionImage"("assetId");',
  'CREATE INDEX "AgreementVersionImage_businessId_orderId_clothingItemId_idx" ON "AgreementVersionImage"("businessId", "orderId", "clothingItemId");',
  'CREATE UNIQUE INDEX "AgreementVersionImage_agreementVersionId_kind_key" ON "AgreementVersionImage"("agreementVersionId", "kind");',
  'CREATE UNIQUE INDEX "Order_id_customerId_businessId_key" ON "Order"("id", "customerId", "businessId");',
];

const PARTIAL_INDEXES = [
  `CREATE UNIQUE INDEX "AgreementVersion_one_submitted_per_item_key" ON "AgreementVersion"("clothingItemId") WHERE "state" = 'SUBMITTED';`,
];

// The Prisma schema cannot express partial unique indexes or CHECK constraints.
// The offline diff comparison removes only this independently verified custom
// block and never connects to PostgreSQL.
export function withoutAgreementStatements(sql) {
  const normalized = sql.replaceAll("\r\n", "\n");
  const markerIndex = normalized.indexOf(MARKER);
  return markerIndex === -1 ? normalized : normalized.slice(0, markerIndex);
}

// Independent invariants for the prepared Task 11 migration. The complete
// Prisma diff comparison still runs separately; this never connects to PostgreSQL.
export function assertAgreementMigration(sql) {
  const normalized = sql.replaceAll("\r\n", "\n");
  assert.equal(
    normalized.indexOf(MARKER),
    normalized.lastIndexOf(MARKER),
    "Task 11 custom SQL must appear in one marked block.",
  );
  const markerIndex = normalized.indexOf(MARKER);
  assert.notEqual(markerIndex, -1, "Task 11 custom SQL marker is required.");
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
    "Task 11 must be additive and must preserve all existing data and constraints.",
  );
  assert.doesNotMatch(
    statements,
    /ON DELETE (?:CASCADE|SET NULL|SET DEFAULT)/i,
    "New foreign keys must be restrictive.",
  );
  assert.doesNotMatch(statements, /CREATE\s+TRIGGER/i, "Task 11 must not introduce database triggers.");

  const generatedStatements = generatedSql.replace(/--[^\n]*/g, "");
  assert.doesNotMatch(
    generatedStatements,
    /\b(?:INSERT\s+INTO|DELETE\s+FROM|TRUNCATE|UPDATE\s+")/i,
    "Task 11 must not migrate or rewrite existing data.",
  );

  assert.equal((statements.match(/CREATE TYPE /g) || []).length, 1, "Task 11 must add only its one enum.");
  assert.match(statements, /CREATE TYPE "AgreementVersionState" AS ENUM \('SUBMITTED'\);/);

  assert.equal((statements.match(/CREATE TABLE /g) || []).length, 2, "Task 11 must add only its two tables.");
  const table = (name) => {
    const body = statements.split('CREATE TABLE "' + name + '" (')[1]?.split("\n);")[0];
    assert.ok(body, name + " table must be created.");
    return body;
  };

  const agreement = table("AgreementVersion");
  for (const field of [
    "id",
    "businessId",
    "customerId",
    "orderId",
    "clothingItemId",
    "version",
    "state",
    "description",
    "price",
    "deliveryDate",
    "measurementVersionId",
    "sourceRevision",
    "idempotencyKey",
    "requestFingerprint",
    "submittedAt",
  ]) {
    assert.match(
      agreement,
      new RegExp('"' + field + '" (?:TEXT|INTEGER|"AgreementVersionState"|DECIMAL\\(12,2\\)|DATE|TIMESTAMP\\(3\\)) NOT NULL'),
      "AgreementVersion." + field + " must be required.",
    );
  }
  for (const field of ["notes", "fabricNotes", "styleNotes"]) {
    assert.match(agreement, new RegExp('"' + field + '" TEXT,'), "AgreementVersion." + field + " must be optional.");
  }
  assert.match(agreement, /"state" "AgreementVersionState" NOT NULL DEFAULT 'SUBMITTED'/);
  assert.match(agreement, /"price" DECIMAL\(12,2\) NOT NULL/);
  assert.match(agreement, /"deliveryDate" DATE NOT NULL/);
  assert.match(agreement, /"submittedAt" TIMESTAMP\(3\) NOT NULL DEFAULT CURRENT_TIMESTAMP/);
  assert.match(agreement, /CONSTRAINT "AgreementVersion_pkey" PRIMARY KEY \("id"\)/);

  const image = table("AgreementVersionImage");
  for (const field of ["id", "agreementVersionId", "businessId", "orderId", "clothingItemId", "kind", "assetId", "createdAt"]) {
    assert.match(
      image,
      new RegExp('"' + field + '" (?:TEXT|"ImageKind"|TIMESTAMP\\(3\\)) NOT NULL'),
      "AgreementVersionImage." + field + " must be required.",
    );
  }
  assert.match(image, /"createdAt" TIMESTAMP\(3\) NOT NULL DEFAULT CURRENT_TIMESTAMP/);
  assert.match(image, /CONSTRAINT "AgreementVersionImage_pkey" PRIMARY KEY \("id"\)/);

  for (const index of GENERATED_INDEXES) {
    assert.ok(statements.includes(index), "Missing reviewed index: " + index);
  }
  for (const index of PARTIAL_INDEXES) {
    assert.ok(statements.includes(index), "Missing partial unique index: " + index);
  }
  assert.equal((statements.match(/CREATE (?:UNIQUE )?INDEX /g) || []).length, 11, "Task 11 must create only the reviewed 11 indexes.");
  assert.equal(
    (statements.match(/CREATE UNIQUE INDEX [^\n]+ WHERE [^\n]+/g) || []).length,
    1,
    "Task 11 must create exactly the one partial unique index.",
  );

  assert.equal(
    (statements.match(/ADD CONSTRAINT "[^"]+" FOREIGN KEY/g) || []).length,
    5,
    "Task 11 must add only the five reviewed foreign keys.",
  );
  assert.equal(
    (statements.match(/ON DELETE RESTRICT ON UPDATE RESTRICT/g) || []).length,
    5,
    "Every new foreign key must be restrictive in both directions.",
  );
  const expectedForeignKeys = [
    /ALTER TABLE "AgreementVersion" ADD CONSTRAINT "AgreementVersion_orderId_customerId_businessId_fkey" FOREIGN KEY \("orderId", "customerId", "businessId"\) REFERENCES "Order"\("id", "customerId", "businessId"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
    /ALTER TABLE "AgreementVersion" ADD CONSTRAINT "AgreementVersion_clothingItemId_orderId_fkey" FOREIGN KEY \("clothingItemId", "orderId"\) REFERENCES "ClothingItem"\("id", "orderId"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
    /ALTER TABLE "AgreementVersion" ADD CONSTRAINT "AgreementVersion_measurementVersionId_customerId_fkey" FOREIGN KEY \("measurementVersionId", "customerId"\) REFERENCES "MeasurementVersion"\("id", "customerId"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
    /ALTER TABLE "AgreementVersionImage" ADD CONSTRAINT "AgreementVersionImage_agreementVersionId_clothingItemId_or_fkey" FOREIGN KEY \("agreementVersionId", "clothingItemId", "orderId", "businessId"\) REFERENCES "AgreementVersion"\("id", "clothingItemId", "orderId", "businessId"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
    /ALTER TABLE "AgreementVersionImage" ADD CONSTRAINT "AgreementVersionImage_assetId_clothingItemId_orderId_busin_fkey" FOREIGN KEY \("assetId", "clothingItemId", "orderId", "businessId", "kind"\) REFERENCES "ImageAsset"\("id", "clothingItemId", "orderId", "businessId", "kind"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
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
  assertCheck("AgreementVersion_version_check", `"version" >= 1`);
  assertCheck(
    "AgreementVersion_price_check",
    `"price" > 0 AND "price" NOT IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric)`,
  );
  assertCheck("AgreementVersion_description_check", `char_length(btrim("description")) > 0`);
  assertCheck("AgreementVersion_source_revision_check", `"sourceRevision" >= 0`);
  assertCheck("AgreementVersion_idempotency_key_check", `char_length(btrim("idempotencyKey")) > 0`);
  assertCheck("AgreementVersion_request_fingerprint_check", `"requestFingerprint" ~ '^[0-9a-f]{64}$'`);

  const customStatements = customSql.replace(/--[^\n]*/g, "");
  assert.equal((customStatements.match(/;/g) || []).length, 7, "Custom block may contain only the seven reviewed statements.");
}
