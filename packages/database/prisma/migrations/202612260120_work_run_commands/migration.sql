CREATE TABLE "WorkRunCommand" (
    "workspaceId" TEXT NOT NULL,
    "workId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    CONSTRAINT "WorkRunCommand_pkey" PRIMARY KEY ("workspaceId", "kind", "key"),
    CONSTRAINT "WorkRunCommand_workspaceId_workId_fkey"
      FOREIGN KEY ("workspaceId", "workId") REFERENCES "Work"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "WorkRunCommand_workspaceId_workId_idx" ON "WorkRunCommand"("workspaceId", "workId");

ALTER TABLE "Run" ADD COLUMN "sourceRevisions" JSONB;

-- Adopt completed responses written by the preceding API version.
INSERT INTO "WorkRunCommand" ("workspaceId", "workId", "kind", "key", "fingerprint", "runId")
SELECT cache."workspaceId", run."workId", 'analysis', cache."key", cache."fingerprint", run.id
FROM "IdempotencyKey" cache
JOIN "Run" run
  ON run."workspaceId" = cache."workspaceId"
 AND run.id = (CASE WHEN pg_input_is_valid(cache.body, 'jsonb') THEN cache.body::jsonb ->> 'runId' END)
WHERE cache.command = 'POST /workspaces/:workspaceId/works/:workId/analyze'
  AND cache.state = 'completed' AND cache.status = 202
  AND run.kind = 'work.analysis' AND run."workId" IS NOT NULL;
