import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assertImageMigration, withoutImageChecks } from "../../scripts/check-image-migration.mjs";

const schema = readFileSync("prisma/schema.prisma", "utf8");
const baseline = readFileSync("prisma/baselines/task08.prisma", "utf8");
const migration = readFileSync("prisma/migrations/20261210000000_private_images/migration.sql", "utf8");

const model = (name: string) => {
  const body = schema.match(new RegExp("model " + name + " \\{([\\s\\S]*?)\\n\\}"))?.[1];
  assert.ok(body, name + " model must exist");
  return body;
};

test("Task 09 adds immutable assets, one current pointer and durable upload state", () => {
  const item = model("ClothingItem");
  assert.match(item, /fabricNotes\s+String\?/);
  assert.match(item, /styleNotes\s+String\?/);
  assert.match(item, /imageAssets\s+ImageAsset\[\]/);
  assert.match(item, /imageOperations\s+ImageUploadOperation\[\]/);
  assert.match(item, /@@unique\(\[id, orderId\]\)/);

  const order = model("Order");
  assert.match(order, /@@unique\(\[id, businessId\]\)/);
  assert.match(order, /imageAssets\s+ImageAsset\[\]/);
  assert.match(order, /imageOperations\s+ImageUploadOperation\[\]/);

  const asset = model("ImageAsset");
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
    "createdAt",
  ]) {
    assert.match(asset, new RegExp(field + "\\s+"));
  }
  assert.match(asset, /originalProviderAssetId\s+String\?/);
  assert.match(asset, /previewProviderAssetId\s+String\?/);
  assert.match(asset, /@@unique\(\[id, clothingItemId, orderId, businessId, kind\]\)/);
  assert.match(asset, /@@unique\(\[providerEnvironment, originalProviderPublicId\]\)/);
  assert.match(asset, /@@unique\(\[providerEnvironment, previewProviderPublicId\]\)/);

  const pointer = model("ClothingItemImage");
  assert.match(pointer, /asset\s+ImageAsset\s+@relation\(fields: \[assetId, clothingItemId, orderId, businessId, kind\], references: \[id, clothingItemId, orderId, businessId, kind\], onDelete: Restrict\)/);
  assert.match(pointer, /@@unique\(\[clothingItemId, kind\]\)/);

  const operation = model("ImageUploadOperation");
  assert.match(operation, /expectedAsset\s+ImageAsset\?\s+@relation\("UploadExpectedAsset"/);
  assert.match(operation, /resultAsset\s+ImageAsset\?\s+@relation\("UploadResultAsset"/);
  assert.match(operation, /resultAssetId\s+String\?\s+@unique/);
  assert.match(operation, /@@unique\(\[businessId, providerEnvironment, idempotencyKey\]\)/);
});

test("the frozen Task 08 baseline predates private images but contains orders", () => {
  assert.doesNotMatch(baseline, /model (?:ImageAsset|ClothingItemImage|ImageUploadOperation) \{/);
  assert.match(baseline, /model Order \{/);
  assert.match(baseline, /model ClothingItem \{/);
});

test("the prepared image migration is one additive verified migration", () => {
  assertImageMigration(migration);
  assert.doesNotMatch(migration, /DELETE FROM|TRUNCATE|DROP TABLE|DROP COLUMN|DROP INDEX|ON DELETE CASCADE|CREATE TRIGGER/i);
  assert.equal((migration.match(/CREATE TABLE /g) || []).length, 3);
  assert.equal((migration.match(/CREATE TYPE /g) || []).length, 2);
  assert.doesNotMatch(withoutImageChecks(migration), /_check" CHECK/);
  assert.match(migration, /"ImageAsset_preview_format_check" CHECK/);
  assert.match(migration, /"ClothingItem_fabric_notes_length_check" CHECK/);
  assert.doesNotMatch(migration, /[ \t]+$/m);
  assert.match(
    migration,
    /CREATE UNIQUE INDEX "ImageUploadOperation_resultAssetId_key" ON "ImageUploadOperation"\("resultAssetId"\)/,
  );
  assert.match(migration, /"ImageUploadOperation_lease_consistency_check" CHECK/);
  assert.match(migration, /"ImageUploadOperation_state_integrity_check" CHECK/);
  assert.match(migration, /"ImageUploadOperation_fingerprint_check" CHECK/);
  assert.match(migration, /"originalBytes" BETWEEN 1 AND 3000000/);
  assert.match(migration, /"previewBytes" BETWEEN 1 AND 1000000/);
});

for (const [name, sql] of [
  ["a destructive statement", migration + '\nDROP TABLE "ImageAsset";'],
  ["cascading deletion", migration.replace("ON DELETE RESTRICT", "ON DELETE CASCADE")],
  ["a database trigger", migration + '\nCREATE TRIGGER "ImageAsset_lock" BEFORE UPDATE ON "ImageAsset" FOR EACH ROW EXECUTE FUNCTION lock_asset();'],
  ["a missing composite asset foreign key", migration.replace(/ALTER TABLE "ClothingItemImage" ADD CONSTRAINT[^\n]+\n?/, "")],
  ["missing provider identity uniqueness", migration.replace(/CREATE UNIQUE INDEX "ImageAsset_providerEnvironment_originalProviderPublicId_key"[^\n]+\n?/, "")],
  ["a missing preview format check", migration.replace(/ALTER TABLE "ImageAsset" ADD CONSTRAINT "ImageAsset_preview_format_check"[^\n]+\n?/, "")],
  ["a missing fabric notes check", migration.replace(/ALTER TABLE "ClothingItem" ADD CONSTRAINT "ClothingItem_fabric_notes_length_check"[^\n]+\n?/, "")],
  ["a missing fingerprint check", migration.replace(/ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_fingerprint_check"[^\n]+\n?/, "")],
  ["a missing lease consistency check", migration.replace(/ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_lease_consistency_check"[^\n]+\n?/, "")],
  ["a missing state integrity check", migration.replace(/ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_state_integrity_check" CHECK \([\s\S]*?\n  \);\n?/, "")],
  ["a missing unique result asset", migration.replace(/CREATE UNIQUE INDEX "ImageUploadOperation_resultAssetId_key"[^\n]+\n?/, "")],
  ["an unbounded original byte limit", migration.replaceAll('"originalBytes" BETWEEN 1 AND 3000000', '"originalBytes" > 0')],
]) {
  test("independent image-migration check rejects " + name, () => {
    // Fixture strings only; never mutate migrations or connect to PostgreSQL.
    assert.throws(() => assertImageMigration(sql));
  });
}
