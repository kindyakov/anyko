import { usesDraftHistory } from '../../modules/facts';
import { WorkError } from '../../modules/works';
import type { WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';
import { changeWork } from '../change-work';
import type { WorkDependencies } from '../work-dependencies';

import { type DraftReviewAccess, requireDraftActor } from './draft-revisions';
import { editDuringAnalysis } from './edit-during-analysis';

export const resolveDraftQuestion =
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
      questionId,
      action,
    }: {
      workId: WorkId;
      revision: number;
      questionId: string;
      action: 'keep' | 'apply';
    },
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
        const pack = deps.resolvePackage(work.packageVersion);
        const { fields } = pack.description;
        return async (tx) =>
          editDuringAnalysis(
            deps,
            tx,
            scope,
            { workId, revision },
            work,
            async () => {
              await requireDraftActor(deps, scope, 'works.edit', tx);
              const updated = await deps.facts.in(tx).revisions.resolveQuestion(
                {
                  workspaceId: scope.workspaceId,
                  workId,
                  packageVersion: work.packageVersion,
                },
                {
                  packageVersion: work.packageVersion,
                  previousRevision: revision,
                  actorId: scope.userId,
                  authorKind: 'lawyer',
                },
                { questionId, action },
                fields,
              );
              if (!updated) throw new WorkError('NOT_FOUND');
            },
          );
      },
    );
  };
