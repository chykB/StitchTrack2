import assert from "node:assert/strict";

// Independent invariants for the prepared Task 06 migration. The complete Prisma
// diff comparison still runs separately; this does not replace SQL equivalence.
export function assertCustomerMigration(sql) {
  const statements = sql.replace(/--[^\n]*/g, "").replaceAll("\r\n", "\n");
  assert.doesNotMatch(statements, /\b(DELETE\s+FROM|TRUNCATE|DROP\s+TABLE|DROP\s+COLUMN|ALTER\s+TABLE\s+"Customer"\s+DROP)\b/i,
    "Task 06 must not destroy existing business history.");
  assert.doesNotMatch(statements, /ON DELETE CASCADE/i, "Customer deletion must not cascade.");
  assert.equal((statements.match(/CREATE TABLE /g) || []).length, 1);
  assert.equal((statements.match(/CREATE TABLE "Customer" \(/g) || []).length, 1);

  const table = statements.split('CREATE TABLE "Customer" (')[1]?.split("\n);")[0];
  assert.ok(table, "Customer table must be created.");
  for (const field of ["id", "businessId", "fullName", "createdAt", "updatedAt"]) {
    assert.match(table, new RegExp('"' + field + '" (?:TEXT|TIMESTAMP\\(3\\)) NOT NULL'), "Customer." + field + " must be required.");
  }
  for (const field of ["email", "phone", "notes"]) {
    assert.match(table, new RegExp('"' + field + '" TEXT,'), "Customer." + field + " must be optional.");
  }
  assert.match(table, /"createdAt" TIMESTAMP\(3\) NOT NULL DEFAULT CURRENT_TIMESTAMP/);
  assert.match(table, /"updatedAt" TIMESTAMP\(3\) NOT NULL DEFAULT CURRENT_TIMESTAMP/);
  assert.match(table, /CONSTRAINT "Customer_pkey" PRIMARY KEY \("id"\)/);

  assert.match(statements, /CREATE INDEX "Customer_businessId_idx" ON "Customer"\("businessId"\)/);
  assert.match(statements, /CREATE INDEX "Customer_businessId_fullName_idx" ON "Customer"\("businessId", "fullName"\)/);
  assert.doesNotMatch(statements, /CREATE UNIQUE INDEX "[^"]+" ON "Customer"\("(?:fullName|email|phone)"\)/,
    "Customer names and contact details must not be unique.");
  assert.match(statements, /ALTER TABLE "Customer" ADD CONSTRAINT "Customer_businessId_fkey" FOREIGN KEY \("businessId"\) REFERENCES "Business"\("id"\) ON DELETE RESTRICT ON UPDATE CASCADE/);
}
