import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assertAgreementMigration, withoutAgreementStatements } from "../../scripts/check-agreement-migration.mjs";

const schema = readFileSync("prisma/schema.prisma", "utf8");
const baseline = readFileSync("prisma/baselines/task10.prisma", "utf8");
const migration = readFileSync("prisma/migrations/20261222000000_agreement_versions/migration.sql", "utf8");

const model = (name: string) => {
  const body = schema.match(new RegExp("model " + name + " \\{([\\s\\S]*?)\\n\\}"))?.[1];
  assert.ok(body, name + " model must exist");
  return body;
};

const removeLine = (sql: string, fragment: string) => {
  assert.ok(sql.includes(fragment), "Fixture mutation must target existing SQL: " + fragment);
  return sql.split("\n").filter((line) => !line.includes(fragment)).join("\n");
};

test("Task 11 reuses ClothingItem as the draft and records immutable submitted versions scoped to one item", () => {
  assert.doesNotMatch(schema, /model Agreement\s*\{/);
  assert.doesNotMatch(schema, /model AgreementDraft\s*\{/);
  assert.doesNotMatch(schema, /enum AgreementState/);
  assert.match(model("ClothingItem"), /agreementVersions\s+AgreementVersion\[\]/);

  const state = schema.match(/enum AgreementVersionState \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(state, "AgreementVersionState enum must exist");
  assert.deepEqual(state.trim().split(/\s+/), ["SUBMITTED", "APPROVED", "REJECTED", "WITHDRAWN"]);

  const agreement = model("AgreementVersion");
  for (const field of [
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
    assert.match(agreement, new RegExp(field + "\\s+"), "AgreementVersion." + field + " must exist");
  }
  for (const field of ["notes", "fabricNotes", "styleNotes"]) {
    assert.match(agreement, new RegExp(field + "\\s+String\\?"), "AgreementVersion." + field + " must be optional");
  }
  assert.match(agreement, /state\s+AgreementVersionState\s+@default\(SUBMITTED\)/);
  assert.match(agreement, /price\s+Decimal\s+@db\.Decimal\(12, 2\)/);
  assert.match(agreement, /deliveryDate\s+DateTime\s+@db\.Date/);
  assert.match(agreement, /submittedAt\s+DateTime\s+@default\(now\(\)\)/);

  assert.match(
    agreement,
    /order\s+Order\s+@relation\(fields: \[orderId, customerId, businessId\], references: \[id, customerId, businessId\], onDelete: Restrict, onUpdate: Restrict\)/,
  );
  assert.match(
    agreement,
    /clothingItem\s+ClothingItem\s+@relation\(fields: \[clothingItemId, orderId\], references: \[id, orderId\], onDelete: Restrict, onUpdate: Restrict\)/,
  );
  assert.match(
    agreement,
    /measurementVersion\s+MeasurementVersion\s+@relation\(fields: \[measurementVersionId, customerId\], references: \[id, customerId\], onDelete: Restrict, onUpdate: Restrict\)/,
  );
  assert.match(agreement, /images\s+AgreementVersionImage\[\]/);

  assert.match(agreement, /@@unique\(\[clothingItemId, version\]\)/);
  assert.match(agreement, /@@unique\(\[clothingItemId, idempotencyKey\]\)/);
  assert.match(agreement, /@@unique\(\[id, clothingItemId, orderId, businessId\]\)/);
  assert.match(agreement, /@@index\(\[orderId, customerId\]\)/);
  assert.match(agreement, /@@index\(\[businessId, customerId, submittedAt\]\)/);
  assert.match(agreement, /@@index\(\[measurementVersionId, customerId\]\)/);

  assert.match(model("Order"), /agreementVersions\s+AgreementVersion\[\]/);
  assert.match(model("Order"), /@@unique\(\[id, customerId, businessId\]\)/);
  assert.match(model("MeasurementVersion"), /agreementVersions\s+AgreementVersion\[\]/);
  assert.match(model("ImageAsset"), /agreementVersionImages\s+AgreementVersionImage\[\]/);
});

test("Task 11 binds exact image assets and image kinds to the same business, order and clothing item", () => {
  const image = model("AgreementVersionImage");
  for (const field of [
    "agreementVersionId",
    "businessId",
    "orderId",
    "clothingItemId",
    "kind",
    "assetId",
    "createdAt",
  ]) {
    assert.match(image, new RegExp(field + "\\s+"), "AgreementVersionImage." + field + " must exist");
  }
  assert.match(
    image,
    /agreementVersion\s+AgreementVersion\s+@relation\(fields: \[agreementVersionId, clothingItemId, orderId, businessId\], references: \[id, clothingItemId, orderId, businessId\], onDelete: Restrict, onUpdate: Restrict\)/,
  );
  assert.match(
    image,
    /asset\s+ImageAsset\s+@relation\(fields: \[assetId, clothingItemId, orderId, businessId, kind\], references: \[id, clothingItemId, orderId, businessId, kind\], onDelete: Restrict, onUpdate: Restrict\)/,
  );
  assert.match(image, /@@unique\(\[agreementVersionId, kind\]\)/);
  assert.match(image, /@@index\(\[assetId\]\)/);
  assert.match(image, /@@index\(\[businessId, orderId, clothingItemId\]\)/);
});

test("the frozen Task 10 baseline predates agreements and preserves the committed Task 10 schema", () => {
  for (const name of [
    "AgreementVersion",
    "AgreementVersionImage",
    "AgreementVersionState",
    "agreementVersions",
    "agreementVersionImages",
  ]) {
    assert.doesNotMatch(baseline, new RegExp(name), "Task 10 baseline must not contain " + name);
  }
  assert.doesNotMatch(baseline, /@@unique\(\[id, customerId, businessId\]\)/);
  assert.match(baseline, /model Order\s*\{/);
  assert.match(baseline, /model ImageAsset\s*\{/);
  assert.match(baseline, /model MeasurementVersion\s*\{/);
  assert.match(baseline, /model ClientTermsAcceptance\s*\{/);
});

test("the prepared agreement migration is one additive verified migration", () => {
  assertAgreementMigration(migration);
  assert.doesNotMatch(migration, /[ \t]+$/m);
  assert.doesNotMatch(migration, /\bCREATE TRIGGER\b|\bDROP\s+(?:TABLE|COLUMN|INDEX|CONSTRAINT|TYPE)\b/i);
  assert.doesNotMatch(migration, /\b(?:INSERT INTO|UPDATE "|DELETE FROM|TRUNCATE)\b/);
  assert.match(migration, /CREATE TYPE "AgreementVersionState" AS ENUM \('SUBMITTED'\);/);
  assert.equal((migration.match(/CREATE TABLE /g) || []).length, 2);
  assert.equal((migration.match(/CREATE (?:UNIQUE )?INDEX /g) || []).length, 11);
  assert.equal((migration.match(/ADD CONSTRAINT "[^"]+" FOREIGN KEY/g) || []).length, 5);
  assert.equal((migration.match(/ON DELETE RESTRICT ON UPDATE RESTRICT/g) || []).length, 5);

  assert.match(migration, /"price" DECIMAL\(12,2\) NOT NULL/);
  assert.match(migration, /"deliveryDate" DATE NOT NULL/);
  assert.match(
    migration,
    /CREATE UNIQUE INDEX "AgreementVersion_one_submitted_per_item_key" ON "AgreementVersion"\("clothingItemId"\) WHERE "state" = 'SUBMITTED';/,
  );
  assert.match(migration, /"AgreementVersion_version_check" CHECK \("version" >= 1\)/);
  assert.match(
    migration,
    /"AgreementVersion_price_check" CHECK \("price" > 0 AND "price" NOT IN \('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric\)\)/,
  );
  assert.match(migration, /"AgreementVersion_description_check" CHECK \(char_length\(btrim\("description"\)\) > 0\)/);
  assert.match(migration, /"AgreementVersion_source_revision_check" CHECK \("sourceRevision" >= 0\)/);
  assert.match(migration, /"AgreementVersion_idempotency_key_check" CHECK \(char_length\(btrim\("idempotencyKey"\)\) > 0\)/);
  assert.match(migration, /"AgreementVersion_request_fingerprint_check" CHECK \("requestFingerprint" ~ '\^\[0-9a-f\]\{64\}\$'\)/);

  assert.match(migration, /CREATE UNIQUE INDEX "AgreementVersion_clothingItemId_version_key"/);
  assert.match(migration, /CREATE UNIQUE INDEX "AgreementVersion_clothingItemId_idempotencyKey_key"/);
  assert.match(migration, /CREATE UNIQUE INDEX "AgreementVersionImage_agreementVersionId_kind_key"/);
  assert.match(migration, /CREATE UNIQUE INDEX "Order_id_customerId_businessId_key" ON "Order"\("id", "customerId", "businessId"\)/);
  assert.match(migration, /"AgreementVersion_clothingItemId_orderId_fkey"/);
  assert.match(migration, /"AgreementVersion_measurementVersionId_customerId_fkey"/);
  assert.match(migration, /"AgreementVersionImage_assetId_clothingItemId_orderId_busin_fkey"/);

  const generatedOnly = withoutAgreementStatements(migration);
  assert.match(generatedOnly, /CREATE TABLE "AgreementVersion"/);
  assert.doesNotMatch(generatedOnly, /Task 11 custom integrity constraints|_check|one_submitted_per_item_key|requestFingerprint_check/);
});

for (const [name, sql] of [
  ["a destructive table drop", migration + '\nDROP TABLE "AgreementVersion";'],
  ["a truncate", migration + '\nTRUNCATE "Order";'],
  ["a data deletion", migration + '\nDELETE FROM "AgreementVersion";'],
  ["a data rewrite", migration + '\nUPDATE "Order" SET "customerId" = "customerId";'],
  ["cascading deletion", migration.replace("ON DELETE RESTRICT", "ON DELETE CASCADE")],
  [
    "a database trigger",
    migration + '\nCREATE TRIGGER "AgreementVersion_lock" BEFORE UPDATE ON "AgreementVersion" FOR EACH ROW EXECUTE FUNCTION lock_agreement();',
  ],
  [
    "a missing order ownership foreign key",
    removeLine(migration, 'ADD CONSTRAINT "AgreementVersion_orderId_customerId_businessId_fkey"'),
  ],
  [
    "a missing clothing-item ownership foreign key",
    removeLine(migration, 'ADD CONSTRAINT "AgreementVersion_clothingItemId_orderId_fkey"'),
  ],
  [
    "a missing measurement ownership foreign key",
    removeLine(migration, 'ADD CONSTRAINT "AgreementVersion_measurementVersionId_customerId_fkey"'),
  ],
  [
    "a missing agreement image ownership foreign key",
    removeLine(migration, 'ADD CONSTRAINT "AgreementVersionImage_agreementVersionId_clothingItemId_or_fkey"'),
  ],
  [
    "a missing exact image asset and kind foreign key",
    removeLine(migration, 'ADD CONSTRAINT "AgreementVersionImage_assetId_clothingItemId_orderId_busin_fkey"'),
  ],
  [
    "a missing version uniqueness index",
    removeLine(migration, 'CREATE UNIQUE INDEX "AgreementVersion_clothingItemId_version_key"'),
  ],
  [
    "a missing idempotency uniqueness index",
    removeLine(migration, 'CREATE UNIQUE INDEX "AgreementVersion_clothingItemId_idempotencyKey_key"'),
  ],
  [
    "a missing composite agreement version key",
    removeLine(migration, 'CREATE UNIQUE INDEX "AgreementVersion_id_clothingItemId_orderId_businessId_key"'),
  ],
  [
    "a missing order ownership target key",
    removeLine(migration, 'CREATE UNIQUE INDEX "Order_id_customerId_businessId_key"'),
  ],
  [
    "a missing image-kind uniqueness index",
    removeLine(migration, 'CREATE UNIQUE INDEX "AgreementVersionImage_agreementVersionId_kind_key"'),
  ],
  [
    "a missing partial pending uniqueness index",
    removeLine(migration, 'CREATE UNIQUE INDEX "AgreementVersion_one_submitted_per_item_key"'),
  ],
  [
    "a non-unique pending index",
    migration.replace(
      'CREATE UNIQUE INDEX "AgreementVersion_one_submitted_per_item_key"',
      'CREATE INDEX "AgreementVersion_one_submitted_per_item_key"',
    ),
  ],
  [
    "a pending index that does not target submitted versions",
    migration.replace('WHERE "state" = \'SUBMITTED\'', 'WHERE "state" = \'SUBMITTED\' OR true'),
  ],
  [
    "a missing version check",
    removeLine(migration, 'ADD CONSTRAINT "AgreementVersion_version_check"'),
  ],
  [
    "a missing positive price check",
    removeLine(migration, 'ADD CONSTRAINT "AgreementVersion_price_check"'),
  ],
  [
    "a missing description check",
    removeLine(migration, 'ADD CONSTRAINT "AgreementVersion_description_check"'),
  ],
  [
    "a missing source revision check",
    removeLine(migration, 'ADD CONSTRAINT "AgreementVersion_source_revision_check"'),
  ],
  [
    "a missing idempotency key check",
    removeLine(migration, 'ADD CONSTRAINT "AgreementVersion_idempotency_key_check"'),
  ],
  [
    "a missing request fingerprint check",
    removeLine(migration, 'ADD CONSTRAINT "AgreementVersion_request_fingerprint_check"'),
  ],
  [
    "a zero version accepted",
    migration.replace('CHECK ("version" >= 1)', 'CHECK ("version" >= 0)'),
  ],
  [
    "a zero price accepted",
    migration.replace('CHECK ("price" > 0', 'CHECK ("price" >= 0'),
  ],
  [
    "a non-finite price accepted",
    migration.replace(
      `CHECK ("price" > 0 AND "price" NOT IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric))`,
      'CHECK ("price" > 0)',
    ),
  ],
  [
    "a whitespace-only description accepted",
    migration.replace('char_length(btrim("description")) > 0', 'char_length("description") >= 0'),
  ],
  [
    "a negative source revision accepted",
    migration.replace('CHECK ("sourceRevision" >= 0)', 'CHECK ("sourceRevision" >= -1)'),
  ],
  [
    "a whitespace-only idempotency key accepted",
    migration.replace('char_length(btrim("idempotencyKey")) > 0', 'char_length("idempotencyKey") >= 0'),
  ],
  [
    "a loose request fingerprint format",
    migration.replace(
      `CHECK ("requestFingerprint" ~ '^[0-9a-f]{64}$')`,
      'CHECK (char_length("requestFingerprint") = 64)',
    ),
  ],
  [
    "a required notes field",
    migration.replace('"notes" TEXT,', '"notes" TEXT NOT NULL,'),
  ],
  [
    "a reduced price precision",
    migration.replace('"price" DECIMAL(12,2) NOT NULL', '"price" DECIMAL(14,2) NOT NULL'),
  ],
  [
    "a timestamp delivery date",
    migration.replace('"deliveryDate" DATE NOT NULL', '"deliveryDate" TIMESTAMP(3) NOT NULL'),
  ],
  [
    "an additional unapproved future agreement state",
    migration.replace(
      `CREATE TYPE "AgreementVersionState" AS ENUM ('SUBMITTED');`,
      `CREATE TYPE "AgreementVersionState" AS ENUM ('SUBMITTED', 'APPROVED');`,
    ),
  ],
  [
    "an unreviewed extra custom statement",
    migration + '\nALTER TABLE "AgreementVersion" ADD CONSTRAINT "AgreementVersion_extra_check" CHECK ("price" > 0);',
  ],
  [
    "a duplicated custom block marker",
    migration + '\n-- Task 11 custom integrity constraints.\n',
  ],
  [
    "a missing custom block marker",
    removeLine(migration, "-- Task 11 custom integrity constraints."),
  ],
]) {
  test("independent agreement-migration check rejects " + name, () => {
    // Fixture strings only; never mutate migrations or connect to PostgreSQL.
    assert.throws(() => assertAgreementMigration(sql));
  });
}
