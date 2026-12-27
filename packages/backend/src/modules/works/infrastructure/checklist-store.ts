import type { Database } from '@anyko/database';

import type { WorkStore } from '..';
import { readChecklistFindings } from '../checklist';

export function createChecklistStore(
  db: Pick<Database, 'workChecklistLink' | 'workEvent' | '$queryRaw'>,
): Pick<
  WorkStore,
  | 'checklistLinks'
  | 'checklistFindings'
  | 'saveChecklistLink'
  | 'saveChecklistFindings'
> {
  return {
    checklistLinks: (workspaceId, workId) =>
      db.workChecklistLink.findMany({
        where: { workspaceId, workId },
        select: {
          requirementKey: true,
          documentId: true,
          ocrRevision: true,
          decision: true,
          quote: true,
          page: true,
        },
        orderBy: [{ requirementKey: 'asc' }, { documentId: 'asc' }],
      }),
    async checklistFindings(workspaceId, workId) {
      const events = await db.$queryRaw<{ materialFindings: unknown }[]>`
        SELECT "materialFindings"
        FROM "WorkEvent"
        WHERE "workspaceId" = ${workspaceId} AND "workId" = ${workId}
          AND "materialFindings" IS NOT NULL
        ORDER BY id
      `;
      return events.flatMap(({ materialFindings }) =>
        readChecklistFindings(materialFindings),
      );
    },
    async saveChecklistFindings(workspaceId, workId, findings) {
      await db.workEvent.create({
        data: {
          workspaceId,
          workId,
          kind: 'checklist.changed',
          materialFindings: [...findings],
        },
        select: { id: true },
      });
    },
    async saveChecklistLink(workspaceId, workId, link) {
      const { documentId, requirementKey, ...update } = link;
      await db.workChecklistLink.upsert({
        where: {
          workspaceId_workId_documentId_requirementKey: {
            workspaceId,
            workId,
            documentId,
            requirementKey,
          },
        },
        create: { workspaceId, workId, ...link },
        update,
      });
    },
  };
}
