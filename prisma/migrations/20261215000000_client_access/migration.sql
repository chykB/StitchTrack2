-- CreateEnum
CREATE TYPE "SessionCapability" AS ENUM ('NONE', 'TAILOR', 'CLIENT');

-- CreateEnum
CREATE TYPE "InvitationState" AS ENUM ('PENDING', 'ACCEPTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "InvitationDeliveryState" AS ENUM ('PENDING', 'SENT', 'FAILED', 'UNCERTAIN');

-- CreateEnum
CREATE TYPE "ClientChallengePurpose" AS ENUM ('INVITATION', 'RETURNING_LOGIN');

-- CreateEnum
CREATE TYPE "ClientChallengeState" AS ENUM ('PENDING', 'CONSUMED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "ClientRelationshipState" AS ENUM ('ACTIVE', 'REVOKED');

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "capability" "SessionCapability" NOT NULL DEFAULT 'NONE';

-- CreateTable
CREATE TABLE "TailorEnrollment" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "enrolledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TailorEnrollment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VerifiedEmail" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VerifiedEmail_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientInvitation" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "state" "InvitationState" NOT NULL DEFAULT 'PENDING',
    "deliveryState" "InvitationDeliveryState" NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "deliveryAttemptedAt" TIMESTAMP(3),
    "smtpAcceptedAt" TIMESTAMP(3),
    "acceptedAt" TIMESTAMP(3),
    "acceptedByUserId" TEXT,
    "acceptedEmailId" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientChallenge" (
    "id" TEXT NOT NULL,
    "purpose" "ClientChallengePurpose" NOT NULL,
    "state" "ClientChallengeState" NOT NULL DEFAULT 'PENDING',
    "invitationId" TEXT,
    "userId" TEXT,
    "verifiedEmailId" TEXT,
    "email" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "supersededAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientChallenge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientRelationship" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "invitationId" TEXT NOT NULL,
    "verifiedEmailId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "state" "ClientRelationshipState" NOT NULL DEFAULT 'ACTIVE',
    "authorizedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientRelationship_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientTermsAcceptance" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "termsVersion" TEXT NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientTermsAcceptance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TailorEnrollment_userId_key" ON "TailorEnrollment"("userId");

-- CreateIndex
CREATE INDEX "VerifiedEmail_email_idx" ON "VerifiedEmail"("email");

-- CreateIndex
CREATE UNIQUE INDEX "VerifiedEmail_id_userId_email_key" ON "VerifiedEmail"("id", "userId", "email");

-- CreateIndex
CREATE UNIQUE INDEX "VerifiedEmail_userId_email_key" ON "VerifiedEmail"("userId", "email");

-- CreateIndex
CREATE UNIQUE INDEX "ClientInvitation_tokenHash_key" ON "ClientInvitation"("tokenHash");

-- CreateIndex
CREATE INDEX "ClientInvitation_businessId_customerId_idx" ON "ClientInvitation"("businessId", "customerId");

-- CreateIndex
CREATE INDEX "ClientInvitation_state_expiresAt_idx" ON "ClientInvitation"("state", "expiresAt");

-- CreateIndex
CREATE INDEX "ClientInvitation_acceptedEmailId_idx" ON "ClientInvitation"("acceptedEmailId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientInvitation_id_email_key" ON "ClientInvitation"("id", "email");

-- CreateIndex
CREATE UNIQUE INDEX "ClientInvitation_id_businessId_customerId_email_acceptedByU_key" ON "ClientInvitation"("id", "businessId", "customerId", "email", "acceptedByUserId");

-- CreateIndex
CREATE INDEX "ClientChallenge_state_expiresAt_idx" ON "ClientChallenge"("state", "expiresAt");

-- CreateIndex
CREATE INDEX "ClientChallenge_userId_idx" ON "ClientChallenge"("userId");

-- CreateIndex
CREATE INDEX "ClientChallenge_invitationId_idx" ON "ClientChallenge"("invitationId");

-- CreateIndex
CREATE INDEX "ClientChallenge_verifiedEmailId_idx" ON "ClientChallenge"("verifiedEmailId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientRelationship_invitationId_key" ON "ClientRelationship"("invitationId");

-- CreateIndex
CREATE INDEX "ClientRelationship_userId_state_idx" ON "ClientRelationship"("userId", "state");

-- CreateIndex
CREATE INDEX "ClientRelationship_businessId_state_idx" ON "ClientRelationship"("businessId", "state");

-- CreateIndex
CREATE INDEX "ClientRelationship_verifiedEmailId_idx" ON "ClientRelationship"("verifiedEmailId");

-- CreateIndex
CREATE INDEX "ClientTermsAcceptance_userId_acceptedAt_idx" ON "ClientTermsAcceptance"("userId", "acceptedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ClientTermsAcceptance_userId_termsVersion_key" ON "ClientTermsAcceptance"("userId", "termsVersion");

-- AddForeignKey
ALTER TABLE "TailorEnrollment" ADD CONSTRAINT "TailorEnrollment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "VerifiedEmail" ADD CONSTRAINT "VerifiedEmail_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClientInvitation" ADD CONSTRAINT "ClientInvitation_customerId_businessId_fkey" FOREIGN KEY ("customerId", "businessId") REFERENCES "Customer"("id", "businessId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClientInvitation" ADD CONSTRAINT "ClientInvitation_acceptedByUserId_fkey" FOREIGN KEY ("acceptedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClientInvitation" ADD CONSTRAINT "ClientInvitation_acceptedEmailId_acceptedByUserId_email_fkey" FOREIGN KEY ("acceptedEmailId", "acceptedByUserId", "email") REFERENCES "VerifiedEmail"("id", "userId", "email") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClientChallenge" ADD CONSTRAINT "ClientChallenge_invitationId_email_fkey" FOREIGN KEY ("invitationId", "email") REFERENCES "ClientInvitation"("id", "email") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClientChallenge" ADD CONSTRAINT "ClientChallenge_verifiedEmailId_userId_email_fkey" FOREIGN KEY ("verifiedEmailId", "userId", "email") REFERENCES "VerifiedEmail"("id", "userId", "email") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClientRelationship" ADD CONSTRAINT "ClientRelationship_customerId_businessId_fkey" FOREIGN KEY ("customerId", "businessId") REFERENCES "Customer"("id", "businessId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClientRelationship" ADD CONSTRAINT "ClientRelationship_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClientRelationship" ADD CONSTRAINT "ClientRelationship_invitationId_businessId_customerId_emai_fkey" FOREIGN KEY ("invitationId", "businessId", "customerId", "email", "userId") REFERENCES "ClientInvitation"("id", "businessId", "customerId", "email", "acceptedByUserId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClientRelationship" ADD CONSTRAINT "ClientRelationship_verifiedEmailId_userId_email_fkey" FOREIGN KEY ("verifiedEmailId", "userId", "email") REFERENCES "VerifiedEmail"("id", "userId", "email") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClientTermsAcceptance" ADD CONSTRAINT "ClientTermsAcceptance_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Task 10 custom integrity constraints, data migrations and session invalidation.
-- Prisma cannot express these statements; they are verified independently.
CREATE UNIQUE INDEX "ClientInvitation_one_pending_per_customer_key" ON "ClientInvitation"("customerId") WHERE "state" = 'PENDING';
CREATE UNIQUE INDEX "ClientRelationship_one_active_per_customer_key" ON "ClientRelationship"("customerId") WHERE "state" = 'ACTIVE';
CREATE UNIQUE INDEX "ClientChallenge_one_pending_per_email_key" ON "ClientChallenge"("email") WHERE "state" = 'PENDING';
ALTER TABLE "VerifiedEmail" ADD CONSTRAINT "VerifiedEmail_email_normalized_check" CHECK ("email" = lower("email"));
ALTER TABLE "ClientInvitation" ADD CONSTRAINT "ClientInvitation_email_normalized_check" CHECK ("email" = lower("email"));
ALTER TABLE "ClientChallenge" ADD CONSTRAINT "ClientChallenge_email_normalized_check" CHECK ("email" = lower("email"));
ALTER TABLE "ClientRelationship" ADD CONSTRAINT "ClientRelationship_email_normalized_check" CHECK ("email" = lower("email"));
ALTER TABLE "ClientInvitation" ADD CONSTRAINT "ClientInvitation_expiry_check" CHECK ("expiresAt" = "createdAt" + INTERVAL '72 hours');
ALTER TABLE "ClientInvitation" ADD CONSTRAINT "ClientInvitation_token_hash_check" CHECK ("tokenHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "ClientInvitation" ADD CONSTRAINT "ClientInvitation_state_timestamps_check" CHECK (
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
  );
ALTER TABLE "ClientInvitation" ADD CONSTRAINT "ClientInvitation_delivery_timestamps_check" CHECK (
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
  );
ALTER TABLE "ClientChallenge" ADD CONSTRAINT "ClientChallenge_expiry_check" CHECK ("expiresAt" = "createdAt" + INTERVAL '5 minutes');
ALTER TABLE "ClientChallenge" ADD CONSTRAINT "ClientChallenge_attempts_check" CHECK ("attempts" BETWEEN 0 AND 3);
ALTER TABLE "ClientChallenge" ADD CONSTRAINT "ClientChallenge_code_hash_check" CHECK ("codeHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "ClientChallenge" ADD CONSTRAINT "ClientChallenge_purpose_binding_check" CHECK (
    ("purpose" = 'INVITATION' AND "invitationId" IS NOT NULL AND "verifiedEmailId" IS NULL AND "userId" IS NULL)
    OR ("purpose" = 'RETURNING_LOGIN' AND "invitationId" IS NULL AND "verifiedEmailId" IS NOT NULL AND "userId" IS NOT NULL)
  );
ALTER TABLE "ClientChallenge" ADD CONSTRAINT "ClientChallenge_state_timestamps_check" CHECK (
    ("state" = 'PENDING' AND "consumedAt" IS NULL AND "supersededAt" IS NULL)
    OR ("state" = 'CONSUMED'
      AND "consumedAt" IS NOT NULL AND "supersededAt" IS NULL AND "attempts" < 3
      AND "consumedAt" >= "createdAt" AND "consumedAt" < "expiresAt")
    OR ("state" = 'SUPERSEDED'
      AND "supersededAt" IS NOT NULL AND "consumedAt" IS NULL
      AND "supersededAt" >= "createdAt")
  );
ALTER TABLE "ClientRelationship" ADD CONSTRAINT "ClientRelationship_state_timestamps_check" CHECK (
    ("state" = 'ACTIVE' AND "revokedAt" IS NULL AND "authorizedAt" >= "createdAt")
    OR ("state" = 'REVOKED' AND "revokedAt" IS NOT NULL
      AND "authorizedAt" >= "createdAt" AND "revokedAt" >= "authorizedAt")
  );
INSERT INTO "TailorEnrollment" ("id", "userId", "enrolledAt")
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
  );
UPDATE "Session"
SET "expiresAt" = LEAST("expiresAt", CURRENT_TIMESTAMP),
    "updatedAt" = CURRENT_TIMESTAMP,
    "capability" = 'NONE';
