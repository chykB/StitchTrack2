import { mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const output = "prisma/migrations/20261230000000_agreement_amendments/migration.sql";
const result = spawnSync(process.execPath, [
  "node_modules/prisma/build/index.js",
  "migrate",
  "diff",
  "--from-schema",
  "prisma/baselines/task12.prisma",
  "--to-schema",
  "prisma/schema.prisma",
  "--script",
], { encoding: "utf8" });
if (
  result.error ||
  result.status !== 0 ||
  !result.stdout.includes('CREATE TABLE "AgreementChangeRequest"') ||
  !result.stdout.includes('CREATE TABLE "AgreementAmendment"') ||
  !result.stdout.includes('CREATE TYPE "AgreementChangeRequestState"')
) {
  console.error("Could not prepare the agreement-amendments migration. Run npm run db:validate first.");
  process.exit(1);
}

// Prisma cannot express CHECK constraints in the schema. Keep this list in sync
// with scripts/check-agreement-amendments-migration.mjs, the offline migration
// test, and docs/task13-agreement-amendments.md. No existing enum or table is
// altered by this additive migration.
const custom = [
  "-- Task 13 custom integrity constraints.",
  "-- Prisma cannot express CHECK constraints in the schema;",
  "-- these statements are kept in the additive migration and verified independently.",
  `ALTER TABLE "AgreementChangeRequest" ADD CONSTRAINT "AgreementChangeRequest_message_check" CHECK (
    "message" ~ '[^[:space:]]' AND char_length("message") <= 500
  );`,
  `ALTER TABLE "AgreementChangeRequest" ADD CONSTRAINT "AgreementChangeRequest_resolution_state_check" CHECK (
    ("state" = 'OPEN' AND "resolvedByUserId" IS NULL AND "resolvedAt" IS NULL AND "resolutionReason" IS NULL)
    OR ("state" = 'DECLINED' AND "resolvedByUserId" IS NOT NULL AND "resolvedAt" IS NOT NULL)
    OR ("state" = 'WITHDRAWN' AND "resolvedByUserId" IS NOT NULL AND "resolvedAt" IS NOT NULL AND "resolutionReason" IS NULL)
  );`,
  `ALTER TABLE "AgreementChangeRequest" ADD CONSTRAINT "AgreementChangeRequest_resolution_reason_check" CHECK (
    "resolutionReason" IS NULL
    OR ("resolutionReason" ~ '[^[:space:]]' AND char_length("resolutionReason") <= 500)
  );`,
  `ALTER TABLE "AgreementAmendment" ADD CONSTRAINT "AgreementAmendment_reason_check" CHECK (
    "reason" ~ '[^[:space:]]' AND char_length("reason") <= 500
  );`,
  `ALTER TABLE "AgreementAmendment" ADD CONSTRAINT "AgreementAmendment_versions_differ_check" CHECK (
    "agreementVersionId" <> "baseAgreementVersionId"
  );`,
];

mkdirSync("prisma/migrations/20261230000000_agreement_amendments", { recursive: true });
writeFileSync(output, result.stdout.replaceAll("\r\n", "\n").trimEnd() + "\n\n" + custom.join("\n") + "\n");
console.log("Prepared additive agreement-amendments migration at " + output + " (no database connection).");
