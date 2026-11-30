import type { Database } from '@anyko/database';

import { sourceFormatFromKey } from '../modules/documents';
import type { ProcessingModule } from '../modules/processing';
import { prepareRestoredRuns } from '../modules/processing/infrastructure/restore-runs';
import { holdRestoredUploadGroups } from '../modules/works/infrastructure/upload-groups';
import { openTransaction } from '../platform/transactions';
import type { createWorkDeletionApi } from '../workflows/work-maintenance';
import type { ResolveWorkPackage } from '../workflows/work-package';

import type { DeletionRecord } from './deletion-journal';
import {
  readCatalogDeletionImpact,
  requestCatalogDeletion,
} from './documents/catalog-deletion';

export function createOfflineRecovery(
  db: Database,
  options: {
    workDeletion: Pick<ReturnType<typeof createWorkDeletionApi>, 'recover'>;
    processing: ProcessingModule;
    resolvePackage: ResolveWorkPackage;
    cleanupWorks: () => Promise<void>;
    deleteDocuments: () => Promise<void>;
  },
) {
  async function replayDocument(workspaceId: string, id: string) {
    await db.$transaction(async (tx) => {
      const impact = await readCatalogDeletionImpact(tx, workspaceId, id);
      if (!impact) return;
      // A restored generation for an erased input is no longer eligible.
      const processing = options.processing.in(openTransaction(tx)).internal;
      for (const { id: workId } of impact.works)
        await processing.cancel(workspaceId, workId);
      await requestCatalogDeletion(
        tx,
        options.resolvePackage,
        workspaceId,
        id,
        null,
        {
          canDeleteLinked: true,
          token: impact.token,
        },
      );
    });
  }
  const pending = async () =>
    (await db.documentDeletion.count({ where: { completedAt: null } })) +
    (await db.workDeletion.count({ where: { completedAt: null } }));
  return async (records: DeletionRecord[]) => {
    // The operator has fenced runtime writers, including dispatcher and consumer.
    const result = await prepareRestoredRuns(db, (key) => {
      const format = sourceFormatFromKey(key);
      return format === 'pdf' || format === 'docx';
    });
    for (const [, kind, workspaceId, id] of records) {
      if (kind === 'work') await options.workDeletion.recover(workspaceId, id);
      else await replayDocument(workspaceId, id);
    }
    let remaining = await pending();
    while (remaining) {
      // Process both queues and give work deletion a second pass after source erasure.
      await options.cleanupWorks();
      await options.deleteDocuments();
      await options.cleanupWorks();
      const next = await pending();
      if (next >= remaining) throw new Error('RESTORE_ERASURE_PENDING');
      remaining = next;
    }
    // A group pending in the snapshot could have started a paid analysis later.
    const heldUploadGroups = await holdRestoredUploadGroups(db);
    return { ...result, heldUploadGroups };
  };
}
