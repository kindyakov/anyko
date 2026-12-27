import type { Database } from '@anyko/database';

import { draftUsesSource } from '../domain/draft-sources';
import type { DraftHistoryRef, DraftRevisionStore } from '../revisions';
import { factsSchema } from '../schemas';

export type DraftDatabase = Pick<
  Database,
  'workFacts' | 'workFactRevision' | 'workFactComparison'
>;

export function createDraftRevisionStore(
  db: DraftDatabase,
): DraftRevisionStore {
  const draft = ({
    workspaceId,
    workId,
  }: Omit<DraftHistoryRef, 'packageVersion'>) => ({
    workspaceId_workId: { workspaceId, workId },
  });
  return {
    async record(ref, origin, before, after) {
      await db.workFactRevision.create({
        data: {
          ...ref,
          ...origin,
          restoredFrom: origin.restoredFrom ?? null,
          revision: origin.previousRevision + 1,
          before: factsSchema.parse(before),
          after: factsSchema.parse(after),
        },
      });
    },
    async comparison(ref) {
      const row = await db.workFactComparison.findFirst({
        where: ref,
        select: { revision: true, payload: true },
      });
      return row
        ? { revision: row.revision, facts: factsSchema.parse(row.payload) }
        : null;
    },
    async accept(ref, revision, facts) {
      const payload = factsSchema.parse(facts);
      await db.workFacts.upsert({
        where: draft(ref),
        create: { workspaceId: ref.workspaceId, workId: ref.workId, payload },
        update: {},
      });
      const comparison = {
        revision,
        payload,
        packageVersion: ref.packageVersion,
      };
      await db.workFactComparison.upsert({
        where: draft(ref),
        create: { ...ref, ...comparison },
        update: comparison,
      });
    },
    async list(ref, page, pageSize) {
      const [rows, total] = await Promise.all([
        db.workFactRevision.findMany({
          where: ref,
          orderBy: { revision: 'desc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        db.workFactRevision.count({ where: ref }),
      ]);
      return {
        items: rows.map((row) => ({
          ...row,
          authorKind: row.authorKind === 'agent' ? 'agent' : 'lawyer',
          createdAt: row.createdAt.toISOString(),
          before: factsSchema.parse(row.before),
          after: factsSchema.parse(row.after),
          ...(row.restoredFrom !== null
            ? { restoredFrom: row.restoredFrom }
            : { restoredFrom: undefined }),
        })),
        total,
      };
    },
    async recorded(ref, revision) {
      return (
        (await db.workFactRevision.count({ where: { ...ref, revision } })) === 1
      );
    },
    async find(ref, revision) {
      const row = await db.workFactRevision.findFirst({
        where: { ...ref, OR: [{ revision }, { previousRevision: revision }] },
        orderBy: { revision: 'asc' },
        select: { revision: true, before: true, after: true },
      });
      return row
        ? factsSchema.parse(row.revision === revision ? row.after : row.before)
        : null;
    },
    async purgeSource(ref, documentId) {
      const dependsOnSource = (payload: unknown) =>
        draftUsesSource(factsSchema.parse(payload), documentId);
      const comparison = await db.workFactComparison.findUnique({
        where: draft(ref),
        select: { payload: true },
      });
      if (comparison && dependsOnSource(comparison.payload))
        await db.workFactComparison.deleteMany({ where: ref });
      let afterRevision = 0;
      for (;;) {
        const rows = await db.workFactRevision.findMany({
          where: { ...ref, revision: { gt: afterRevision } },
          orderBy: { revision: 'asc' },
          select: { revision: true, before: true, after: true },
          take: 25,
        });
        const last = rows.at(-1);
        if (!last) return;
        const affected = rows.flatMap(({ before, after, revision }) =>
          dependsOnSource(before) || dependsOnSource(after) ? [revision] : [],
        );
        if (affected.length)
          await db.workFactRevision.deleteMany({
            where: { ...ref, revision: { in: affected } },
          });
        afterRevision = last.revision;
      }
    },
  };
}
