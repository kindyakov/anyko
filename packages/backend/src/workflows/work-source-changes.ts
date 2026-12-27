import type { ProcessingModule } from '../modules/processing';
import type { WorkSourceRow } from '../modules/works';

import type { projectSourceCoverage } from './work-agent-draft/source-coverage';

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

export function summarizeSourceChanges(
  changes: NonNullable<Awaited<ReturnType<typeof getSourceChanges>>>,
  coverage: ReturnType<typeof projectSourceCoverage>,
) {
  const sources = new Map(
    coverage.map((source) => [source.documentId, source]),
  );
  let processed = 0;
  let delivered = 0;
  let incomplete = 0;
  for (const id of changes.unchanged) {
    const source = sources.get(id);
    if (
      !source ||
      source.incompleteCatalog ||
      !source.pages.length ||
      source.pages.some(
        ({ status }) => status !== 'processed' && status !== 'delivered',
      )
    ) {
      incomplete++;
    } else if (source.pages.every(({ status }) => status === 'processed')) {
      processed++;
    } else {
      delivered++;
    }
  }
  return {
    processed,
    ...(delivered > 0 && { delivered }),
    ...(incomplete > 0 && { incomplete }),
    added: changes.added,
    recognitionUpdated: changes.recognitionUpdated,
  };
}
