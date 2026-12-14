import assert from "node:assert/strict";

const CHECK_CONSTRAINTS = [
  "ClothingItem_fabric_notes_length_check",
  "ClothingItem_style_notes_length_check",
  "ImageAsset_original_format_check",
  "ImageAsset_preview_format_check",
  "ImageAsset_original_metadata_check",
  "ImageAsset_preview_metadata_check",
  "ImageUploadOperation_attempt_count_check",
  "ImageUploadOperation_format_check",
  "ImageUploadOperation_raw_sha256_check",
  "ImageUploadOperation_fingerprint_check",
  "ImageUploadOperation_original_metadata_check",
  "ImageUploadOperation_preview_metadata_check",
  "ImageUploadOperation_provider_versions_check",
  "ImageUploadOperation_lease_consistency_check",
  "ImageUploadOperation_state_integrity_check",
];

// The Prisma schema cannot express CHECK constraints, so they are appended to
// the generated migration. The offline diff comparison removes only these
// independently verified statements before comparing the rest.
export function withoutImageChecks(sql) {
  const normalized = sql.replaceAll("\r\n", "\n");
  // Checks are appended after the generated Prisma diff. Removing the marker
  // and everything after it also removes multi-line CHECK statements, which
  // cannot be filtered one line at a time.
  const marker = "-- Task 09 integrity checks";
  const markerIndex = normalized.indexOf(marker);
  const diffOnly = markerIndex === -1 ? normalized : normalized.slice(0, markerIndex);
  return diffOnly
    .split("\n")
    .filter((line) => !CHECK_CONSTRAINTS.some((name) => line.includes('ADD CONSTRAINT "' + name + '"')))
    .join("\n");
}

