-- Price guide (docs/PRICE_SUGGESTIONS_PLAN.md, 2026-12-22): requests remember their specific job
-- and car size, and partner garages' own price lists (entered by an admin) back the customer
-- estimate until enough real quotes exist. Real numbers only.
-- AlterTable
ALTER TABLE "service_requests" ADD COLUMN     "carSize" TEXT,
ADD COLUMN     "jobType" TEXT;

-- CreateTable
CREATE TABLE "garage_prices" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "jobType" TEXT NOT NULL,
    "carSize" TEXT NOT NULL,
    "lowPrice" DECIMAL(10,2) NOT NULL,
    "highPrice" DECIMAL(10,2) NOT NULL,
    "enteredById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "garage_prices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "garage_prices_jobType_carSize_idx" ON "garage_prices"("jobType", "carSize");

-- CreateIndex
CREATE UNIQUE INDEX "garage_prices_providerId_jobType_carSize_key" ON "garage_prices"("providerId", "jobType", "carSize");

-- CreateIndex
CREATE INDEX "service_requests_jobType_carSize_idx" ON "service_requests"("jobType", "carSize");

-- AddForeignKey
ALTER TABLE "garage_prices" ADD CONSTRAINT "garage_prices_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "provider_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Guards: a price list entry is a real, positive range.
ALTER TABLE "garage_prices" ADD CONSTRAINT "garage_prices_range_check"
  CHECK ("lowPrice" > 0 AND "highPrice" >= "lowPrice");
