import { mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const output = "prisma/migrations/20261210000000_private_images/migration.sql";
const result = spawnSync(process.execPath, [
  "node_modules/prisma/build/index.js",
  "migrate",
  "diff",
  "--from-schema",
  "prisma/baselines/task08.prisma",
  "--to-schema",
  "prisma/schema.prisma",
  "--script",
], { encoding: "utf8" });
if (
  result.error ||
  result.status !== 0 ||
  !result.stdout.includes('CREATE TABLE "ImageAsset"') ||
  !result.stdout.includes('CREATE TABLE "ClothingItemImage"') ||
  !result.stdout.includes('CREATE TABLE "ImageUploadOperation"')
) {
  console.error("Could not prepare the private-image migration. Run npm run db:validate first.");
  process.exit(1);
}

// Prisma cannot represent CHECK constraints in the schema. Keep this list in
// sync with scripts/check-image-migration.mjs and the offline migration test.
const checks = [
  "-- Task 09 integrity checks. Prisma cannot express CHECK constraints in the schema;",
  "-- these are kept in the additive migration and verified independently.",
  `ALTER TABLE "ClothingItem" ADD CONSTRAINT "ClothingItem_fabric_notes_length_check" CHECK ("fabricNotes" IS NULL OR char_length("fabricNotes") <= 1000);`,
  `ALTER TABLE "ClothingItem" ADD CONSTRAINT "ClothingItem_style_notes_length_check" CHECK ("styleNotes" IS NULL OR char_length("styleNotes") <= 1000);`,
  `ALTER TABLE "ImageAsset" ADD CONSTRAINT "ImageAsset_original_format_check" CHECK ("originalFormat" IN ('jpeg', 'png', 'webp'));`,
  `ALTER TABLE "ImageAsset" ADD CONSTRAINT "ImageAsset_preview_format_check" CHECK ("previewFormat" = 'webp');`,
  `ALTER TABLE "ImageAsset" ADD CONSTRAINT "ImageAsset_original_metadata_check" CHECK ("originalProviderVersion" > 0 AND "originalWidth" BETWEEN 1 AND 4096 AND "originalHeight" BETWEEN 1 AND 4096 AND "originalBytes" BETWEEN 1 AND 3000000 AND "originalSha256" ~ '^[0-9a-f]{64}$');`,
  `ALTER TABLE "ImageAsset" ADD CONSTRAINT "ImageAsset_preview_metadata_check" CHECK ("previewProviderVersion" > 0 AND "previewWidth" BETWEEN 1 AND 1600 AND "previewHeight" BETWEEN 1 AND 1600 AND "previewBytes" BETWEEN 1 AND 1000000 AND "previewSha256" ~ '^[0-9a-f]{64}$');`,
  `ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_attempt_count_check" CHECK ("attemptCount" >= 0);`,
  `ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_format_check" CHECK ("originalFormat" IN ('jpeg', 'png', 'webp') AND "previewFormat" = 'webp');`,
  `ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_raw_sha256_check" CHECK ("rawSha256" ~ '^[0-9a-f]{64}$');`,
  `ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_fingerprint_check" CHECK ("fingerprint" ~ '^[0-9a-f]{64}$');`,
  `ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_original_metadata_check" CHECK ("originalWidth" BETWEEN 1 AND 4096 AND "originalHeight" BETWEEN 1 AND 4096 AND "originalBytes" BETWEEN 1 AND 3000000 AND "originalSha256" ~ '^[0-9a-f]{64}$');`,
  `ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_preview_metadata_check" CHECK ("previewWidth" BETWEEN 1 AND 1600 AND "previewHeight" BETWEEN 1 AND 1600 AND "previewBytes" BETWEEN 1 AND 1000000 AND "previewSha256" ~ '^[0-9a-f]{64}$');`,
  `ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_provider_versions_check" CHECK (("originalProviderVersion" IS NULL OR "originalProviderVersion" > 0) AND ("previewProviderVersion" IS NULL OR "previewProviderVersion" > 0));`,
  `ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_lease_consistency_check" CHECK (("leaseOwner" IS NULL) = ("leaseExpiresAt" IS NULL));`,
  `ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_state_integrity_check" CHECK (
    ("state" IN ('PENDING', 'UPLOADING', 'RECONCILING', 'UPLOADED', 'UNCERTAIN', 'FAILED')
      AND "resultAssetId" IS NULL AND "attachedAt" IS NULL AND "supersededAt" IS NULL
      AND ("state" <> 'UPLOADED' OR ("originalProviderVersion" IS NOT NULL AND "previewProviderVersion" IS NOT NULL)))
    OR ("state" = 'ATTACHED'
      AND "resultAssetId" IS NOT NULL AND "attachedAt" IS NOT NULL AND "supersededAt" IS NULL
      AND "originalProviderVersion" IS NOT NULL AND "previewProviderVersion" IS NOT NULL)
    OR ("state" = 'SUPERSEDED'
      AND "resultAssetId" IS NOT NULL AND "supersededAt" IS NOT NULL AND "attachedAt" IS NULL
      AND "originalProviderVersion" IS NOT NULL AND "previewProviderVersion" IS NOT NULL)
  );`,
];

mkdirSync("prisma/migrations/20261210000000_private_images", { recursive: true });
writeFileSync(output, result.stdout.replaceAll("\r\n", "\n").trimEnd() + "\n\n" + checks.join("\n") + "\n");
console.log("Prepared additive private-image migration at " + output + " (no database connection).");
