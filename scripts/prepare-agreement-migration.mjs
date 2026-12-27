import { mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const output = "prisma/migrations/20261222000000_agreement_versions/migration.sql";
const result = spawnSync(process.execPath, [
  "node_modules/prisma/build/index.js",
  "migrate",
  "diff",
  "--from-schema",
  "prisma/baselines/task10.prisma",
  "--to-schema",
  "prisma/schema.prisma",
  "--script",
], { encoding: "utf8" });
if (
  result.error ||
  result.status !== 0 ||
  !result.stdout.includes('CREATE TABLE "AgreementVersion"') ||
  !result.stdout.includes('CREATE TABLE "AgreementVersionImage"')
) {
  console.error("Could not prepare the agreement migration. Run npm run db:validate first.");
  process.exit(1);
}

// Prisma cannot express partial unique indexes or CHECK constraints in the
// schema. Keep this list in sync with scripts/check-agreement-migration.mjs
// and the offline migration test.
const custom = [
  "-- Task 11 custom integrity constraints.",
  "-- Prisma cannot express partial unique indexes or CHECK constraints in the schema;",
  "-- these statements are kept in the additive migration and verified independently.",
  `CREATE UNIQUE INDEX "AgreementVersion_one_submitted_per_item_key" ON "AgreementVersion"("clothingItemId") WHERE "state" = 'SUBMITTED';`,
  `ALTER TABLE "AgreementVersion" ADD CONSTRAINT "AgreementVersion_version_check" CHECK ("version" >= 1);`,
  `ALTER TABLE "AgreementVersion" ADD CONSTRAINT "AgreementVersion_price_check" CHECK ("price" > 0 AND "price" NOT IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric));`,
  `ALTER TABLE "AgreementVersion" ADD CONSTRAINT "AgreementVersion_description_check" CHECK (char_length(btrim("description")) > 0);`,
  `ALTER TABLE "AgreementVersion" ADD CONSTRAINT "AgreementVersion_source_revision_check" CHECK ("sourceRevision" >= 0);`,
  `ALTER TABLE "AgreementVersion" ADD CONSTRAINT "AgreementVersion_idempotency_key_check" CHECK (char_length(btrim("idempotencyKey")) > 0);`,
  `ALTER TABLE "AgreementVersion" ADD CONSTRAINT "AgreementVersion_request_fingerprint_check" CHECK ("requestFingerprint" ~ '^[0-9a-f]{64}$');`,
];

mkdirSync("prisma/migrations/20261222000000_agreement_versions", { recursive: true });
writeFileSync(output, result.stdout.replaceAll("\r\n", "\n").trimEnd() + "\n\n" + custom.join("\n") + "\n");
console.log("Prepared additive agreement migration at " + output + " (no database connection).");
