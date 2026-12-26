import type { ConnectionsModule } from '../../modules/connections';
import type { ResourceLocks } from '../../modules/documents';
import type { ProcessingModule } from '../../modules/processing';
import { WorkError, type WorksModule } from '../../modules/works';
import type { WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';
import type { UnitOfWork } from '../../platform/transactions';
import { changeWork } from '../change-work';
import {
  requireAnalysisInputs,
  workCommandPolicy,
} from '../work-command-guards';

export const analyzeWork =
  (deps: {
    uow: UnitOfWork;
    works: WorksModule;
    processing: ProcessingModule;
    connections: ConnectionsModule;
    locks: ResourceLocks;
  }) =>
  async (
    scope: WorkspaceScope,
    input: { workId: WorkId; correlationId: string; documentIds?: string[] },
  ) => {
    scope.require(workCommandPolicy.analyze.right);
    let runId: string | undefined;
    await changeWork(
      deps,
      scope,
      {
        workId: input.workId,
        command: 'analyze',
        event: 'processing.queued',
      },
      async ({ work, documents }) => {
        const documentIds = input.documentIds ?? documents.map(({ id }) => id);
        const selectedIds = new Set(documentIds);
        const selected = documents.filter(({ id }) => selectedIds.has(id));
        if (selected.length !== documentIds.length)
          throw new WorkError('INVALID_WORK_INPUT');
        const settings = await requireAnalysisInputs(
          deps.connections,
          scope.workspaceId,
          selected,
        );
        return async (tx) => {
          // A pending OCR result can be pinned before the work row is locked.
          const pendingLocalSource = documents.some(
            ({ id, ocrRevision }) =>
              ocrRevision === null && !selectedIds.has(id),
          );
          const links = pendingLocalSource
            ? await deps.works
                .in(tx)
                .internal.documents(scope.workspaceId, input.workId)
            : documents;
          const localSourceRevisions = links.flatMap(
            ({ id, deleted, ocrRevision }) =>
              !deleted && ocrRevision !== null && !selectedIds.has(id)
                ? [{ documentId: id, revision: ocrRevision }]
                : [],
          );
          runId = await deps.processing.in(tx).commands.start(scope, {
            workId: input.workId,
            inputRevision: work.inputRevision,
            documentIds,
            localSourceRevisions,
            settingsRevision: settings.revision,
            correlationId: input.correlationId,
            modelSnapshot: {
              vision: settings.visionModel,
              extraction: settings.extractionModel,
            },
            kind: 'analysis',
            generationId: null,
            waitForSources: selected.some(
              ({ ocrRevision }) => ocrRevision === null,
            ),
          });
        };
      },
    );
    if (!runId) throw new Error('ANALYSIS_RUN_MISSING');
    return runId;
  };
