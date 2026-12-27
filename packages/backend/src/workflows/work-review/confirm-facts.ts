import type { ResourceLocks } from '../../modules/documents';
import { type FactsModule, usesDraftHistory } from '../../modules/facts';
import type { ProcessingModule } from '../../modules/processing';
import type { WorksModule } from '../../modules/works';
import type { WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';
import type { UnitOfWork } from '../../platform/transactions';
import { changeWork } from '../change-work';
import { workCommandPolicy } from '../work-command-guards';
import type { ResolveWorkPackage } from '../work-package';

import { type DraftReviewAccess, requireDraftActor } from './draft-revisions';

// Подтверждение прежних пакетов и принятие точки сравнения пилотного черновика.
export const confirmFacts =
  (
    deps: Pick<DraftReviewAccess, 'actorScope'> & {
      resolvePackage: ResolveWorkPackage;
      uow: UnitOfWork;
      works: WorksModule;
      facts: FactsModule;
      processing: ProcessingModule;
      locks: ResourceLocks;
    },
  ) =>
  async (
    scope: WorkspaceScope,
    input: { workId: WorkId; revision: number },
  ) => {
    scope.require(workCommandPolicy.confirm.right);
    await changeWork(
      deps,
      scope,
      {
        workId: input.workId,
        expectedRevision: input.revision,
        command: 'confirm',
        advance: ({ packageVersion }) =>
          usesDraftHistory(packageVersion) ? undefined : 'confirmed',
        event: 'facts.confirmed',
      },
      ({ work }) =>
        async (tx) => {
          const facts = deps.facts.in(tx);
          if (usesDraftHistory(work.packageVersion)) {
            await requireDraftActor(deps, scope, 'works.edit', tx);
            await facts.revisions.accept(
              {
                workspaceId: scope.workspaceId,
                workId: input.workId,
                packageVersion: work.packageVersion,
              },
              work.revision,
            );
          } else {
            await facts.commands.confirm(scope, {
              workId: input.workId,
              fields: deps.resolvePackage(work.packageVersion).description
                .fields,
            });
          }
        },
    );
  };
