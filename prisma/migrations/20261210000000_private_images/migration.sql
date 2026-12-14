-- CreateEnum
CREATE TYPE "ImageKind" AS ENUM ('FABRIC', 'STYLE');

-- CreateEnum
CREATE TYPE "ImageUploadState" AS ENUM ('PENDING', 'UPLOADING', 'RECONCILING', 'UPLOADED', 'ATTACHED', 'SUPERSEDED', 'UNCERTAIN', 'FAILED');

-- AlterTable
ALTER TABLE "ClothingItem" ADD COLUMN     "fabricNotes" TEXT,
ADD COLUMN     "styleNotes" TEXT;

-- CreateTable
CREATE TABLE "ImageAsset" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "clothingItemId" TEXT NOT NULL,
    "kind" "ImageKind" NOT NULL,
    "providerEnvironment" TEXT NOT NULL,
    "originalProviderPublicId" TEXT NOT NULL,
    "originalProviderAssetId" TEXT,
    "originalProviderVersion" INTEGER NOT NULL,
    "originalFormat" TEXT NOT NULL,
    "originalWidth" INTEGER NOT NULL,
    "originalHeight" INTEGER NOT NULL,
    "originalBytes" INTEGER NOT NULL,
    "originalSha256" TEXT NOT NULL,
    "previewProviderPublicId" TEXT NOT NULL,
    "previewProviderAssetId" TEXT,
    "previewProviderVersion" INTEGER NOT NULL,
    "previewFormat" TEXT NOT NULL,
    "previewWidth" INTEGER NOT NULL,
    "previewHeight" INTEGER NOT NULL,
    "previewBytes" INTEGER NOT NULL,
    "previewSha256" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImageAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClothingItemImage" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "clothingItemId" TEXT NOT NULL,
    "kind" "ImageKind" NOT NULL,
    "assetId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClothingItemImage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImageUploadOperation" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "clothingItemId" TEXT NOT NULL,
    "kind" "ImageKind" NOT NULL,
    "providerEnvironment" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "expectedAssetId" TEXT,
    "state" "ImageUploadState" NOT NULL DEFAULT 'PENDING',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "leaseOwner" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "nextCheckAt" TIMESTAMP(3),
    "rawSha256" TEXT NOT NULL,
    "originalProviderPublicId" TEXT NOT NULL,
    "previewProviderPublicId" TEXT NOT NULL,
    "originalProviderAssetId" TEXT,
    "originalProviderVersion" INTEGER,
    "previewProviderAssetId" TEXT,
    "previewProviderVersion" INTEGER,
    "originalFormat" TEXT NOT NULL,
    "originalWidth" INTEGER NOT NULL,
    "originalHeight" INTEGER NOT NULL,
    "originalBytes" INTEGER NOT NULL,
    "originalSha256" TEXT NOT NULL,
    "previewFormat" TEXT NOT NULL,
    "previewWidth" INTEGER NOT NULL,
    "previewHeight" INTEGER NOT NULL,
    "previewBytes" INTEGER NOT NULL,
    "previewSha256" TEXT NOT NULL,
    "resultAssetId" TEXT,
    "failureCode" TEXT,
    "attachedAt" TIMESTAMP(3),
    "supersededAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImageUploadOperation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ImageAsset_businessId_orderId_clothingItemId_kind_idx" ON "ImageAsset"("businessId", "orderId", "clothingItemId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "ImageAsset_id_clothingItemId_orderId_businessId_kind_key" ON "ImageAsset"("id", "clothingItemId", "orderId", "businessId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "ImageAsset_providerEnvironment_originalProviderPublicId_key" ON "ImageAsset"("providerEnvironment", "originalProviderPublicId");

-- CreateIndex
CREATE UNIQUE INDEX "ImageAsset_providerEnvironment_previewProviderPublicId_key" ON "ImageAsset"("providerEnvironment", "previewProviderPublicId");

-- CreateIndex
CREATE UNIQUE INDEX "ImageAsset_providerEnvironment_originalProviderAssetId_key" ON "ImageAsset"("providerEnvironment", "originalProviderAssetId");

-- CreateIndex
CREATE UNIQUE INDEX "ImageAsset_providerEnvironment_previewProviderAssetId_key" ON "ImageAsset"("providerEnvironment", "previewProviderAssetId");

-- CreateIndex
CREATE INDEX "ClothingItemImage_assetId_idx" ON "ClothingItemImage"("assetId");

-- CreateIndex
CREATE INDEX "ClothingItemImage_businessId_orderId_idx" ON "ClothingItemImage"("businessId", "orderId");

-- CreateIndex
CREATE UNIQUE INDEX "ClothingItemImage_clothingItemId_kind_key" ON "ClothingItemImage"("clothingItemId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "ImageUploadOperation_resultAssetId_key" ON "ImageUploadOperation"("resultAssetId");

-- CreateIndex
CREATE INDEX "ImageUploadOperation_clothingItemId_kind_state_idx" ON "ImageUploadOperation"("clothingItemId", "kind", "state");

-- CreateIndex
CREATE INDEX "ImageUploadOperation_state_nextCheckAt_idx" ON "ImageUploadOperation"("state", "nextCheckAt");

-- CreateIndex
CREATE INDEX "ImageUploadOperation_leaseExpiresAt_idx" ON "ImageUploadOperation"("leaseExpiresAt");

-- CreateIndex
CREATE INDEX "ImageUploadOperation_businessId_orderId_idx" ON "ImageUploadOperation"("businessId", "orderId");

-- CreateIndex
CREATE UNIQUE INDEX "ImageUploadOperation_businessId_providerEnvironment_idempot_key" ON "ImageUploadOperation"("businessId", "providerEnvironment", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "ImageUploadOperation_providerEnvironment_originalProviderPu_key" ON "ImageUploadOperation"("providerEnvironment", "originalProviderPublicId");

-- CreateIndex
CREATE UNIQUE INDEX "ImageUploadOperation_providerEnvironment_previewProviderPub_key" ON "ImageUploadOperation"("providerEnvironment", "previewProviderPublicId");

-- CreateIndex
CREATE UNIQUE INDEX "Order_id_businessId_key" ON "Order"("id", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "ClothingItem_id_orderId_key" ON "ClothingItem"("id", "orderId");

-- AddForeignKey
ALTER TABLE "ImageAsset" ADD CONSTRAINT "ImageAsset_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImageAsset" ADD CONSTRAINT "ImageAsset_orderId_businessId_fkey" FOREIGN KEY ("orderId", "businessId") REFERENCES "Order"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImageAsset" ADD CONSTRAINT "ImageAsset_clothingItemId_orderId_fkey" FOREIGN KEY ("clothingItemId", "orderId") REFERENCES "ClothingItem"("id", "orderId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClothingItemImage" ADD CONSTRAINT "ClothingItemImage_assetId_clothingItemId_orderId_businessI_fkey" FOREIGN KEY ("assetId", "clothingItemId", "orderId", "businessId", "kind") REFERENCES "ImageAsset"("id", "clothingItemId", "orderId", "businessId", "kind") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_orderId_businessId_fkey" FOREIGN KEY ("orderId", "businessId") REFERENCES "Order"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_clothingItemId_orderId_fkey" FOREIGN KEY ("clothingItemId", "orderId") REFERENCES "ClothingItem"("id", "orderId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_expectedAssetId_clothingItemId_orderI_fkey" FOREIGN KEY ("expectedAssetId", "clothingItemId", "orderId", "businessId", "kind") REFERENCES "ImageAsset"("id", "clothingItemId", "orderId", "businessId", "kind") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_resultAssetId_clothingItemId_orderId__fkey" FOREIGN KEY ("resultAssetId", "clothingItemId", "orderId", "businessId", "kind") REFERENCES "ImageAsset"("id", "clothingItemId", "orderId", "businessId", "kind") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Task 09 integrity checks. Prisma cannot express CHECK constraints in the schema;
-- these are kept in the additive migration and verified independently.
ALTER TABLE "ClothingItem" ADD CONSTRAINT "ClothingItem_fabric_notes_length_check" CHECK ("fabricNotes" IS NULL OR char_length("fabricNotes") <= 1000);
ALTER TABLE "ClothingItem" ADD CONSTRAINT "ClothingItem_style_notes_length_check" CHECK ("styleNotes" IS NULL OR char_length("styleNotes") <= 1000);
ALTER TABLE "ImageAsset" ADD CONSTRAINT "ImageAsset_original_format_check" CHECK ("originalFormat" IN ('jpeg', 'png', 'webp'));
ALTER TABLE "ImageAsset" ADD CONSTRAINT "ImageAsset_preview_format_check" CHECK ("previewFormat" = 'webp');
ALTER TABLE "ImageAsset" ADD CONSTRAINT "ImageAsset_original_metadata_check" CHECK ("originalProviderVersion" > 0 AND "originalWidth" BETWEEN 1 AND 4096 AND "originalHeight" BETWEEN 1 AND 4096 AND "originalBytes" BETWEEN 1 AND 3000000 AND "originalSha256" ~ '^[0-9a-f]{64}$');
ALTER TABLE "ImageAsset" ADD CONSTRAINT "ImageAsset_preview_metadata_check" CHECK ("previewProviderVersion" > 0 AND "previewWidth" BETWEEN 1 AND 1600 AND "previewHeight" BETWEEN 1 AND 1600 AND "previewBytes" BETWEEN 1 AND 1000000 AND "previewSha256" ~ '^[0-9a-f]{64}$');
ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_attempt_count_check" CHECK ("attemptCount" >= 0);
ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_format_check" CHECK ("originalFormat" IN ('jpeg', 'png', 'webp') AND "previewFormat" = 'webp');
ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_raw_sha256_check" CHECK ("rawSha256" ~ '^[0-9a-f]{64}$');
ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_fingerprint_check" CHECK ("fingerprint" ~ '^[0-9a-f]{64}$');
ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_original_metadata_check" CHECK ("originalWidth" BETWEEN 1 AND 4096 AND "originalHeight" BETWEEN 1 AND 4096 AND "originalBytes" BETWEEN 1 AND 3000000 AND "originalSha256" ~ '^[0-9a-f]{64}$');
ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_preview_metadata_check" CHECK ("previewWidth" BETWEEN 1 AND 1600 AND "previewHeight" BETWEEN 1 AND 1600 AND "previewBytes" BETWEEN 1 AND 1000000 AND "previewSha256" ~ '^[0-9a-f]{64}$');
ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_provider_versions_check" CHECK (("originalProviderVersion" IS NULL OR "originalProviderVersion" > 0) AND ("previewProviderVersion" IS NULL OR "previewProviderVersion" > 0));
ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_lease_consistency_check" CHECK (("leaseOwner" IS NULL) = ("leaseExpiresAt" IS NULL));
ALTER TABLE "ImageUploadOperation" ADD CONSTRAINT "ImageUploadOperation_state_integrity_check" CHECK (
    ("state" IN ('PENDING', 'UPLOADING', 'RECONCILING', 'UPLOADED', 'UNCERTAIN', 'FAILED')
      AND "resultAssetId" IS NULL AND "attachedAt" IS NULL AND "supersededAt" IS NULL
      AND ("state" <> 'UPLOADED' OR ("originalProviderVersion" IS NOT NULL AND "previewProviderVersion" IS NOT NULL)))
    OR ("state" = 'ATTACHED'
      AND "resultAssetId" IS NOT NULL AND "attachedAt" IS NOT NULL AND "supersededAt" IS NULL
      AND "originalProviderVersion" IS NOT NULL AND "previewProviderVersion" IS NOT NULL)
    OR ("state" = 'SUPERSEDED'
      AND "resultAssetId" IS NOT NULL AND "supersededAt" IS NOT NULL AND "attachedAt" IS NULL
      AND "originalProviderVersion" IS NOT NULL AND "previewProviderVersion" IS NOT NULL)
  );
