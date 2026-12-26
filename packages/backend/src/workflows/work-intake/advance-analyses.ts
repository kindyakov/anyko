import { diagnoseFailure } from '@anyko/logger';

import { isAppError } from '../../platform/errors';
import type { WorkDependencies } from '../work-dependencies';
import { workLockKey } from '../work-guards';

export function advanceAnalyses(
  deps: Pick<
    WorkDependencies,
    'documents' | 'works' | 'processing' | 'locks' | 'uow' | 'logger'
  >,
) {
  return async () => {
    for (const run of await deps.processing.internal.waitingAnalyses()) {
      const { id, workspaceId, workId, documentIds } = run;
      try {
        await deps.locks.run(
          workLockKey(workspaceId, workId),
          async (signal) => {
            const work = await deps.works.internal.get(workspaceId, workId);
            if (!work) return;
            await deps.uow.run(async (tx) => {
              const works = deps.works.in(tx).internal;
              await works.lockRevision(workspaceId, workId, work.revision);
              const links = await works.documents(workspaceId, workId);
              const selected =
                run.sourceRevisions ??
                documentIds.map((documentId) => ({
                  documentId,
                  revision: null,
                }));
              const revisions = [];
              for (const source of selected) {
                if (source.revision !== null) {
                  revisions.push(source);
                  continue;
                }
                const link = links.find(
                  ({ id, deleted }) => id === source.documentId && !deleted,
                );
                if (link?.ocrRevision === null) {
                  const document = await deps.documents.internal.queries.get({
                    workspaceId,
                    documentId: source.documentId,
                  });
                  if (
                    document.status === 'queued' ||
                    document.status === 'running'
                  )
                    return;
                }
                revisions.push({
                  documentId: source.documentId,
                  revision: link?.ocrRevision ?? null,
                });
              }
              if (
                await deps.processing
                  .in(tx)
                  .internal.releaseAnalysis(workspaceId, id, revisions)
              )
                await works.event(workspaceId, workId, 'processing.changed');
            }, signal);
          },
        );
      } catch (error) {
        const failure = diagnoseFailure(error, {
          code: isAppError(error) ? error.code : 'ANALYSIS_SOURCE_CHECK_FAILED',
          message: 'Не удалось проверить готовность источников для анализа.',
          operation: 'work.analysis.advanceWaiting',
        });
        deps.logger.warn({
          event: 'work_analysis_waiting_for_sources',
          jobId: id,
          errorCode: failure.code,
          failure,
        });
      }
    }
  };
}
