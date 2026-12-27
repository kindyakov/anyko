import type { WorkspaceActorScope } from '../../modules/access';
import { usesDraftHistory } from '../../modules/facts';
import { WorkError } from '../../modules/works';
import { AppError } from '../../platform/errors';
import type { WorkId } from '../../platform/ids';
import type { Right } from '../../platform/scope';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';
import type { Tx } from '../../platform/transactions';
import { changeWork } from '../change-work';
import type { WorkDependencies } from '../work-dependencies';
import { requireCleanSources, requireWork, workLockKey } from '../work-guards';

export interface DraftReviewAccess {
  actorScope: WorkspaceActorScope;
  actorNames(
    workspaceId: string,
    userIds: string[],
  ): Promise<Map<string, string>>;
}

export async function requireDraftActor(
  { actorScope }: Pick<DraftReviewAccess, 'actorScope'>,
  scope: WorkspaceScope,
  right: Right,
  tx?: Tx,
) {
  scope.require(right);
  const current = await actorScope(scope.workspaceId, scope.userId, tx);
  if (!current) throw new AppError('FORBIDDEN', 'forbidden');
  current.require(right);
}

export const readRevisions =
  (
    deps: Pick<
      WorkDependencies,
      'locks' | 'works' | 'facts' | 'resolvePackage'
    > &
      DraftReviewAccess,
  ) =>
  async (
    scope: WorkspaceScope,
    input: { workId: WorkId; page: number; pageSize: number },
  ) => {
    scope.require('works.read');
    const { workspaceId } = scope;
    const { workId, page, pageSize } = input;
    return deps.locks.run(workLockKey(workspaceId, workId), async () => {
      await requireDraftActor(deps, scope, 'works.read');
      const work = await requireWork(deps.works.queries, scope, workId);
      await requireCleanSources(deps.works.queries, scope, workId);
      if (!usesDraftHistory(work.packageVersion))
        throw new WorkError('NOT_FOUND');
      const { description, factPolicy } = deps.resolvePackage(
        work.packageVersion,
      );
      const { items, ...summary } = await deps.facts.revisions.read(
        { workspaceId, workId, packageVersion: work.packageVersion },
        description.fields,
        factPolicy,
        page,
        pageSize,
      );
      const authors = await deps.actorNames(workspaceId, [
        ...new Set(
          items
            .filter(({ authorKind }) => authorKind === 'lawyer')
            .map(({ actorId }) => actorId),
        ),
      ]);
      await requireDraftActor(deps, scope, 'works.read');
      return {
        ...summary,
        page,
        pageSize,
        items: items.map(({ actorId, authorKind, ...item }) => ({
          ...item,
          author: {
            kind: authorKind,
            id: actorId,
            name:
              authorKind === 'agent' ? 'Anyko' : (authors.get(actorId) ?? null),
          },
        })),
      };
    });
  };

export const restoreRevision =
  (
    deps: Pick<
      WorkDependencies,
      'locks' | 'works' | 'facts' | 'resolvePackage' | 'processing' | 'uow'
    > &
      Pick<DraftReviewAccess, 'actorScope'>,
  ) =>
  async (
    scope: WorkspaceScope,
    {
      workId,
      revision,
      targetRevision,
    }: { workId: WorkId; revision: number; targetRevision: number },
  ) => {
    scope.require('works.edit');
    await changeWork(
      deps,
      scope,
      {
        workId,
        expectedRevision: revision,
        command: 'edit',
        advance: 'draft',
        event: 'facts.changed',
      },
      ({ work }) => {
        if (!usesDraftHistory(work.packageVersion))
          throw new WorkError('NOT_FOUND');
        if (targetRevision >= revision)
          throw new WorkError('INVALID_WORK_INPUT');
        return async (tx) => {
          await requireDraftActor(deps, scope, 'works.edit', tx);
          const restored = await deps.facts.in(tx).revisions.restore(
            {
              workspaceId: scope.workspaceId,
              workId,
              packageVersion: work.packageVersion,
            },
            {
              packageVersion: work.packageVersion,
              previousRevision: revision,
              restoredFrom: targetRevision,
              actorId: scope.userId,
              authorKind: 'lawyer',
            },
            deps.resolvePackage(work.packageVersion).description.fields,
          );
          if (!restored) throw new WorkError('NOT_FOUND');
        };
      },
    );
  };
