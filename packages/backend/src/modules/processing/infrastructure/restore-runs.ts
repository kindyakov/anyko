import type { Database } from '@anyko/database';

import { uuidV7 } from '../../../platform/ids';
import { restoreOutcomeUncertain } from '../domain/recovery-hold';

/** Restore from a snapshot whose subsequent execution history is unknown. */
export async function prepareRestoredRuns(
  db: Database,
  offlineOcr: (key: string) => boolean,
) {
  return db.$transaction(
    async (tx) => {
      const runs = await tx.run.findMany({
        where: { status: { in: ['queued', 'running'] } },
        select: {
          id: true,
          workspaceId: true,
          kind: true,
          documentId: true,
          document: { select: { sourceKey: true, deletedAt: true } },
          work: { select: { deletedAt: true } },
        },
      });
      const held: { workspaceId: string; runId: string; kind: string }[] = [];
      let deliveries = 0;
      for (const run of runs) {
        const { id, workspaceId, kind } = run;
        const deleted = run.document?.deletedAt || run.work?.deletedAt;
        const safe =
          kind === 'work.generation' ||
          (kind === 'document.ocr' &&
            run.document &&
            offlineOcr(run.document.sourceKey));
        const where = { workspaceId_id: { workspaceId, id } };
        if (deleted || !safe) {
          await tx.run.update({
            where,
            data: {
              status: 'failed',
              attemptToken: null,
              leaseUntil: null,
              errorCode: deleted
                ? 'RESTORE_RESOURCE_DELETED'
                : restoreOutcomeUncertain,
            },
          });
          await tx.runOutbox.deleteMany({ where: { workspaceId, runId: id } });
          if (!deleted) held.push({ workspaceId, runId: id, kind });
        } else {
          await tx.run.update({
            where,
            data: {
              status: 'queued',
              attemptToken: null,
              leaseUntil: null,
              attempts: 0,
            },
          });
          await tx.runOutbox.upsert({
            where: { workspaceId_runId: { workspaceId, runId: id } },
            update: { deliveredAt: null, leaseUntil: null, leaseToken: null },
            create: { id: uuidV7(), workspaceId, runId: id },
          });
          deliveries++;
        }
      }
      return { deliveries, held };
    },
    { timeout: 60_000 },
  );
}
