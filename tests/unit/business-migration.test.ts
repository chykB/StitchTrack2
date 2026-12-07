import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { assertBusinessOwnerIndexReplacement } from "../../scripts/check-business-owner-index.mjs";
test("Task 05 separately constrains owner uniqueness while retaining required ownership and nullable logo", () => {
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  const before = readFileSync("prisma/baselines/task04.prisma", "utf8");
  const migration = readFileSync("prisma/migrations/20261202000000_single_business_owner/migration.sql", "utf8");
  assert.match(schema, /ownerId\s+String\s+@unique/);
  assert.match(schema, /owner\s+User\s+@relation\(fields: \[ownerId\], references: \[id\], onDelete: Restrict\)/);
  assert.match(schema, /logoUrl\s+String\?/);
  assert.match(before, /@@index\(\[ownerId\]\)/);
  assert.match(migration, /CREATE UNIQUE INDEX "Business_ownerId_key" ON "Business"\("ownerId"\)/);
  assert.doesNotMatch(migration, /DELETE FROM|UPDATE |TRUNCATE|DROP TABLE|DROP COLUMN/i);
});

const initial = readFileSync("prisma/migrations/20261127000000_identity_business/migration.sql", "utf8");
const authentication = readFileSync("prisma/migrations/20261128000000_tailor_authentication/migration.sql", "utf8");
const replacement = readFileSync("prisma/migrations/20261202000000_single_business_owner/migration.sql", "utf8");

test("the migration history replaces the old owner index instead of retaining both indexes", () => {
  // Establish the input state from applied SQL, not only a Prisma schema snapshot.
  const businessIndexStatements = initial.split(";").filter(statement => /CREATE (?:UNIQUE )?INDEX .* ON "Business"/.test(statement));
  assert.equal(businessIndexStatements.length, 1);
  assert.match(businessIndexStatements[0], /CREATE INDEX "Business_ownerId_idx" ON "Business"\("ownerId"\)/);
  assert.doesNotMatch(authentication, /Business|ownerId/);
  // Exactly DROP old + CREATE unique means the old index cannot survive this history.
  assertBusinessOwnerIndexReplacement(replacement);
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  const business = schema.match(/model Business \{([\s\S]*?)\n\}/)![1];
  assert.match(business, /ownerId\s+String\s+@unique/);
  assert.doesNotMatch(business, /@@index/);
});

for (const [name, sql] of [
  ["omitted DROP", replacement.replace('DROP INDEX "Business_ownerId_idx";', "")],
  ["wrong DROP target", replacement.replace('DROP INDEX "Business_ownerId_idx"', 'DROP INDEX "Business_ownerId_key"')],
  ["non-unique replacement", replacement.replace("CREATE UNIQUE INDEX", "CREATE INDEX")],
  ["wrong indexed column", replacement.replace('("ownerId")', '("id")')],
  ["recreated redundant index", replacement + '\nCREATE INDEX "Business_ownerId_idx" ON "Business"("ownerId");'],
  ["removed unique index", replacement + '\nDROP INDEX "Business_ownerId_key";'],
]) {
  test("independent owner-index check rejects " + name, () => {
    // Fixture strings only; never mutate migrations or connect to PostgreSQL.
    assert.throws(() => assertBusinessOwnerIndexReplacement(sql), /must replace/);
  });
}
