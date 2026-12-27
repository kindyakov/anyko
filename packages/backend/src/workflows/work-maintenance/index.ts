import { keepsDraftHistory } from '../../modules/facts';
import type { Clock } from '../../platform/clock';
import type { RecordDeletion } from '../../platform/deletion-record';
import type { WorkDependencies } from '../work-dependencies';
import { workLockKey } from '../work-guards';

export {
  createWorkDeletionApi,
  type WorkDeletionApi,
} from './request-work-deletion';

type WorkRef = { workspaceId: string; workId: string };

export function createWorkCleanup(
  deps: WorkDependencies,
  options: {
    clock: Clock;
    recordOffHost?: RecordDeletion;
    sourcesDeleted(workspaceId: string, ids: string[]): Promise<boolean>;
  },
) {
  async function eraseDerived(
    { workspaceId, workId }: WorkRef,
    signal: AbortSignal,
    draftPackageVersion?: string,
    deletingWork = false,
  ) {
    await deps.io.assertIdle(workspaceId, workId);
    await deps.chatProgress?.erase({ workspaceId, workId });
    for (const key of await deps.generation.internal.keys(
      workspaceId,
      workId,
    )) {
      signal.throwIfAborted();
      await deps.storage.delete(key, signal);
      if (await deps.storage.exists(key))
        throw new Error('WORK_ARTIFACT_DELETE_FAILED');
    }
    for (const thread of await deps.processing.internal.threads(
      workspaceId,
      workId,
    )) {
      signal.throwIfAborted();
      await deps.agents.model.eraseThread(thread);
    }
    signal.throwIfAborted();
    await deps.uow.run(async (tx) => {
      await deps.agents.in(tx).internal.erase(workspaceId, workId);
      const works = deps.works.in(tx).internal;
      const facts = deps.facts.in(tx).internal;
      if (draftPackageVersion) {
        for (const source of await works.documents(workspaceId, workId))
          if (source.deleted)
            await facts.detachDraftSource(
              { workspaceId, workId, packageVersion: draftPackageVersion },
              source.id,
              (version) => {
                const { description, factPolicy } =
                  deps.resolvePackage(version);
                return { fields: description.fields, policy: factPolicy };
              },
            );
      } else {
        await facts.erase(workspaceId, workId);
      }
      const generation = deps.generation.in(tx).internal;
      if (!deletingWork) {
        const date = await generation.readDefaultDocumentDate(
          workspaceId,
          workId,
        );
        if (date)
          await works.preserveDefaultDocumentDate(workspaceId, workId, date);
      }
      await generation.erase(workspaceId, workId);
      await deps.processing.in(tx).internal.erase(workspaceId, workId);
      await deps.processing.in(tx).internal.eraseThreads(workspaceId, workId);
      await works.detachDeleted(workspaceId, workId);
      if (deletingWork) {
        await works.prepareDeletion(workspaceId, workId, options.clock.now());
      } else {
        await works.touch(workspaceId, workId, { inputChanged: true });
        await works.event(workspaceId, workId, 'sources.erased');
      }
    });
  }

  return async () => {
    for (const {
      workspaceId,
      id: workId,
    } of await deps.works.internal.pendingDeletions()) {
      try {
        await deps.locks.run(
          workLockKey(workspaceId, workId),
          async (signal) => {
            const deletion = await deps.works.internal.deletion(
              workspaceId,
              workId,
            );
            if (!deletion || deletion.completedAt) return;
            await options.recordOffHost?.('work', workspaceId, workId);
            if (!deletion.preparedAt)
              await eraseDerived(
                { workspaceId, workId },
                signal,
                undefined,
                true,
              );
            if (
              !(await options.sourcesDeleted(workspaceId, deletion.documentIds))
            )
              return;
            signal.throwIfAborted();
            await deps.uow.run((tx) =>
              deps.works
                .in(tx)
                .internal.finishDeletion(
                  workspaceId,
                  workId,
                  options.clock.now(),
                ),
            );
          },
        );
      } catch {
        await deps.works.internal.failDeletion(
          workspaceId,
          workId,
          options.clock.now(),
        );
        deps.logger.warn({ event: 'work_deletion_retry', jobId: workId });
      }
    }
    for (const item of await deps.works.internal.dirty()) {
      try {
        await deps.locks.run(
          workLockKey(item.workspaceId, item.workId),
          async (signal) => {
            // Deletion may have started after the dirty list was read.
            const work = await deps.works.internal.get(
              item.workspaceId,
              item.workId,
            );
            if (!work) return;
            const preservesDraft = await keepsDraftHistory(
              deps.facts.revisions,
              {
                ...item,
                packageVersion: work.packageVersion,
              },
            );
            await eraseDerived(
              item,
              signal,
              preservesDraft ? work.packageVersion : undefined,
            );
          },
        );
      } catch {
        deps.logger.warn({ event: 'work_cleanup_pending' });
      }
    }
  };
}
