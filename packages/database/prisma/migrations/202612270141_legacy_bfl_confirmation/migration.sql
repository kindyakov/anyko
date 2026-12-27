-- A blanket v15 confirmation used every package key, including unknown values.
-- Normalize the live payload only. Manual decisions and historical snapshots
-- retain their original meaning, and the work keeps its package and revision.
WITH normalized AS (
  SELECT
    facts."workspaceId",
    facts."workId",
    facts."payload",
    COALESCE(
      (
        SELECT jsonb_agg(to_jsonb(key) ORDER BY position)
        FROM jsonb_array_elements_text(facts."payload"->'confirmed')
          WITH ORDINALITY AS confirmation(key, position)
        WHERE (facts."payload"->'values'->key) IS DISTINCT FROM 'null'::jsonb
          AND facts."payload"->'values' ? key
      ),
      '[]'::jsonb
    ) AS confirmed
  FROM "WorkFacts" AS facts
  JOIN "Work" AS work
    ON work."workspaceId" = facts."workspaceId" AND work."id" = facts."workId"
  WHERE work."packageVersion" = 'bfl-bankruptcy-v15'
    AND facts."payload"->'version' = '1'::jsonb
)
UPDATE "WorkFacts" AS facts
SET "payload" = jsonb_set(normalized."payload", '{confirmed}', normalized.confirmed)
FROM normalized
WHERE facts."workspaceId" = normalized."workspaceId"
  AND facts."workId" = normalized."workId"
  AND facts."payload" = normalized."payload"
  AND facts."payload"->'confirmed' IS DISTINCT FROM normalized.confirmed;
