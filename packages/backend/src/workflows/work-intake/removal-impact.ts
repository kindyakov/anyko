import { draftSourceFields, keepsDraftHistory } from '../../modules/facts';
import type { DocumentId, WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';
import { workCommandPolicy } from '../work-command-guards';
import { requireWork, workLockKey } from '../work-guards';
import { requireWorkDocument } from '../work-view/require-work-document';

import type { WorkIntakeDeps } from './deps';

export const removalImpact =
  (
    deps: Pick<WorkIntakeDeps, 'locks' | 'works' | 'facts' | 'resolvePackage'>,
  ) =>
  async (
    scope: WorkspaceScope,
    { workId, documentId }: { workId: WorkId; documentId: DocumentId },
  ) => {
    scope.require(workCommandPolicy.remove.right);
    return deps.locks.run(workLockKey(scope.workspaceId, workId), async () => {
      const work = await requireWork(deps.works.queries, scope, workId);
      await requireWorkDocument(deps.works.queries, scope, workId, documentId);
      const preservesDraft = await keepsDraftHistory(deps.facts.revisions, {
        workspaceId: scope.workspaceId,
        workId,
        packageVersion: work.packageVersion,
      });
      const fields = deps.resolvePackage(work.packageVersion).description
        .fields;
      const affected = preservesDraft
        ? draftSourceFields(
            await deps.facts.queries.get(scope, workId, fields),
            documentId,
          )
        : new Set<string>();
      return {
        revision: work.revision,
        preservesDraft,
        affectedFields: fields
          .filter(({ key }) => affected.has(key))
          .map(({ label }) => label),
      };
    });
  };
