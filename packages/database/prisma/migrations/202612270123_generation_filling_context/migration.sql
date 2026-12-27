ALTER TABLE "WorkGeneration"
  ADD COLUMN "referenceDate" TEXT,
  ADD COLUMN "defaultDocumentDate" TEXT,
  ADD COLUMN "needsReview" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
