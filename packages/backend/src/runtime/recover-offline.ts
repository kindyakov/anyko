import type { Database } from '@anyko/database';

import type { ProcessingModule } from '../modules/processing';
import { prepareRestoredRuns } from '../modules/processing/infrastructure/restore-runs';
import { holdRestoredUploadGroups } from '../modules/works/infrastructure/upload-groups';
import { openTransaction } from '../platform/transactions';
import { recoverOffline } from '../workflows/recover-offline';
import type { createWorkDeletionApi } from '../workflows/work-maintenance';
import type { ResolveWorkPackage } from '../workflows/work-package';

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
  return recoverOffline({
    prepareRuns: (offlineOcr) => prepareRestoredRuns(db, offlineOcr),
    recoverWork: (workspaceId, id) =>
      options.workDeletion.recover(workspaceId, id),
    withDocumentDeletion: (workspaceId, id, apply) =>
      db.$transaction(async (tx) => {
        const impact = await readCatalogDeletionImpact(tx, workspaceId, id);
        if (!impact) return;
        const processing = options.processing.in(openTransaction(tx)).internal;
        await apply({
          workIds: impact.works.map((work) => work.id),
          cancel: (workId) => processing.cancel(workspaceId, workId),
          request: () =>
            requestCatalogDeletion(
              tx,
              options.resolvePackage,
              workspaceId,
              id,
              null,
              { canDeleteLinked: true, token: impact.token },
            ),
        });
      }),
    pending: async () =>
      (await db.documentDeletion.count({ where: { completedAt: null } })) +
      (await db.workDeletion.count({ where: { completedAt: null } })),
    cleanupWorks: options.cleanupWorks,
    deleteDocuments: options.deleteDocuments,
    holdUploadGroups: () => holdRestoredUploadGroups(db),
  });
}
