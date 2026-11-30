WITH objects AS (
 SELECT "workspaceId", "sourceKey" AS key, "sourceChecksum" AS checksum, size, 'source' AS kind
 FROM "SourceDocument"
 UNION ALL
 SELECT a."workspaceId", a.key, a.checksum, a.size, 'result' FROM "DocumentArtifact" a
 WHERE EXISTS (SELECT FROM "Run" r WHERE (r."workspaceId", r."resultKey") = (a."workspaceId", a."manifestKey"))
    OR NOT EXISTS (SELECT FROM "SourceDocument" d WHERE (d."workspaceId", d.id) = (a."workspaceId", a."documentId")
                   AND d."deletedAt" IS NULL)
 UNION ALL
 SELECT "workspaceId", key, checksum, NULL, 'docx' FROM "WorkGenerationFile" WHERE key IS NOT NULL

)
SELECT coalesce(json_agg(json_build_array("workspaceId", key, checksum, size, kind)
                         ORDER BY key), '[]'::json) FROM objects;
