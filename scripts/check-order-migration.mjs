import assert from "node:assert/strict";

const CHECK_CONSTRAINTS = [
  "ClothingItem_price_check",
  "ClothingItem_revision_check",
];

// The Prisma schema cannot express CHECK constraints, so they are appended to
// the generated migration. The offline diff comparison removes only these
// independently verified statements before comparing the rest.
export function withoutOrderChecks(sql) {
  return sql
    .replaceAll("\r\n", "\n")
    .split("\n")
    .filter((line) => !CHECK_CONSTRAINTS.some((name) => line.includes('ADD CONSTRAINT "' + name + '"')))
    .filter((line) => !line.startsWith("-- Task 08 integrity checks") && !line.startsWith("-- these are kept in the additive migration"))
    .join("\n");
}

// Independent invariants for the prepared Task 08 migration. The complete
// Prisma diff comparison still runs separately; this does not replace SQL
// equivalence and never connects to PostgreSQL.
export function assertOrderMigration(sql) {
  const statements = sql.replace(/--[^\n]*/g, "").replaceAll("\r\n", "\n");
  assert.doesNotMatch(
    statements,
    /\b(?:DELETE\s+FROM|TRUNCATE|DROP\s+(?:TABLE|COLUMN|INDEX|CONSTRAINT)|UPDATE\s+")/i,
    "Task 08 must be additive and must not modify existing business history.",
  );
  assert.doesNotMatch(statements, /ON DELETE CASCADE/i, "Order and item deletion must not cascade.");
  assert.doesNotMatch(statements, /CREATE\s+TRIGGER/i, "Task 08 must not introduce database triggers.");
  assert.equal((statements.match(/CREATE TABLE /g) || []).length, 2);
  assert.equal((statements.match(/CREATE TABLE "Order" \(/g) || []).length, 1);
  assert.equal((statements.match(/CREATE TABLE "ClothingItem" \(/g) || []).length, 1);

  const order = statements.split('CREATE TABLE "Order" (')[1]?.split("\n);")[0];
  assert.ok(order, "Order table must be created.");
  for (const field of ["id", "businessId", "customerId", "createdAt", "updatedAt"]) {
    assert.match(order, new RegExp('"' + field + '" (?:TEXT|TIMESTAMP\\(3\\)) NOT NULL'), "Order." + field + " must be required.");
  }
  assert.match(order, /CONSTRAINT "Order_pkey" PRIMARY KEY \("id"\)/);

  const item = statements.split('CREATE TABLE "ClothingItem" (')[1]?.split("\n);")[0];
  assert.ok(item, "ClothingItem table must be created.");
  for (const field of ["id", "orderId", "customerId", "description", "revision", "createdAt", "updatedAt"]) {
    assert.match(item, new RegExp('"' + field + '" (?:TEXT|INTEGER|TIMESTAMP\\(3\\)) NOT NULL'), "ClothingItem." + field + " must be required.");
  }
  for (const field of ["notes", "measurementVersionId"]) {
    assert.match(item, new RegExp('"' + field + '" TEXT,'), "ClothingItem." + field + " must be optional.");
  }
  assert.match(item, /"price" DECIMAL\(12,2\),/);
  assert.match(item, /"deliveryDate" DATE,/);
  assert.match(item, /CONSTRAINT "ClothingItem_pkey" PRIMARY KEY \("id"\)/);

  assert.match(statements, /CREATE UNIQUE INDEX "Order_id_customerId_key" ON "Order"\("id", "customerId"\)/);
  assert.match(statements, /CREATE UNIQUE INDEX "MeasurementVersion_id_customerId_key" ON "MeasurementVersion"\("id", "customerId"\)/);
  assert.match(statements, /CREATE INDEX "Order_businessId_createdAt_idx" ON "Order"\("businessId", "createdAt"\)/);
  assert.match(statements, /CREATE INDEX "Order_customerId_createdAt_idx" ON "Order"\("customerId", "createdAt"\)/);
  assert.match(statements, /CREATE INDEX "ClothingItem_orderId_idx" ON "ClothingItem"\("orderId"\)/);
  assert.match(statements, /CREATE INDEX "ClothingItem_measurementVersionId_customerId_idx" ON "ClothingItem"\("measurementVersionId", "customerId"\)/);
  assert.equal(
    (statements.match(/CREATE (?:UNIQUE )?INDEX /g) || []).length,
    6,
    "Task 08 must create only the six reviewed indexes.",
  );

  assert.match(statements, /ALTER TABLE "Order" ADD CONSTRAINT "Order_customerId_businessId_fkey" FOREIGN KEY \("customerId", "businessId"\) REFERENCES "Customer"\("id", "businessId"\) ON DELETE RESTRICT ON UPDATE CASCADE/);
  assert.match(statements, /ALTER TABLE "ClothingItem" ADD CONSTRAINT "ClothingItem_orderId_customerId_fkey" FOREIGN KEY \("orderId", "customerId"\) REFERENCES "Order"\("id", "customerId"\) ON DELETE RESTRICT ON UPDATE CASCADE/);
  assert.match(statements, /ALTER TABLE "ClothingItem" ADD CONSTRAINT "ClothingItem_measurementVersionId_customerId_fkey" FOREIGN KEY \("measurementVersionId", "customerId"\) REFERENCES "MeasurementVersion"\("id", "customerId"\) ON DELETE RESTRICT ON UPDATE CASCADE/);

  assert.match(statements, /"ClothingItem_price_check" CHECK \("price" IS NULL OR \("price" > 0 AND "price" NOT IN \('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric\)\)\)/);
  assert.match(statements, /"ClothingItem_revision_check" CHECK \("revision" >= 0\)/);
}
