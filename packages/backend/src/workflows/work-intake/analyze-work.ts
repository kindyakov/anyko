import type { ConnectionsModule } from '../../modules/connections';
import type { ResourceLocks } from '../../modules/documents';
import { usesDraftHistory } from '../../modules/facts';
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
import { workRunRequest } from '../work-run-request';
import { getSourceChanges } from '../work-source-changes';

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
    input: {
      workId: WorkId;
      correlationId: string;
      documentIds?: string[];
      intent?: 'include-new';
      requestKey?: string;
    },
  ) => {
    scope.require(workCommandPolicy.analyze.right);
    const { workspaceId } = scope;
    const { workId } = input;
    const command = input.requestKey
      ? await workRunRequest(
          deps.processing,
          { workspaceId, workId, kind: 'analysis', key: input.requestKey },
          input.intent
            ? { intent: input.intent }
            : input.documentIds && { documentIds: input.documentIds },
        )
      : undefined;
    let runId: string | undefined;
    await changeWork(
      deps,
      scope,
      {
        workId: input.workId,
        command: 'analyze',
        event: 'processing.queued',
        replay: async () => {
          runId = await command?.replay();
          return runId !== undefined;
        },
      },
      async ({ work, documents }) => {
        const changes =
          input.intent && usesDraftHistory(work.packageVersion)
            ? await getSourceChanges(
                deps.processing,
                workspaceId,
                workId,
                documents,
              )
            : undefined;
        if (
          input.intent &&
          (input.documentIds ||
            !changes ||
            (!changes.added.length && !changes.recognitionUpdated.length))
        )
          throw new WorkError('INVALID_WORK_INPUT');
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
          // OCR can pin a pending link before the transaction locks the work row.
          const links = await deps.works
            .in(tx)
            .internal.documents(workspaceId, workId);
          const liveLinks = new Map(
            links
              .filter(({ deleted }) => !deleted)
              .map((link) => [link.id, link]),
          );
          const sourceRevisions = documentIds.map((documentId) => {
            const link = liveLinks.get(documentId);
            if (!link) throw new WorkError('CLEANUP_PENDING');
            return { documentId, revision: link.ocrRevision };
          });
          const localSourceRevisions = [...liveLinks.values()].flatMap(
            ({ id, ocrRevision }) =>
              ocrRevision !== null && !selectedIds.has(id)
                ? [{ documentId: id, revision: ocrRevision }]
                : [],
          );
          const processing = deps.processing.in(tx);
          runId = await processing.commands.start(scope, {
            workId,
            inputRevision: work.inputRevision,
            documentIds,
            sourceRevisions,
            ...(changes && {
              agentControl: {
                packageVersion: work.packageVersion,
                materialChanges: {
                  added: changes.added,
                  recognitionUpdated: changes.recognitionUpdated,
                },
              },
            }),
            localSourceRevisions,
            settingsRevision: settings.revision,
            correlationId: input.correlationId,
            modelSnapshot: {
              vision: settings.visionModel,
              extraction: settings.extractionModel,
            },
            kind: 'analysis',
            generationId: null,
            waitForSources: sourceRevisions.some(
              ({ revision }) => revision === null,
            ),
          });
          await command?.remember(processing, runId);
        };
      },
    );
    if (!runId) throw new Error('ANALYSIS_RUN_MISSING');
    return runId;
  };
