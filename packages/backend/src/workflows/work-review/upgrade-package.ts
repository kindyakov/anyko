import type { AuditModule } from '../../modules/audit';
import { WorkError } from '../../modules/works';
import type { WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';
import { changeWork } from '../change-work';
import type { WorkDependencies } from '../work-dependencies';

import { requireDraftActor } from './draft-revisions';
import {
  type PackageComparisonDeps,
  planPackageChange,
} from './package-comparison';

export const upgradePackage =
  (
    deps: PackageComparisonDeps &
      Pick<WorkDependencies, 'processing' | 'uow'> & { audit: AuditModule },
  ) =>
  async (
    scope: WorkspaceScope,
    input: {
      workId: WorkId;
      targetVersion: string;
      revision: number;
      comparison: string;
      correlationId: string;
    },
  ) => {
    scope.require('works.edit');
    const { workspaceId, userId } = scope;
    const { workId, targetVersion, revision, comparison, correlationId } =
      input;
    await changeWork(
      deps,
      scope,
      {
        workId,
        expectedRevision: revision,
        command: 'upgradePackage',
        event: 'facts.changed',
      },
      async ({ work, documents }) => {
        await requireDraftActor(deps, scope, 'works.edit');
        const plan = await planPackageChange(
          deps,
          scope,
          workId,
          work,
          targetVersion,
          documents,
        );
        if (plan.preview.comparison !== comparison)
          throw new WorkError('REVISION_CONFLICT');
        return async (tx) => {
          await requireDraftActor(deps, scope, 'works.edit', tx);
          await deps.works.in(tx).internal.touch(workspaceId, workId, {
            expectedRevision: revision,
            inputChanged: true,
            packageVersion: targetVersion,
          });
          await deps.facts.in(tx).revisions.transfer(
            { workspaceId, workId, packageVersion: targetVersion },
            {
              previousRevision: revision,
              previousPackageVersion: work.packageVersion,
              packageVersion: targetVersion,
              authorKind: 'lawyer',
              actorId: userId,
            },
            plan.next,
          );
          await deps.audit.in(tx).commands.record({
            workspaceId,
            actorId: userId,
            action: 'works.package_upgraded',
            target: { kind: 'work', id: workId },
            data: { previousVersion: work.packageVersion, targetVersion },
            correlationId,
          });
        };
      },
    );
  };
