import { mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const output = "prisma/migrations/20261215000000_client_access/migration.sql";
const result = spawnSync(process.execPath, [
  "node_modules/prisma/build/index.js",
  "migrate",
  "diff",
  "--from-schema",
  "prisma/baselines/task09.prisma",
  "--to-schema",
  "prisma/schema.prisma",
  "--script",
], { encoding: "utf8" });
if (
  result.error ||
  result.status !== 0 ||
  !result.stdout.includes('CREATE TABLE "TailorEnrollment"') ||
  !result.stdout.includes('CREATE TABLE "VerifiedEmail"') ||
  !result.stdout.includes('CREATE TABLE "ClientInvitation"') ||
  !result.stdout.includes('CREATE TABLE "ClientChallenge"') ||
  !result.stdout.includes('CREATE TABLE "ClientRelationship"') ||
  !result.stdout.includes('CREATE TABLE "ClientTermsAcceptance"')
) {
  console.error("Could not prepare the client-access migration. Run npm run db:validate first.");
  process.exit(1);
}

// Prisma cannot express partial unique indexes, CHECK constraints, backfills,
// or session invalidation. Keep this list in sync with
// scripts/check-client-access-migration.mjs and the offline migration test.
const custom = [
  "-- Task 10 custom integrity constraints, data migrations and session invalidation.",
  "-- Prisma cannot express these statements; they are verified independently.",
  `CREATE UNIQUE INDEX "ClientInvitation_one_pending_per_customer_key" ON "ClientInvitation"("customerId") WHERE "state" = 'PENDING';`,
  `CREATE UNIQUE INDEX "ClientRelationship_one_active_per_customer_key" ON "ClientRelationship"("customerId") WHERE "state" = 'ACTIVE';`,
  `CREATE UNIQUE INDEX "ClientChallenge_one_pending_per_email_key" ON "ClientChallenge"("email") WHERE "state" = 'PENDING';`,
  `ALTER TABLE "VerifiedEmail" ADD CONSTRAINT "VerifiedEmail_email_normalized_check" CHECK ("email" = lower("email"));`,
  `ALTER TABLE "ClientInvitation" ADD CONSTRAINT "ClientInvitation_email_normalized_check" CHECK ("email" = lower("email"));`,
  `ALTER TABLE "ClientChallenge" ADD CONSTRAINT "ClientChallenge_email_normalized_check" CHECK ("email" = lower("email"));`,
  `ALTER TABLE "ClientRelationship" ADD CONSTRAINT "ClientRelationship_email_normalized_check" CHECK ("email" = lower("email"));`,
  `ALTER TABLE "ClientInvitation" ADD CONSTRAINT "ClientInvitation_expiry_check" CHECK ("expiresAt" = "createdAt" + INTERVAL '72 hours');`,
  `ALTER TABLE "ClientInvitation" ADD CONSTRAINT "ClientInvitation_token_hash_check" CHECK ("tokenHash" ~ '^[0-9a-f]{64}$');`,
  `ALTER TABLE "ClientInvitation" ADD CONSTRAINT "ClientInvitation_state_timestamps_check" CHECK (
    ("state" = 'PENDING'
      AND "acceptedAt" IS NULL AND "acceptedByUserId" IS NULL AND "acceptedEmailId" IS NULL
      AND "cancelledAt" IS NULL)
    OR ("state" = 'ACCEPTED'
      AND "acceptedAt" IS NOT NULL AND "acceptedByUserId" IS NOT NULL AND "acceptedEmailId" IS NOT NULL
      AND "cancelledAt" IS NULL
      AND "acceptedAt" >= "createdAt" AND "acceptedAt" < "expiresAt")
    OR ("state" = 'CANCELLED'
      AND "cancelledAt" IS NOT NULL AND "acceptedAt" IS NULL
      AND "acceptedByUserId" IS NULL AND "acceptedEmailId" IS NULL
      AND "cancelledAt" >= "createdAt")
  );`,
  `ALTER TABLE "ClientInvitation" ADD CONSTRAINT "ClientInvitation_delivery_timestamps_check" CHECK (
    ("deliveryState" = 'PENDING'
      AND "deliveryAttemptedAt" IS NULL AND "smtpAcceptedAt" IS NULL)
    OR ("deliveryState" = 'SENT'
      AND "deliveryAttemptedAt" IS NOT NULL AND "smtpAcceptedAt" IS NOT NULL
      AND "deliveryAttemptedAt" >= "createdAt" AND "smtpAcceptedAt" >= "deliveryAttemptedAt")
    OR ("deliveryState" = 'FAILED'
      AND "deliveryAttemptedAt" IS NOT NULL AND "smtpAcceptedAt" IS NULL
      AND "deliveryAttemptedAt" >= "createdAt")
    OR ("deliveryState" = 'UNCERTAIN'
      AND "deliveryAttemptedAt" IS NOT NULL AND "smtpAcceptedAt" IS NULL
      AND "deliveryAttemptedAt" >= "createdAt")
  );`,
  `ALTER TABLE "ClientChallenge" ADD CONSTRAINT "ClientChallenge_expiry_check" CHECK ("expiresAt" = "createdAt" + INTERVAL '5 minutes');`,
  `ALTER TABLE "ClientChallenge" ADD CONSTRAINT "ClientChallenge_attempts_check" CHECK ("attempts" BETWEEN 0 AND 3);`,
  `ALTER TABLE "ClientChallenge" ADD CONSTRAINT "ClientChallenge_code_hash_check" CHECK ("codeHash" ~ '^[0-9a-f]{64}$');`,
  `ALTER TABLE "ClientChallenge" ADD CONSTRAINT "ClientChallenge_purpose_binding_check" CHECK (
    ("purpose" = 'INVITATION' AND "invitationId" IS NOT NULL AND "verifiedEmailId" IS NULL AND "userId" IS NULL)
    OR ("purpose" = 'RETURNING_LOGIN' AND "invitationId" IS NULL AND "verifiedEmailId" IS NOT NULL AND "userId" IS NOT NULL)
  );`,
  `ALTER TABLE "ClientChallenge" ADD CONSTRAINT "ClientChallenge_state_timestamps_check" CHECK (
    ("state" = 'PENDING' AND "consumedAt" IS NULL AND "supersededAt" IS NULL)
    OR ("state" = 'CONSUMED'
      AND "consumedAt" IS NOT NULL AND "supersededAt" IS NULL AND "attempts" < 3
      AND "consumedAt" >= "createdAt" AND "consumedAt" < "expiresAt")
    OR ("state" = 'SUPERSEDED'
      AND "supersededAt" IS NOT NULL AND "consumedAt" IS NULL
      AND "supersededAt" >= "createdAt")
  );`,
  `ALTER TABLE "ClientRelationship" ADD CONSTRAINT "ClientRelationship_state_timestamps_check" CHECK (
    ("state" = 'ACTIVE' AND "revokedAt" IS NULL AND "authorizedAt" >= "createdAt")
    OR ("state" = 'REVOKED' AND "revokedAt" IS NOT NULL
      AND "authorizedAt" >= "createdAt" AND "revokedAt" >= "authorizedAt")
  );`,
  `INSERT INTO "TailorEnrollment" ("id", "userId", "enrolledAt")
SELECT 'tailor_enrollment_' || u."id", u."id", u."termsAcceptedAt"
FROM "User" u
WHERE u."termsVersion" IS NOT NULL
  AND u."termsAcceptedAt" IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM "Account" a
    WHERE a."userId" = u."id"
      AND a."providerId" = 'credential'
      AND a."password" IS NOT NULL
      AND btrim(a."password") <> ''
  );`,
  `UPDATE "Session"
SET "expiresAt" = LEAST("expiresAt", CURRENT_TIMESTAMP),
    "updatedAt" = CURRENT_TIMESTAMP,
    "capability" = 'NONE';`,
];

mkdirSync("prisma/migrations/20261215000000_client_access", { recursive: true });
writeFileSync(output, result.stdout.replaceAll("\r\n", "\n").trimEnd() + "\n\n" + custom.join("\n") + "\n");
console.log("Prepared additive client-access migration at " + output + " (no database connection).");
