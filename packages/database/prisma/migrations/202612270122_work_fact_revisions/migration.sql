CREATE TABLE "WorkFactComparison" (
    "workspaceId" TEXT NOT NULL,
    "workId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "packageVersion" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    CONSTRAINT "WorkFactComparison_pkey" PRIMARY KEY ("workspaceId", "workId"),
    CONSTRAINT "WorkFactComparison_workspaceId_workId_fkey"
      FOREIGN KEY ("workspaceId", "workId") REFERENCES "WorkFacts"("workspaceId", "workId")
      ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "WorkFactRevision" (
    "workspaceId" TEXT NOT NULL,
    "workId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "previousRevision" INTEGER NOT NULL,
    "packageVersion" TEXT NOT NULL,
    "authorKind" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "restoredFrom" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "before" JSONB NOT NULL,
    "after" JSONB NOT NULL,
    CONSTRAINT "WorkFactRevision_pkey" PRIMARY KEY ("workspaceId", "workId", "revision"),
    CONSTRAINT "WorkFactRevision_revision_check" CHECK ("revision" = "previousRevision" + 1),
    CONSTRAINT "WorkFactRevision_authorKind_check" CHECK ("authorKind" IN ('lawyer', 'agent')),
    CONSTRAINT "WorkFactRevision_workspaceId_workId_fkey"
      FOREIGN KEY ("workspaceId", "workId") REFERENCES "WorkFacts"("workspaceId", "workId")
      ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "WorkFactRevision_workspaceId_workId_previousRevision_idx"
    ON "WorkFactRevision"("workspaceId", "workId", "previousRevision");
