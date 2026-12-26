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
            const sources = await deps.works.internal.documents(
              workspaceId,
              workId,
            );
            const pending = await Promise.all(
              documentIds.map(async (documentId) => {
                const source = sources.find(
                  (row) => row.id === documentId && !row.deleted,
                );
                if (!source || source.ocrRevision !== null) return false;
                const document = await deps.documents.internal.queries.get({
                  workspaceId,
                  documentId,
                });
                return (
                  document.status === 'queued' || document.status === 'running'
                );
              }),
            );
            if (pending.some(Boolean)) return;
            await deps.uow.run(async (tx) => {
              if (
                await deps.processing
                  .in(tx)
                  .internal.releaseAnalysis(workspaceId, id)
              )
                await deps.works
                  .in(tx)
                  .internal.event(workspaceId, workId, 'processing.changed');
            }, signal);
          },
        );
      } catch {
        deps.logger.warn({
          event: 'work_analysis_waiting_for_sources',
          jobId: id,
        });
      }
    }
  };
}
