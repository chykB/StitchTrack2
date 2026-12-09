-- CreateEnum
CREATE TYPE "MeasurementUnit" AS ENUM ('CENTIMETRES', 'INCHES');

-- CreateTable
CREATE TABLE "MeasurementVersion" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "unit" "MeasurementUnit" NOT NULL,
    "note" TEXT,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MeasurementVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MeasurementEntry" (
    "id" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "value" DECIMAL(6,2) NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "MeasurementEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MeasurementVersion_customerId_version_key" ON "MeasurementVersion"("customerId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "MeasurementEntry_versionId_name_key" ON "MeasurementEntry"("versionId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Customer_id_businessId_key" ON "Customer"("id", "businessId");

-- AddForeignKey
ALTER TABLE "MeasurementVersion" ADD CONSTRAINT "MeasurementVersion_customerId_businessId_fkey" FOREIGN KEY ("customerId", "businessId") REFERENCES "Customer"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MeasurementEntry" ADD CONSTRAINT "MeasurementEntry_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "MeasurementVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Task 07 integrity checks. Prisma cannot express CHECK constraints in the schema;
-- these are kept in the additive migration and verified independently.
ALTER TABLE "MeasurementVersion" ADD CONSTRAINT "MeasurementVersion_version_check" CHECK ("version" >= 1);
ALTER TABLE "MeasurementEntry" ADD CONSTRAINT "MeasurementEntry_value_check" CHECK ("value" > 0 AND "value" NOT IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric));
ALTER TABLE "MeasurementEntry" ADD CONSTRAINT "MeasurementEntry_position_check" CHECK ("position" >= 0);
