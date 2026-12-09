import assert from "node:assert/strict";

const CHECK_CONSTRAINTS = [
  "MeasurementVersion_version_check",
  "MeasurementEntry_value_check",
  "MeasurementEntry_position_check",
];

// The Prisma schema cannot express CHECK constraints, so they are appended to
// the generated migration. The offline diff comparison removes only these
// independently verified statements before comparing the rest.
export function withoutMeasurementChecks(sql) {
  return sql
    .replaceAll("\r\n", "\n")
    .split("\n")
    .filter((line) => !CHECK_CONSTRAINTS.some((name) => line.includes('ADD CONSTRAINT "' + name + '"')))
    .filter((line) => !line.startsWith("-- Task 07 integrity checks") && !line.startsWith("-- these are kept in the additive migration"))
    .join("\n");
}

// Independent invariants for the prepared Task 07 migration. The complete
// Prisma diff comparison still runs separately; this does not replace SQL
// equivalence and never connects to PostgreSQL.
export function assertMeasurementMigration(sql) {
  const statements = sql.replace(/--[^\n]*/g, "").replaceAll("\r\n", "\n");
  assert.doesNotMatch(
    statements,
    /\b(?:DELETE\s+FROM|TRUNCATE|DROP\s+(?:TABLE|COLUMN|INDEX|CONSTRAINT)|UPDATE\s+")/i,
    "Task 07 must be additive and must not modify existing business history.",
  );
  assert.doesNotMatch(statements, /ON DELETE CASCADE/i, "Measurement deletion must not cascade.");
  assert.doesNotMatch(statements, /CREATE\s+TRIGGER/i, "Task 07 must not introduce database triggers.");
  assert.equal((statements.match(/CREATE TABLE /g) || []).length, 2);
  assert.equal((statements.match(/CREATE TABLE "MeasurementVersion" \(/g) || []).length, 1);
  assert.equal((statements.match(/CREATE TABLE "MeasurementEntry" \(/g) || []).length, 1);
  assert.match(statements, /CREATE TYPE "MeasurementUnit" AS ENUM \('CENTIMETRES', 'INCHES'\)/);

  const version = statements.split('CREATE TABLE "MeasurementVersion" (')[1]?.split("\n);")[0];
  assert.ok(version, "MeasurementVersion table must be created.");
  for (const field of ["id", "businessId", "customerId", "version", "unit", "recordedAt"]) {
    assert.match(version, new RegExp('"' + field + '" (?:TEXT|INTEGER|TIMESTAMP\\(3\\)|"MeasurementUnit") NOT NULL'), "MeasurementVersion." + field + " must be required.");
  }
  assert.match(version, /"note" TEXT,/);
  assert.match(version, /CONSTRAINT "MeasurementVersion_pkey" PRIMARY KEY \("id"\)/);

  const entry = statements.split('CREATE TABLE "MeasurementEntry" (')[1]?.split("\n);")[0];
  assert.ok(entry, "MeasurementEntry table must be created.");
  for (const field of ["id", "versionId", "name", "value", "position"]) {
    assert.match(entry, new RegExp('"' + field + '" (?:TEXT|DECIMAL\\(6,2\\)|INTEGER) NOT NULL'), "MeasurementEntry." + field + " must be required.");
  }
  assert.match(entry, /CONSTRAINT "MeasurementEntry_pkey" PRIMARY KEY \("id"\)/);

  assert.match(statements, /CREATE UNIQUE INDEX "MeasurementVersion_customerId_version_key" ON "MeasurementVersion"\("customerId", "version"\)/);
  assert.match(statements, /CREATE UNIQUE INDEX "MeasurementEntry_versionId_name_key" ON "MeasurementEntry"\("versionId", "name"\)/);
  assert.match(statements, /CREATE UNIQUE INDEX "Customer_id_businessId_key" ON "Customer"\("id", "businessId"\)/);
  assert.doesNotMatch(statements, /CREATE (?:UNIQUE )?INDEX "[^"]+" ON "MeasurementVersion"\("customerId"\)/,
    "The customer/version unique index already supports customer-scoped reads.");
  assert.doesNotMatch(statements, /CREATE (?:UNIQUE )?INDEX "[^"]+" ON "MeasurementEntry"\("versionId"\)/,
    "The version/name unique index already supports version-scoped reads.");

  assert.match(statements, /ALTER TABLE "MeasurementVersion" ADD CONSTRAINT "MeasurementVersion_customerId_businessId_fkey" FOREIGN KEY \("customerId", "businessId"\) REFERENCES "Customer"\("id", "businessId"\) ON DELETE RESTRICT ON UPDATE CASCADE/);
  assert.match(statements, /ALTER TABLE "MeasurementEntry" ADD CONSTRAINT "MeasurementEntry_versionId_fkey" FOREIGN KEY \("versionId"\) REFERENCES "MeasurementVersion"\("id"\) ON DELETE RESTRICT ON UPDATE CASCADE/);

  assert.match(statements, /"MeasurementVersion_version_check" CHECK \("version" >= 1\)/);
  assert.match(statements, /"MeasurementEntry_position_check" CHECK \("position" >= 0\)/);
  assert.match(statements, /"MeasurementEntry_value_check" CHECK \("value" > 0 AND "value" NOT IN \('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric\)\)/);
}
