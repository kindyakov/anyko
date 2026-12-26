import type { WorkDependencies } from '../work-dependencies';
import { workLockKey } from '../work-guards';

export function advanceUploadGroups(
  deps: Pick<WorkDependencies, 'works' | 'uow' | 'locks' | 'io' | 'logger'>,
) {
  return async () => {
    for (const {
      workspaceId,
      workId,
    } of await deps.works.internal.pendingUploadWorks()) {
      try {
        await deps.locks.run(
          workLockKey(workspaceId, workId),
          async (signal) => {
            const work = await deps.works.internal.get(workspaceId, workId);
            if (!work || !(await deps.io.clean(workspaceId, workId))) return;
            await deps.uow.run(async (tx) => {
              const works = deps.works.in(tx).internal;
              await works.lockRevision(workspaceId, workId, work.revision);
              const documents = await works.documents(workspaceId, workId);
              if (documents.some(({ deleted }) => deleted)) return;
              await works.closeOpenUploadGroup(workspaceId, workId);
              const group = await works.readyUploadGroup(workspaceId, workId);
              if (!group) return;
              await works.dispatchUploadGroup(workspaceId, workId, group.id);
              await works.event(workspaceId, workId, 'documents.changed');
            }, signal);
          },
        );
      } catch {
        deps.logger.warn({
          event: 'work_upload_preparation_pending',
          jobId: workId,
        });
      }
    }
  };
}
