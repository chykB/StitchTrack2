import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assertOrderMigration, withoutOrderChecks } from "../../scripts/check-order-migration.mjs";

const schema = readFileSync("prisma/schema.prisma", "utf8");
const baseline = readFileSync("prisma/baselines/task07.prisma", "utf8");
const migration = readFileSync("prisma/migrations/20261209000000_orders_clothing_items/migration.sql", "utf8");

const model = (name: string) => {
  const body = schema.match(new RegExp("model " + name + " \\{([\\s\\S]*?)\\n\\}"))?.[1];
  assert.ok(body, name + " model must exist");
  return body;
};

test("Task 08 adds orders and independently editable clothing items through composite keys", () => {
  const order = model("Order");
  for (const field of ["id", "businessId", "customerId", "createdAt", "updatedAt"]) {
    assert.match(order, new RegExp(field + "\\s+"));
  }
  assert.match(order, /customer\s+Customer\s+@relation\(fields: \[customerId, businessId\], references: \[id, businessId\], onDelete: Restrict\)/);
  assert.match(order, /items\s+ClothingItem\[\]/);
  assert.match(order, /@@unique\(\[id, customerId\]\)/);
  assert.match(order, /@@index\(\[businessId, createdAt\]\)/);
  assert.match(order, /@@index\(\[customerId, createdAt\]\)/);

  const item = model("ClothingItem");
  for (const field of ["id", "orderId", "customerId", "description", "revision", "createdAt", "updatedAt"]) {
    assert.match(item, new RegExp(field + "\\s+"));
  }
  assert.match(item, /notes\s+String\?/);
  assert.match(item, /price\s+Decimal\?\s+@db\.Decimal\(12, 2\)/);
  assert.match(item, /deliveryDate\s+DateTime\?\s+@db\.Date/);
  assert.match(item, /measurementVersionId\s+String\?/);
  assert.match(item, /revision\s+Int\s+@default\(0\)/);
  assert.match(item, /order\s+Order\s+@relation\(fields: \[orderId, customerId\], references: \[id, customerId\], onDelete: Restrict\)/);
  assert.match(item, /measurementVersion\s+MeasurementVersion\?\s+@relation\(fields: \[measurementVersionId, customerId\], references: \[id, customerId\], onDelete: Restrict\)/);
  assert.match(item, /@@index\(\[orderId\]\)/);
  assert.match(item, /@@index\(\[measurementVersionId, customerId\]\)/);

  assert.match(model("Customer"), /orders\s+Order\[\]/);
  assert.match(model("MeasurementVersion"), /clothingItems\s+ClothingItem\[\]/);
  assert.match(model("MeasurementVersion"), /@@unique\(\[id, customerId\]\)/);
});

test("the frozen Task 07 baseline predates orders but contains the deployed measurement model", () => {
  assert.doesNotMatch(baseline, /model (?:Order|ClothingItem) \{/);
  assert.match(baseline, /model MeasurementVersion/);
  assert.match(baseline, /model Customer/);
});

test("the prepared order migration is one additive verified migration", () => {
  assertOrderMigration(migration);
  assert.doesNotMatch(migration, /DELETE FROM|TRUNCATE|DROP TABLE|DROP COLUMN|DROP INDEX|ON DELETE CASCADE|CREATE TRIGGER/i);
  assert.equal((migration.match(/CREATE TABLE /g) || []).length, 2);
  assert.doesNotMatch(withoutOrderChecks(migration), /_check" CHECK/);
  assert.match(migration, /"ClothingItem_price_check" CHECK/);
  assert.match(migration, /"ClothingItem_revision_check" CHECK/);
});

for (const [name, sql] of [
  ["a destructive statement", migration + '\nDROP TABLE "Order";'],
  ["cascading deletion", migration.replace("ON DELETE RESTRICT", "ON DELETE CASCADE")],
  ["a database trigger", migration + '\nCREATE TRIGGER "Order_lock" BEFORE UPDATE ON "Order" FOR EACH ROW EXECUTE FUNCTION lock_order();'],
  ["a floating-point price", migration.replace("DECIMAL(12,2)", "DOUBLE PRECISION")],
  ["a text delivery date", migration.replace('"deliveryDate" DATE,', '"deliveryDate" TEXT,')],
  ["a missing price check", migration.replace(/ALTER TABLE "ClothingItem" ADD CONSTRAINT "ClothingItem_price_check"[^\n]+\n?/, "")],
  ["a missing revision check", migration.replace(/ALTER TABLE "ClothingItem" ADD CONSTRAINT "ClothingItem_revision_check"[^\n]+\n?/, "")],
  ["a redundant order index", migration.replace(
    'CREATE UNIQUE INDEX "Order_id_customerId_key"',
    'CREATE INDEX "Order_customerId_idx" ON "Order"("customerId");\n\nCREATE UNIQUE INDEX "Order_id_customerId_key"',
  )],
  ["a missing composite order foreign key", migration.replace(/ALTER TABLE "Order" ADD CONSTRAINT[^\n]+\n?/, "")],
  ["a missing composite measurement foreign key", migration.replace(/ALTER TABLE "ClothingItem" ADD CONSTRAINT "ClothingItem_measurementVersionId_customerId_fkey"[^\n]+\n?/, "")],
]) {
  test("independent order-migration check rejects " + name, () => {
    // Fixture strings only; never mutate migrations or connect to PostgreSQL.
    assert.throws(() => assertOrderMigration(sql), /Task 08|Order|Clothing|clothing|deletion|trigger|price|revision/);
  });
}
