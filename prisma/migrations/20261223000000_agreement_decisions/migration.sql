-- CreateEnum
CREATE TYPE "AgreementDecisionOutcome" AS ENUM ('APPROVED', 'REJECTED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "AgreementDecisionActorType" AS ENUM ('CLIENT', 'TAILOR');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AgreementVersionState" ADD VALUE 'APPROVED';
ALTER TYPE "AgreementVersionState" ADD VALUE 'REJECTED';
ALTER TYPE "AgreementVersionState" ADD VALUE 'WITHDRAWN';

-- AlterTable
ALTER TABLE "ClothingItem" ADD COLUMN     "effectiveAgreementVersionId" TEXT;

-- CreateTable
CREATE TABLE "AgreementDecision" (
    "id" TEXT NOT NULL,
    "agreementVersionId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "clothingItemId" TEXT NOT NULL,
    "outcome" "AgreementDecisionOutcome" NOT NULL,
    "actorType" "AgreementDecisionActorType" NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "clientRelationshipId" TEXT,
    "reason" TEXT,
    "decidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgreementDecision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AgreementDecision_agreementVersionId_key" ON "AgreementDecision"("agreementVersionId");

-- CreateIndex
CREATE INDEX "AgreementDecision_businessId_customerId_decidedAt_idx" ON "AgreementDecision"("businessId", "customerId", "decidedAt");

-- CreateIndex
CREATE INDEX "AgreementDecision_actorUserId_idx" ON "AgreementDecision"("actorUserId");

-- CreateIndex
CREATE INDEX "AgreementDecision_clientRelationshipId_idx" ON "AgreementDecision"("clientRelationshipId");

-- CreateIndex
CREATE UNIQUE INDEX "AgreementDecision_agreementVersionId_businessId_customerId__key" ON "AgreementDecision"("agreementVersionId", "businessId", "customerId", "orderId", "clothingItemId");

-- CreateIndex
CREATE INDEX "ClothingItem_effectiveAgreementVersionId_idx" ON "ClothingItem"("effectiveAgreementVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientRelationship_id_businessId_customerId_userId_key" ON "ClientRelationship"("id", "businessId", "customerId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "AgreementVersion_id_businessId_customerId_orderId_clothingI_key" ON "AgreementVersion"("id", "businessId", "customerId", "orderId", "clothingItemId");

-- CreateIndex
CREATE UNIQUE INDEX "AgreementVersion_id_clothingItemId_orderId_customerId_key" ON "AgreementVersion"("id", "clothingItemId", "orderId", "customerId");

-- AddForeignKey
ALTER TABLE "ClothingItem" ADD CONSTRAINT "ClothingItem_effectiveAgreementVersionId_id_orderId_custom_fkey" FOREIGN KEY ("effectiveAgreementVersionId", "id", "orderId", "customerId") REFERENCES "AgreementVersion"("id", "clothingItemId", "orderId", "customerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AgreementDecision" ADD CONSTRAINT "AgreementDecision_agreementVersionId_businessId_customerId_fkey" FOREIGN KEY ("agreementVersionId", "businessId", "customerId", "orderId", "clothingItemId") REFERENCES "AgreementVersion"("id", "businessId", "customerId", "orderId", "clothingItemId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AgreementDecision" ADD CONSTRAINT "AgreementDecision_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AgreementDecision" ADD CONSTRAINT "AgreementDecision_clientRelationshipId_businessId_customer_fkey" FOREIGN KEY ("clientRelationshipId", "businessId", "customerId", "actorUserId") REFERENCES "ClientRelationship"("id", "businessId", "customerId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Task 12 custom integrity constraints.
-- Prisma cannot express CHECK constraints in the schema;
-- these statements are kept in the additive migration and verified independently.
ALTER TABLE "AgreementDecision" ADD CONSTRAINT "AgreementDecision_actor_outcome_relationship_check" CHECK (
    ("outcome" IN ('APPROVED', 'REJECTED') AND "actorType" = 'CLIENT' AND "clientRelationshipId" IS NOT NULL)
    OR ("outcome" = 'WITHDRAWN' AND "actorType" = 'TAILOR' AND "clientRelationshipId" IS NULL)
  );
ALTER TABLE "AgreementDecision" ADD CONSTRAINT "AgreementDecision_reason_check" CHECK (
    ("reason" IS NULL OR ("reason" ~ '[^[:space:]]' AND char_length("reason") <= 500))
    AND (
      ("outcome" = 'APPROVED' AND "reason" IS NULL)
      OR "outcome" = 'REJECTED'
      OR ("outcome" = 'WITHDRAWN' AND "reason" IS NOT NULL)
    )
  );