// Independent invariants for the prepared Task 09 migration. The complete
// Prisma diff comparison still runs separately; this does not replace SQL
// equivalence and never connects to PostgreSQL.
export function assertImageMigration(sql) {
  const statements = sql.replace(/--[^\n]*/g, "").replaceAll("\r\n", "\n");
  const compact = statements
    .replace(/\s+/g, " ")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .trim();
  assert.doesNotMatch(
    statements,
    /\b(?:DELETE\s+FROM|TRUNCATE|DROP\s+(?:TABLE|COLUMN|INDEX|CONSTRAINT)|UPDATE\s+")/i,
    "Task 09 must be additive and must not modify existing business history.",
  );
  assert.doesNotMatch(statements, /ON DELETE CASCADE/i, "Image and item deletion must not cascade.");
  assert.doesNotMatch(statements, /CREATE\s+TRIGGER/i, "Task 09 must not introduce database triggers.");

  assert.equal((statements.match(/CREATE TYPE /g) || []).length, 2);
  assert.match(statements, /CREATE TYPE "ImageKind" AS ENUM \('FABRIC', 'STYLE'\)/);
  assert.match(
    statements,
    /CREATE TYPE "ImageUploadState" AS ENUM \('PENDING', 'UPLOADING', 'RECONCILING', 'UPLOADED', 'ATTACHED', 'SUPERSEDED', 'UNCERTAIN', 'FAILED'\)/,
  );

  assert.equal((statements.match(/CREATE TABLE /g) || []).length, 3);
  const asset = statements.split('CREATE TABLE "ImageAsset" (')[1]?.split("\n);")[0];
  assert.ok(asset, "ImageAsset table must be created.");
  const pointer = statements.split('CREATE TABLE "ClothingItemImage" (')[1]?.split("\n);")[0];
  assert.ok(pointer, "ClothingItemImage table must be created.");
  const operation = statements.split('CREATE TABLE "ImageUploadOperation" (')[1]?.split("\n);")[0];
  assert.ok(operation, "ImageUploadOperation table must be created.");

  for (const field of [
    "businessId",
    "orderId",
    "clothingItemId",
    "kind",
    "providerEnvironment",
    "originalProviderPublicId",
    "originalProviderVersion",
    "originalFormat",
    "originalWidth",
    "originalHeight",
    "originalBytes",
    "originalSha256",
    "previewProviderPublicId",
    "previewProviderVersion",
    "previewFormat",
    "previewWidth",
    "previewHeight",
    "previewBytes",
    "previewSha256",
  ]) {
    assert.match(asset, new RegExp('"' + field + '" '), "ImageAsset." + field + " must exist.");
  }
  for (const field of ["originalProviderAssetId", "previewProviderAssetId"]) {
    assert.match(asset, new RegExp('"' + field + '" TEXT,'), "ImageAsset." + field + " must be optional.");
  }
  assert.match(asset, /CONSTRAINT "ImageAsset_pkey" PRIMARY KEY \("id"\)/);

  for (const field of ["businessId", "orderId", "clothingItemId", "kind", "assetId"]) {
    assert.match(pointer, new RegExp('"' + field + '" (?:TEXT|"ImageKind") NOT NULL'), "ClothingItemImage." + field + " must be required.");
  }
  assert.match(pointer, /CONSTRAINT "ClothingItemImage_pkey" PRIMARY KEY \("id"\)/);

  for (const field of ["businessId", "orderId", "clothingItemId", "kind", "providerEnvironment", "idempotencyKey", "fingerprint", "rawSha256"]) {
    assert.match(operation, new RegExp('"' + field + '" (?:TEXT|"ImageKind") NOT NULL'), "ImageUploadOperation." + field + " must be required.");
  }
  for (const field of ["expectedAssetId", "resultAssetId", "failureCode", "leaseOwner", "leaseExpiresAt", "nextCheckAt", "attachedAt", "supersededAt"]) {
    assert.match(operation, new RegExp('"' + field + '" (?:TEXT|TIMESTAMP\\(3\\)),'), "ImageUploadOperation." + field + " must be optional.");
  }
  assert.match(operation, /"state" "ImageUploadState" NOT NULL DEFAULT 'PENDING'/);
  assert.match(operation, /"attemptCount" INTEGER NOT NULL DEFAULT 0/);
  assert.match(operation, /CONSTRAINT "ImageUploadOperation_pkey" PRIMARY KEY \("id"\)/);

  assert.match(statements, /ADD COLUMN\s+"fabricNotes" TEXT,/);
  assert.match(statements, /ADD COLUMN\s+"styleNotes" TEXT;/);

  assert.match(statements, /CREATE UNIQUE INDEX "Order_id_businessId_key" ON "Order"\("id", "businessId"\)/);
  assert.match(statements, /CREATE UNIQUE INDEX "ClothingItem_id_orderId_key" ON "ClothingItem"\("id", "orderId"\)/);
  assert.match(statements, /CREATE UNIQUE INDEX "ClothingItemImage_clothingItemId_kind_key" ON "ClothingItemImage"\("clothingItemId", "kind"\)/);
  assert.match(
    statements,
    /CREATE UNIQUE INDEX "ImageAsset_id_clothingItemId_orderId_businessId_kind_key" ON "ImageAsset"\("id", "clothingItemId", "orderId", "businessId", "kind"\)/,
  );
  assert.match(
    statements,
    /CREATE UNIQUE INDEX "ImageAsset_providerEnvironment_originalProviderPublicId_key" ON "ImageAsset"\("providerEnvironment", "originalProviderPublicId"\)/,
  );
  assert.match(
    statements,
    /CREATE UNIQUE INDEX "ImageAsset_providerEnvironment_previewProviderPublicId_key" ON "ImageAsset"\("providerEnvironment", "previewProviderPublicId"\)/,
  );
  // Nullable unique: many unfinished operations may have no result, but no two
  // operations may claim the same immutable result asset.
  assert.match(
    statements,
    /CREATE UNIQUE INDEX "ImageUploadOperation_resultAssetId_key" ON "ImageUploadOperation"\("resultAssetId"\)/,
  );

  // Exactly one current pointer exists per item and kind. All asset references
  // must match the same business, order, item and kind.
  assert.match(
    statements,
    /ALTER TABLE "ClothingItemImage" ADD CONSTRAINT "ClothingItemImage_assetId_clothingItemId_orderId_businessI_fkey" FOREIGN KEY \("assetId", "clothingItemId", "orderId", "businessId", "kind"\) REFERENCES "ImageAsset"\("id", "clothingItemId", "orderId", "businessId", "kind"\) ON DELETE RESTRICT ON UPDATE CASCADE/,
  );
  assert.match(
    statements,
    /ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_expectedAssetId_clothingItemId_orderI_fkey" FOREIGN KEY \("expectedAssetId", "clothingItemId", "orderId", "businessId", "kind"\) REFERENCES "ImageAsset"\("id", "clothingItemId", "orderId", "businessId", "kind"\) ON DELETE RESTRICT ON UPDATE CASCADE/,
  );
  assert.match(
    statements,
    /ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_resultAssetId_clothingItemId_orderId__fkey" FOREIGN KEY \("resultAssetId", "clothingItemId", "orderId", "businessId", "kind"\) REFERENCES "ImageAsset"\("id", "clothingItemId", "orderId", "businessId", "kind"\) ON DELETE RESTRICT ON UPDATE CASCADE/,
  );

  assert.equal(
    (statements.match(/ADD CONSTRAINT "[^"]+" FOREIGN KEY/g) || []).length,
    9,
    "Task 09 must add only the nine reviewed foreign keys.",
  );
  assert.equal(
    (statements.match(/ON DELETE RESTRICT/g) || []).length,
    9,
    "Every Task 09 foreign key must be restrictive.",
  );

  for (const name of CHECK_CONSTRAINTS) {
    assert.match(statements, new RegExp('ADD CONSTRAINT "' + name + '" CHECK'), name + " must be present.");
  }
  const assertCheck = (name, body) => {
    assert.ok(
      compact.includes('ADD CONSTRAINT "' + name + '" CHECK (' + body + ')'),
      name + " must enforce: " + body,
    );
  };
  assertCheck("ClothingItem_fabric_notes_length_check", `"fabricNotes" IS NULL OR char_length("fabricNotes") <= 1000`);
  assertCheck("ClothingItem_style_notes_length_check", `"styleNotes" IS NULL OR char_length("styleNotes") <= 1000`);
  assertCheck("ImageAsset_original_format_check", `"originalFormat" IN ('jpeg', 'png', 'webp')`);
  assertCheck("ImageAsset_preview_format_check", `"previewFormat" = 'webp'`);
  assertCheck(
    "ImageAsset_original_metadata_check",
    `"originalProviderVersion" > 0 AND "originalWidth" BETWEEN 1 AND 4096 AND "originalHeight" BETWEEN 1 AND 4096 AND "originalBytes" BETWEEN 1 AND 3000000 AND "originalSha256" ~ '^[0-9a-f]{64}$'`,
  );
  assertCheck(
    "ImageAsset_preview_metadata_check",
    `"previewProviderVersion" > 0 AND "previewWidth" BETWEEN 1 AND 1600 AND "previewHeight" BETWEEN 1 AND 1600 AND "previewBytes" BETWEEN 1 AND 1000000 AND "previewSha256" ~ '^[0-9a-f]{64}$'`,
  );
  assertCheck("ImageUploadOperation_attempt_count_check", `"attemptCount" >= 0`);
  assertCheck("ImageUploadOperation_format_check", `"originalFormat" IN ('jpeg', 'png', 'webp') AND "previewFormat" = 'webp'`);
  assertCheck("ImageUploadOperation_raw_sha256_check", `"rawSha256" ~ '^[0-9a-f]{64}$'`);
  assertCheck("ImageUploadOperation_fingerprint_check", `"fingerprint" ~ '^[0-9a-f]{64}$'`);
  assertCheck(
    "ImageUploadOperation_original_metadata_check",
    `"originalWidth" BETWEEN 1 AND 4096 AND "originalHeight" BETWEEN 1 AND 4096 AND "originalBytes" BETWEEN 1 AND 3000000 AND "originalSha256" ~ '^[0-9a-f]{64}$'`,
  );
  assertCheck(
    "ImageUploadOperation_preview_metadata_check",
    `"previewWidth" BETWEEN 1 AND 1600 AND "previewHeight" BETWEEN 1 AND 1600 AND "previewBytes" BETWEEN 1 AND 1000000 AND "previewSha256" ~ '^[0-9a-f]{64}$'`,
  );
  assertCheck(
    "ImageUploadOperation_provider_versions_check",
    `("originalProviderVersion" IS NULL OR "originalProviderVersion" > 0) AND ("previewProviderVersion" IS NULL OR "previewProviderVersion" > 0)`,
  );
  assertCheck("ImageUploadOperation_lease_consistency_check", `("leaseOwner" IS NULL) = ("leaseExpiresAt" IS NULL)`);
  assertCheck(
    "ImageUploadOperation_state_integrity_check",
    `("state" IN ('PENDING', 'UPLOADING', 'RECONCILING', 'UPLOADED', 'UNCERTAIN', 'FAILED') AND "resultAssetId" IS NULL AND "attachedAt" IS NULL AND "supersededAt" IS NULL AND ("state" <> 'UPLOADED' OR ("originalProviderVersion" IS NOT NULL AND "previewProviderVersion" IS NOT NULL))) OR ("state" = 'ATTACHED' AND "resultAssetId" IS NOT NULL AND "attachedAt" IS NOT NULL AND "supersededAt" IS NULL AND "originalProviderVersion" IS NOT NULL AND "previewProviderVersion" IS NOT NULL) OR ("state" = 'SUPERSEDED' AND "resultAssetId" IS NOT NULL AND "supersededAt" IS NOT NULL AND "attachedAt" IS NULL AND "originalProviderVersion" IS NOT NULL AND "previewProviderVersion" IS NOT NULL)`,
  );
}
