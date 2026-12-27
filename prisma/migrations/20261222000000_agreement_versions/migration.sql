-- CreateEnum
CREATE TYPE "AgreementVersionState" AS ENUM ('SUBMITTED');

-- CreateTable
CREATE TABLE "AgreementVersion" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "clothingItemId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "state" "AgreementVersionState" NOT NULL DEFAULT 'SUBMITTED',
    "description" TEXT NOT NULL,
    "notes" TEXT,
    "fabricNotes" TEXT,
    "styleNotes" TEXT,
    "price" DECIMAL(12,2) NOT NULL,
    "deliveryDate" DATE NOT NULL,
    "measurementVersionId" TEXT NOT NULL,
    "sourceRevision" INTEGER NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "requestFingerprint" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgreementVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgreementVersionImage" (
    "id" TEXT NOT NULL,
    "agreementVersionId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "clothingItemId" TEXT NOT NULL,
    "kind" "ImageKind" NOT NULL,
    "assetId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgreementVersionImage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AgreementVersion_orderId_customerId_idx" ON "AgreementVersion"("orderId", "customerId");

-- CreateIndex
CREATE INDEX "AgreementVersion_businessId_customerId_submittedAt_idx" ON "AgreementVersion"("businessId", "customerId", "submittedAt");

-- CreateIndex
CREATE INDEX "AgreementVersion_measurementVersionId_customerId_idx" ON "AgreementVersion"("measurementVersionId", "customerId");

-- CreateIndex
CREATE UNIQUE INDEX "AgreementVersion_clothingItemId_version_key" ON "AgreementVersion"("clothingItemId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "AgreementVersion_clothingItemId_idempotencyKey_key" ON "AgreementVersion"("clothingItemId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "AgreementVersion_id_clothingItemId_orderId_businessId_key" ON "AgreementVersion"("id", "clothingItemId", "orderId", "businessId");

-- CreateIndex
CREATE INDEX "AgreementVersionImage_assetId_idx" ON "AgreementVersionImage"("assetId");

-- CreateIndex
CREATE INDEX "AgreementVersionImage_businessId_orderId_clothingItemId_idx" ON "AgreementVersionImage"("businessId", "orderId", "clothingItemId");

-- CreateIndex
CREATE UNIQUE INDEX "AgreementVersionImage_agreementVersionId_kind_key" ON "AgreementVersionImage"("agreementVersionId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "Order_id_customerId_businessId_key" ON "Order"("id", "customerId", "businessId");

-- AddForeignKey
ALTER TABLE "AgreementVersion" ADD CONSTRAINT "AgreementVersion_orderId_customerId_businessId_fkey" FOREIGN KEY ("orderId", "customerId", "businessId") REFERENCES "Order"("id", "customerId", "businessId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AgreementVersion" ADD CONSTRAINT "AgreementVersion_clothingItemId_orderId_fkey" FOREIGN KEY ("clothingItemId", "orderId") REFERENCES "ClothingItem"("id", "orderId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AgreementVersion" ADD CONSTRAINT "AgreementVersion_measurementVersionId_customerId_fkey" FOREIGN KEY ("measurementVersionId", "customerId") REFERENCES "MeasurementVersion"("id", "customerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AgreementVersionImage" ADD CONSTRAINT "AgreementVersionImage_agreementVersionId_clothingItemId_or_fkey" FOREIGN KEY ("agreementVersionId", "clothingItemId", "orderId", "businessId") REFERENCES "AgreementVersion"("id", "clothingItemId", "orderId", "businessId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AgreementVersionImage" ADD CONSTRAINT "AgreementVersionImage_assetId_clothingItemId_orderId_busin_fkey" FOREIGN KEY ("assetId", "clothingItemId", "orderId", "businessId", "kind") REFERENCES "ImageAsset"("id", "clothingItemId", "orderId", "businessId", "kind") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Task 11 custom integrity constraints.
-- Prisma cannot express partial unique indexes or CHECK constraints in the schema;
-- these statements are kept in the additive migration and verified independently.
CREATE UNIQUE INDEX "AgreementVersion_one_submitted_per_item_key" ON "AgreementVersion"("clothingItemId") WHERE "state" = 'SUBMITTED';
ALTER TABLE "AgreementVersion" ADD CONSTRAINT "AgreementVersion_version_check" CHECK ("version" >= 1);
ALTER TABLE "AgreementVersion" ADD CONSTRAINT "AgreementVersion_price_check" CHECK ("price" > 0 AND "price" NOT IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric));
ALTER TABLE "AgreementVersion" ADD CONSTRAINT "AgreementVersion_description_check" CHECK (char_length(btrim("description")) > 0);
ALTER TABLE "AgreementVersion" ADD CONSTRAINT "AgreementVersion_source_revision_check" CHECK ("sourceRevision" >= 0);
ALTER TABLE "AgreementVersion" ADD CONSTRAINT "AgreementVersion_idempotency_key_check" CHECK (char_length(btrim("idempotencyKey")) > 0);
ALTER TABLE "AgreementVersion" ADD CONSTRAINT "AgreementVersion_request_fingerprint_check" CHECK ("requestFingerprint" ~ '^[0-9a-f]{64}$');
