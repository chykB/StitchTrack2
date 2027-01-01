-- CreateEnum
CREATE TYPE "AgreementChangeRequestState" AS ENUM ('OPEN', 'DECLINED', 'WITHDRAWN');

-- CreateTable
CREATE TABLE "AgreementChangeRequest" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "clothingItemId" TEXT NOT NULL,
    "effectiveAgreementVersionId" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "state" "AgreementChangeRequestState" NOT NULL DEFAULT 'OPEN',
    "submittedByUserId" TEXT NOT NULL,
    "clientRelationshipId" TEXT NOT NULL,
    "resolutionReason" TEXT,
    "resolvedByUserId" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "idempotencyKey" TEXT NOT NULL,
    "requestFingerprint" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgreementChangeRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgreementAmendment" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "clothingItemId" TEXT NOT NULL,
    "agreementVersionId" TEXT NOT NULL,
    "baseAgreementVersionId" TEXT NOT NULL,
    "changeRequestId" TEXT,
    "reason" TEXT NOT NULL,
    "recordedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgreementAmendment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AgreementChangeRequest_businessId_customerId_createdAt_idx" ON "AgreementChangeRequest"("businessId", "customerId", "createdAt");

-- CreateIndex
CREATE INDEX "AgreementChangeRequest_clothingItemId_state_idx" ON "AgreementChangeRequest"("clothingItemId", "state");

-- CreateIndex
CREATE INDEX "AgreementChangeRequest_effectiveAgreementVersionId_idx" ON "AgreementChangeRequest"("effectiveAgreementVersionId");

-- CreateIndex
CREATE INDEX "AgreementChangeRequest_submittedByUserId_idx" ON "AgreementChangeRequest"("submittedByUserId");

-- CreateIndex
CREATE INDEX "AgreementChangeRequest_clientRelationshipId_idx" ON "AgreementChangeRequest"("clientRelationshipId");

-- CreateIndex
CREATE INDEX "AgreementChangeRequest_resolvedByUserId_idx" ON "AgreementChangeRequest"("resolvedByUserId");

