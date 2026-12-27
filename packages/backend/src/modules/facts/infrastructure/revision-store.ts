import { isDeepStrictEqual } from 'node:util';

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
  async function* sourceRevisions(
    ref: Omit<DraftHistoryRef, 'packageVersion'>,
  ) {
    let afterRevision = 0;
    for (;;) {
      const rows = await db.workFactRevision.findMany({
        where: { ...ref, revision: { gt: afterRevision } },
        orderBy: { revision: 'asc' },
        select: {
          revision: true,
          before: true,
          after: true,
          packageVersion: true,
          previousPackageVersion: true,
        },
        take: 25,
      });
      const last = rows.at(-1);
      if (!last) return;
      yield rows;
      afterRevision = last.revision;
    }
  }
  return {
    async record(ref, origin, before, after) {
      await db.workFactRevision.create({
        data: {
          ...ref,
          ...origin,
          previousPackageVersion: origin.previousPackageVersion ?? null,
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
    async hasHistory(ref) {
      return (
        (await db.workFactRevision.findFirst({
          where: ref,
          select: { revision: true },
        })) !== null
      );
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
          previousPackageVersion: row.previousPackageVersion ?? undefined,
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
        select: {
          revision: true,
          before: true,
          after: true,
          packageVersion: true,
          previousPackageVersion: true,
        },
      });
      if (!row) return null;
      const isAfter = row.revision === revision;
      return {
        facts: factsSchema.parse(isAfter ? row.after : row.before),
        packageVersion: isAfter
          ? row.packageVersion
          : (row.previousPackageVersion ?? row.packageVersion),
      };
    },
    async rewriteSource(ref, documentId, refresh) {
      const rewrite = (payload: unknown, packageVersion: string) => {
        const previous = factsSchema.parse(payload);
        if (!draftUsesSource(previous, documentId)) return undefined;
        const next = refresh(previous, packageVersion);
        return isDeepStrictEqual(previous, next) ? undefined : next;
      };
      const comparison = await db.workFactComparison.findUnique({
        where: draft(ref),
        select: { payload: true, packageVersion: true },
      });
      const payload =
        comparison && rewrite(comparison.payload, comparison.packageVersion);
      if (payload)
        await db.workFactComparison.update({
          where: draft(ref),
          data: { payload },
        });
      for await (const rows of sourceRevisions(ref))
        for (const row of rows) {
          const before = rewrite(
            row.before,
            row.previousPackageVersion ?? row.packageVersion,
          );
          const after = rewrite(row.after, row.packageVersion);
          if (before || after)
            await db.workFactRevision.updateMany({
              where: { ...ref, revision: row.revision },
              data: { ...(before && { before }), ...(after && { after }) },
            });
        }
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
      for await (const rows of sourceRevisions(ref)) {
        const affected = rows.flatMap(({ before, after, revision }) =>
          dependsOnSource(before) || dependsOnSource(after) ? [revision] : [],
        );
        if (affected.length)
          await db.workFactRevision.deleteMany({
            where: { ...ref, revision: { in: affected } },
          });
      }
    },
  };
}
