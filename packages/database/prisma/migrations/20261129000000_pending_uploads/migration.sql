-- Every presigned upload key; the hourly cleanup deletes the raw object after a day (it keeps GPS/EXIF).
CREATE TABLE "pending_uploads" (
    "key" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pending_uploads_pkey" PRIMARY KEY ("key")
);

CREATE INDEX "pending_uploads_createdAt_idx" ON "pending_uploads"("createdAt");