-- CreateIndex
CREATE UNIQUE INDEX "AgreementChangeRequest_clothingItemId_idempotencyKey_key" ON "AgreementChangeRequest"("clothingItemId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "AgreementChangeRequest_id_businessId_customerId_orderId_clo_key" ON "AgreementChangeRequest"("id", "businessId", "customerId", "orderId", "clothingItemId");

-- CreateIndex
CREATE UNIQUE INDEX "AgreementAmendment_agreementVersionId_key" ON "AgreementAmendment"("agreementVersionId");

-- CreateIndex
CREATE INDEX "AgreementAmendment_baseAgreementVersionId_idx" ON "AgreementAmendment"("baseAgreementVersionId");

-- CreateIndex
CREATE INDEX "AgreementAmendment_changeRequestId_idx" ON "AgreementAmendment"("changeRequestId");

-- CreateIndex
CREATE INDEX "AgreementAmendment_recordedByUserId_idx" ON "AgreementAmendment"("recordedByUserId");

-- CreateIndex
CREATE INDEX "AgreementAmendment_businessId_customerId_createdAt_idx" ON "AgreementAmendment"("businessId", "customerId", "createdAt");

-- CreateIndex
CREATE INDEX "AgreementAmendment_clothingItemId_baseAgreementVersionId_idx" ON "AgreementAmendment"("clothingItemId", "baseAgreementVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "AgreementAmendment_agreementVersionId_businessId_customerId_key" ON "AgreementAmendment"("agreementVersionId", "businessId", "customerId", "orderId", "clothingItemId");

-- AddForeignKey
ALTER TABLE "AgreementChangeRequest" ADD CONSTRAINT "AgreementChangeRequest_orderId_customerId_businessId_fkey" FOREIGN KEY ("orderId", "customerId", "businessId") REFERENCES "Order"("id", "customerId", "businessId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AgreementChangeRequest" ADD CONSTRAINT "AgreementChangeRequest_clothingItemId_orderId_fkey" FOREIGN KEY ("clothingItemId", "orderId") REFERENCES "ClothingItem"("id", "orderId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AgreementChangeRequest" ADD CONSTRAINT "AgreementChangeRequest_effectiveAgreementVersionId_busines_fkey" FOREIGN KEY ("effectiveAgreementVersionId", "businessId", "customerId", "orderId", "clothingItemId") REFERENCES "AgreementVersion"("id", "businessId", "customerId", "orderId", "clothingItemId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AgreementChangeRequest" ADD CONSTRAINT "AgreementChangeRequest_submittedByUserId_fkey" FOREIGN KEY ("submittedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AgreementChangeRequest" ADD CONSTRAINT "AgreementChangeRequest_clientRelationshipId_businessId_cus_fkey" FOREIGN KEY ("clientRelationshipId", "businessId", "customerId", "submittedByUserId") REFERENCES "ClientRelationship"("id", "businessId", "customerId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AgreementChangeRequest" ADD CONSTRAINT "AgreementChangeRequest_resolvedByUserId_fkey" FOREIGN KEY ("resolvedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AgreementAmendment" ADD CONSTRAINT "AgreementAmendment_agreementVersionId_businessId_customerI_fkey" FOREIGN KEY ("agreementVersionId", "businessId", "customerId", "orderId", "clothingItemId") REFERENCES "AgreementVersion"("id", "businessId", "customerId", "orderId", "clothingItemId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AgreementAmendment" ADD CONSTRAINT "AgreementAmendment_baseAgreementVersionId_businessId_custo_fkey" FOREIGN KEY ("baseAgreementVersionId", "businessId", "customerId", "orderId", "clothingItemId") REFERENCES "AgreementVersion"("id", "businessId", "customerId", "orderId", "clothingItemId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AgreementAmendment" ADD CONSTRAINT "AgreementAmendment_changeRequestId_businessId_customerId_o_fkey" FOREIGN KEY ("changeRequestId", "businessId", "customerId", "orderId", "clothingItemId") REFERENCES "AgreementChangeRequest"("id", "businessId", "customerId", "orderId", "clothingItemId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AgreementAmendment" ADD CONSTRAINT "AgreementAmendment_recordedByUserId_fkey" FOREIGN KEY ("recordedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Task 13 custom integrity constraints.
-- Prisma cannot express CHECK constraints in the schema;
-- these statements are kept in the additive migration and verified independently.
ALTER TABLE "AgreementChangeRequest" ADD CONSTRAINT "AgreementChangeRequest_message_check" CHECK (
    "message" ~ '[^[:space:]]' AND char_length("message") <= 500
  );
ALTER TABLE "AgreementChangeRequest" ADD CONSTRAINT "AgreementChangeRequest_resolution_state_check" CHECK (
    ("state" = 'OPEN' AND "resolvedByUserId" IS NULL AND "resolvedAt" IS NULL AND "resolutionReason" IS NULL)
    OR ("state" = 'DECLINED' AND "resolvedByUserId" IS NOT NULL AND "resolvedAt" IS NOT NULL)
    OR ("state" = 'WITHDRAWN' AND "resolvedByUserId" IS NOT NULL AND "resolvedAt" IS NOT NULL AND "resolutionReason" IS NULL)
  );
ALTER TABLE "AgreementChangeRequest" ADD CONSTRAINT "AgreementChangeRequest_resolution_reason_check" CHECK (
    "resolutionReason" IS NULL
    OR ("resolutionReason" ~ '[^[:space:]]' AND char_length("resolutionReason") <= 500)
  );
ALTER TABLE "AgreementAmendment" ADD CONSTRAINT "AgreementAmendment_reason_check" CHECK (
    "reason" ~ '[^[:space:]]' AND char_length("reason") <= 500
  );
ALTER TABLE "AgreementAmendment" ADD CONSTRAINT "AgreementAmendment_versions_differ_check" CHECK (
    "agreementVersionId" <> "baseAgreementVersionId"
  );
