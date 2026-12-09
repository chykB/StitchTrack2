import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assertCustomerMigration } from "../../scripts/check-customer-migration.mjs";

const schema = readFileSync("prisma/schema.prisma", "utf8");
const baseline = readFileSync("prisma/baselines/task05.prisma", "utf8");
const migration = readFileSync("prisma/migrations/20261207000000_customer_records/migration.sql", "utf8");

test("Task 06 adds one owned, non-unique customer record model with optional contact fields", () => {
  const customer = schema.match(/model Customer \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(customer, "Customer model must exist");
  assert.match(customer, /businessId\s+String\n/);
  assert.match(customer, /business\s+Business\s+@relation\(fields: \[businessId\], references: \[id\], onDelete: Restrict\)/);
  assert.match(customer, /fullName\s+String\n/);
  for (const field of ["email", "phone", "notes"]) assert.match(customer, new RegExp(field + "\\s+String\\?"));
  assert.match(customer, /createdAt\s+DateTime\s+@default\(now\(\)\)/);
  assert.match(customer, /updatedAt\s+DateTime\s+@default\(now\(\)\)\s+@updatedAt/);
  assert.match(customer, /@@index\(\[businessId\]\)/);
  assert.match(customer, /@@index\(\[businessId, fullName\]\)/);
  assert.match(customer, /@@unique\(\[id, businessId\]\)/);
  assert.doesNotMatch(customer, /^\s*(?:fullName|email|phone)\s+String\??\s+@unique/m);
  const business = schema.match(/model Business \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(business); assert.match(business, /customers\s+Customer\[\]/);
});

test("the frozen Task 05 baseline predates Customer and retains unique business ownership", () => {
  assert.doesNotMatch(baseline, /model Customer/);
  assert.match(baseline, /ownerId\s+String\s+@unique/);
  assert.match(schema, /model Customer/);
});

test("the prepared migration creates the table, indexes and restrictive business foreign key only", () => {
  assertCustomerMigration(migration);
  assert.doesNotMatch(migration, /DELETE FROM|UPDATE "|TRUNCATE|DROP TABLE|DROP COLUMN|ON DELETE CASCADE/i);
  assert.equal((migration.match(/CREATE TABLE /g) || []).length, 1);
});

for (const [name, sql] of [
  ["missing business foreign key", migration.replace(/ALTER TABLE "Customer" ADD CONSTRAINT[^\n]+\n?/, "")],
  ["cascading deletion", migration.replace("ON DELETE RESTRICT", "ON DELETE CASCADE")],
  ["unique customer email", migration.replace("-- AddForeignKey", 'CREATE UNIQUE INDEX "Customer_email_key" ON "Customer"("email");\n\n-- AddForeignKey')],
  ["required email", migration.replace('"email" TEXT,', '"email" TEXT NOT NULL,')],
  ["missing business index", migration.replace('CREATE INDEX "Customer_businessId_idx" ON "Customer"("businessId");', "")],
  ["destructive table drop", migration + '\nDROP TABLE "Business";'],
]) {
  test("independent customer-migration check rejects " + name, () => {
    // Fixture strings only; never mutate migrations or connect to PostgreSQL.
    assert.throws(() => assertCustomerMigration(sql), /Task 06|Customer|business/);
  });
}
