import type { AgentsModule } from '../../modules/agents';
import type { ResourceLocks } from '../../modules/documents';
import type { ProcessingModule } from '../../modules/processing';
import { WorkError, type WorksModule } from '../../modules/works';
import type { WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';
import { projectSourceCoverage } from '../work-agent-draft/source-coverage';
import { requireCleanSources, requireWork, workLockKey } from '../work-guards';

export function agentHistoryQueries(deps: {
  agents: AgentsModule;
  processing: ProcessingModule;
  works: WorksModule;
  locks: ResourceLocks;
}) {
  const authorized = <T>(
    scope: WorkspaceScope,
    workId: WorkId,
    read: () => Promise<T>,
  ) => {
    scope.require('works.read');
    return deps.locks.run(workLockKey(scope.workspaceId, workId), async () => {
      await requireWork(deps.works.queries, scope, workId);
      await requireCleanSources(deps.works.queries, scope, workId);
      return read();
    });
  };
  return {
    listAgentHistoryRuns: (
      scope: WorkspaceScope,
      workId: WorkId,
      page: number,
      pageSize: number,
    ) =>
      authorized(scope, workId, () =>
        deps.agents.internal.history.runs(
          { workspaceId: scope.workspaceId, workId },
          page,
          pageSize,
        ),
      ),
    agentHistory: (
      scope: WorkspaceScope,
      workId: WorkId,
      runId: string,
      page: number,
      pageSize: number,
    ) => {
      return authorized(scope, workId, async () => {
        const result = await deps.agents.internal.history.read(
          { workspaceId: scope.workspaceId, workId, runId },
          page,
          pageSize,
        );
        if (!result) throw new WorkError('NOT_FOUND');
        const { workspaceId } = scope;
        const coverage = await deps.processing.internal.sourceCoverage(
          workspaceId,
          workId,
          runId,
        );
        if (!coverage.length) return result;
        const sources = await deps.works.queries.sources(scope, workId);
        return {
          ...result,
          sourceCoverage: projectSourceCoverage(
            coverage,
            sources.documents
              .filter(({ deleted }) => !deleted)
              .map(({ id }) => ({ id })),
          ),
        };
      });
    },
  };
}
