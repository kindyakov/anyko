ALTER TABLE "RunOutbox" ADD COLUMN "waitingForSources" BOOLEAN NOT NULL DEFAULT false;

-- An upload accepted by an older release did not grant permission to call a model.
UPDATE "Run"
SET status = 'cancelled', "attemptToken" = NULL, "leaseUntil" = NULL, "updatedAt" = CURRENT_TIMESTAMP
WHERE kind = 'work.analysis' AND "automaticUpload" AND status IN ('queued', 'running');
