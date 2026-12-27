ALTER TABLE "Work" ADD COLUMN "defaultDocumentDate" TEXT;

UPDATE "Work" AS work
SET "defaultDocumentDate" = first_release."defaultDocumentDate"
FROM (
  SELECT DISTINCT ON ("workspaceId", "workId")
    "workspaceId", "workId", "defaultDocumentDate"
  FROM "WorkGeneration"
  WHERE "defaultDocumentDate" IS NOT NULL
  ORDER BY "workspaceId", "workId", "createdAt", id
) AS first_release
WHERE work."workspaceId" = first_release."workspaceId"
  AND work.id = first_release."workId";
