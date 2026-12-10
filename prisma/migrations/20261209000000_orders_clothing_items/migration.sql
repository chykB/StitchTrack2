-- CreateTable
CREATE TABLE "Order" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClothingItem" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "notes" TEXT,
    "price" DECIMAL(12,2),
    "deliveryDate" DATE,
    "measurementVersionId" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClothingItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Order_businessId_createdAt_idx" ON "Order"("businessId", "createdAt");

-- CreateIndex
CREATE INDEX "Order_customerId_createdAt_idx" ON "Order"("customerId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Order_id_customerId_key" ON "Order"("id", "customerId");

-- CreateIndex
CREATE INDEX "ClothingItem_orderId_idx" ON "ClothingItem"("orderId");

-- CreateIndex
CREATE INDEX "ClothingItem_measurementVersionId_customerId_idx" ON "ClothingItem"("measurementVersionId", "customerId");

-- CreateIndex
CREATE UNIQUE INDEX "MeasurementVersion_id_customerId_key" ON "MeasurementVersion"("id", "customerId");

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_customerId_businessId_fkey" FOREIGN KEY ("customerId", "businessId") REFERENCES "Customer"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClothingItem" ADD CONSTRAINT "ClothingItem_orderId_customerId_fkey" FOREIGN KEY ("orderId", "customerId") REFERENCES "Order"("id", "customerId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClothingItem" ADD CONSTRAINT "ClothingItem_measurementVersionId_customerId_fkey" FOREIGN KEY ("measurementVersionId", "customerId") REFERENCES "MeasurementVersion"("id", "customerId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Task 08 integrity checks. Prisma cannot express CHECK constraints in the schema;
-- these are kept in the additive migration and verified independently.
ALTER TABLE "ClothingItem" ADD CONSTRAINT "ClothingItem_price_check" CHECK ("price" IS NULL OR ("price" > 0 AND "price" NOT IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric)));
ALTER TABLE "ClothingItem" ADD CONSTRAINT "ClothingItem_revision_check" CHECK ("revision" >= 0);
