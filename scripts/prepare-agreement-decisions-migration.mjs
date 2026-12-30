import { mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const output = "prisma/migrations/20261223000000_agreement_decisions/migration.sql";
const result = spawnSync(process.execPath, [
  "node_modules/prisma/build/index.js",
  "migrate",
  "diff",
  "--from-schema",
  "prisma/baselines/task11.prisma",
  "--to-schema",
  "prisma/schema.prisma",
  "--script",
], { encoding: "utf8" });
if (
  result.error ||
  result.status !== 0 ||
  !result.stdout.includes('CREATE TABLE "AgreementDecision"') ||
  !result.stdout.includes('ADD COLUMN     "effectiveAgreementVersionId"')
) {
  console.error("Could not prepare the agreement-decisions migration. Run npm run db:validate first.");
  process.exit(1);
}

// Prisma cannot express CHECK constraints in the schema. Keep this list in sync
// with scripts/check-agreement-decisions-migration.mjs and the offline migration
// test. The enum additions remain standalone ALTER TYPE statements and no later
// statement uses the new AgreementVersionState values as enum labels, so the
// PostgreSQL rule against using a new enum value before transaction commit is
// respected.
const custom = [
  "-- Task 12 custom integrity constraints.",
  "-- Prisma cannot express CHECK constraints in the schema;",
  "-- these statements are kept in the additive migration and verified independently.",
  `ALTER TABLE "AgreementDecision" ADD CONSTRAINT "AgreementDecision_actor_outcome_relationship_check" CHECK (
    ("outcome" IN ('APPROVED', 'REJECTED') AND "actorType" = 'CLIENT' AND "clientRelationshipId" IS NOT NULL)
    OR ("outcome" = 'WITHDRAWN' AND "actorType" = 'TAILOR' AND "clientRelationshipId" IS NULL)
  );`,
  `ALTER TABLE "AgreementDecision" ADD CONSTRAINT "AgreementDecision_reason_check" CHECK (
    ("reason" IS NULL OR ("reason" ~ '[^[:space:]]' AND char_length("reason") <= 500))
    AND (
      ("outcome" = 'APPROVED' AND "reason" IS NULL)
      OR "outcome" = 'REJECTED'
      OR ("outcome" = 'WITHDRAWN' AND "reason" IS NOT NULL)
    )
  );`,
];

mkdirSync("prisma/migrations/20261223000000_agreement_decisions", { recursive: true });
writeFileSync(output, result.stdout.replaceAll("\r\n", "\n").trimEnd() + "\n\n" + custom.join("\n") + "\n");
console.log("Prepared additive agreement-decisions migration at " + output + " (no database connection).");
