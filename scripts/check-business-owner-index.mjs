import assert from "node:assert/strict";

// Independent invariant for this specific, unapplied Task 05 transition.
// Keep the complete Prisma diff comparison too: this is not a SQL equivalence check.
export function assertBusinessOwnerIndexReplacement(sql) {
  const statements = sql.replace(/--[^\n]*/g, "").split(";")
    .map(statement => statement.replace(/\s+/g, " ").trim()).filter(Boolean);
  assert.deepEqual(statements, [
    'DROP INDEX "Business_ownerId_idx"',
    'CREATE UNIQUE INDEX "Business_ownerId_key" ON "Business"("ownerId")',
  ], "Task 05 must replace the non-unique owner index with exactly one unique owner index.");
}
