import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assertMeasurementMigration, withoutMeasurementChecks } from "../../scripts/check-measurement-migration.mjs";

const schema = readFileSync("prisma/schema.prisma", "utf8");
const baseline = readFileSync("prisma/baselines/task06.prisma", "utf8");
const migration = readFileSync("prisma/migrations/20261208000000_measurement_history/migration.sql", "utf8");

const model = (name: string) => {
  const body = schema.match(new RegExp("model " + name + " \\{([\\s\\S]*?)\\n\\}"))?.[1];
  assert.ok(body, name + " model must exist");
  return body;
};

test("Task 07 adds immutable measurement versions owned through a composite customer key", () => {
  const customer = model("Customer");
  assert.match(customer, /measurementVersions\s+MeasurementVersion\[\]/);
  assert.match(customer, /@@unique\(\[id, businessId\]\)/);

  const version = model("MeasurementVersion");
  for (const field of ["id", "businessId", "customerId", "version", "unit", "note", "recordedAt"]) {
    assert.match(version, new RegExp(field + "\\s+"));
  }
  assert.doesNotMatch(version, /updatedAt/);
  assert.match(version, /customer\s+Customer\s+@relation\(fields: \[customerId, businessId\], references: \[id, businessId\], onDelete: Restrict\)/);
  assert.match(version, /@@unique\(\[customerId, version\]\)/);
  assert.doesNotMatch(version, /@@index\(\[customerId\]\)/);

  const entry = model("MeasurementEntry");
  assert.match(entry, /value\s+Decimal\s+@db\.Decimal\(6, 2\)/);
  assert.match(entry, /position\s+Int/);
  assert.match(entry, /version\s+MeasurementVersion\s+@relation\(fields: \[versionId\], references: \[id\], onDelete: Restrict\)/);
  assert.match(entry, /@@unique\(\[versionId, name\]\)/);
  assert.doesNotMatch(entry, /@@index\(\[versionId\]\)/);

  const unit = schema.match(/enum MeasurementUnit \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(unit);
  assert.match(unit, /CENTIMETRES/);
  assert.match(unit, /INCHES/);
  assert.doesNotMatch(schema, /model (?:Order|ClothingItem|Agreement|Image)/);
});

test("the frozen Task 06 baseline predates measurements but contains the deployed customer model", () => {
  assert.doesNotMatch(baseline, /model Measurement|enum MeasurementUnit/);
  assert.match(baseline, /model Customer/);
  assert.match(baseline, /model Business/);
});

test("the prepared measurement migration is additive and enforces approved invariants", () => {
  assertMeasurementMigration(migration);
  assert.doesNotMatch(migration, /DELETE FROM|TRUNCATE|DROP TABLE|DROP COLUMN|DROP INDEX|ON DELETE CASCADE|CREATE TRIGGER/i);
  assert.equal((migration.match(/CREATE TABLE /g) || []).length, 2);
  assert.doesNotMatch(withoutMeasurementChecks(migration), /_check" CHECK/);
});

for (const [name, sql] of [
  ["a destructive statement", migration + '\nDROP TABLE "Customer";'],
  ["cascading deletion", migration.replace("ON DELETE RESTRICT", "ON DELETE CASCADE")],
  ["a database trigger", migration + '\nCREATE TRIGGER "MeasurementVersion_immutable" BEFORE UPDATE ON "MeasurementVersion" FOR EACH ROW EXECUTE FUNCTION prevent_update();'],
  ["a floating-point value", migration.replace("DECIMAL(6,2)", "DOUBLE PRECISION")],
  ["a missing version check", migration.replace('ALTER TABLE "MeasurementVersion" ADD CONSTRAINT "MeasurementVersion_version_check" CHECK ("version" >= 1);', "")],
  ["a missing position check", migration.replace('ALTER TABLE "MeasurementEntry" ADD CONSTRAINT "MeasurementEntry_position_check" CHECK ("position" >= 0);', "")],
  ["a value check that permits special numeric values", migration.replace(`CHECK ("value" > 0 AND "value" NOT IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric))`, `CHECK ("value" > 0)`)],
  ["a redundant single-column version index", migration.replace('CREATE UNIQUE INDEX "MeasurementEntry_versionId_name_key"', 'CREATE INDEX "MeasurementEntry_versionId_idx" ON "MeasurementEntry"("versionId");\n\nCREATE UNIQUE INDEX "MeasurementEntry_versionId_name_key"')],
  ["a missing composite customer foreign key", migration.replace(/ALTER TABLE "MeasurementVersion" ADD CONSTRAINT[^\n]+\n?/, "")],
  ["a missing sequential unique constraint", migration.replace('CREATE UNIQUE INDEX "MeasurementVersion_customerId_version_key" ON "MeasurementVersion"("customerId", "version");', "")],
]) {
  test("independent measurement-migration check rejects " + name, () => {
    // Fixture strings only; never mutate migrations or connect to PostgreSQL.
    assert.throws(() => assertMeasurementMigration(sql), /Task 07|Measurement|measurement|deletion|trigger|version/);
  });
}
