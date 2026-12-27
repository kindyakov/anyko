import type { ProcessingModule } from '../modules/processing';
import type { WorkSourceRow } from '../modules/works';

export async function getSourceChanges(
  processing: ProcessingModule,
  workspaceId: string,
  workId: string,
  documents: readonly WorkSourceRow[],
) {
  const analyzed = await processing.internal.analyzedSources(
    workspaceId,
    workId,
  );
  if (!analyzed.length) return undefined;
  const previous = new Map(
    analyzed.map(({ documentId, revision }) => [documentId, revision]),
  );
  const added: string[] = [];
  const recognitionUpdated: { documentId: string; previousRevision: number }[] =
    [];
  const unchanged: string[] = [];
  for (const { id, deleted, ocrRevision } of documents) {
    if (deleted) continue;
    const previousRevision = previous.get(id);
    if (previousRevision == null) added.push(id);
    else if (ocrRevision !== previousRevision)
      recognitionUpdated.push({ documentId: id, previousRevision });
    else unchanged.push(id);
  }
  return { unchanged, added, recognitionUpdated };
}
