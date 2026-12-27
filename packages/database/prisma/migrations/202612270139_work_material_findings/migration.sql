ALTER TABLE "WorkEvent" ADD COLUMN "materialFindings" JSONB;

CREATE INDEX "WorkEvent_material_findings_idx"
  ON "WorkEvent" ("workspaceId", "workId", "id")
  WHERE "materialFindings" IS NOT NULL;
