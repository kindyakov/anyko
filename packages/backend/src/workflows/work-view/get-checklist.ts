import type { ReadTemplateRequirements } from '../../modules/templates';
import { projectChecklist, type WorksModule } from '../../modules/works';
import type { WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';
import { requireWork } from '../work-guards';
import type { ResolveWorkPackage } from '../work-package';

export const getChecklist =
  (deps: {
    works: WorksModule;
    resolvePackage: ResolveWorkPackage;
    templateRequirements: ReadTemplateRequirements;
  }) =>
  async (scope: WorkspaceScope, workId: WorkId) => {
    scope.require('works.read');
    const work = await requireWork(deps.works.queries, scope, workId);
    const requirements = await deps.templateRequirements(work.packageVersion);
    if (!requirements.length) return { checklist: [], canEditChecklist: false };

    const { documents, cleanupPending } = await deps.works.queries.sources(
      scope,
      workId,
    );
    if (cleanupPending) return { checklist: [], canEditChecklist: false };

    const indicatorOnly = !!deps.resolvePackage(work.packageVersion)
      .materialChecklist;
    const links = indicatorOnly
      ? []
      : await deps.works.internal.checklistLinks(scope.workspaceId, workId);
    const findings = indicatorOnly
      ? await deps.works.internal.checklistFindings(scope.workspaceId, workId)
      : [];
    return {
      checklist: projectChecklist(requirements, links, documents, findings),
      canEditChecklist: !indicatorOnly && scope.has('works.edit'),
      ...(indicatorOnly && { indicatorOnly: true as const }),
    };
  };
