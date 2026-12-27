import { usesDraftHistory } from '../../modules/facts';
import { WorkError, type WorkSummary } from '../../modules/works';
import type { WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';
import type { Tx } from '../../platform/transactions';
import { requeueReviewedAnalysis } from '../requeue-reviewed-analysis';
import type { WorkDependencies } from '../work-dependencies';

export async function editDuringAnalysis(
  deps: Pick<WorkDependencies, 'facts' | 'processing' | 'works'>,
  tx: Tx,
  scope: WorkspaceScope,
  edit: { workId: WorkId; revision: number },
  work: WorkSummary,
  apply: () => Promise<void>,
) {
  const { workspaceId } = scope;
  const { workId, revision } = edit;
  const { packageVersion } = work;
  if (!usesDraftHistory(packageVersion)) return apply();

  const processing = deps.processing.in(tx).internal;
  const active = (await processing.agentRuns(workspaceId, workId)).find(
    ({ kind, status }) =>
      kind === 'analysis' && (status === 'queued' || status === 'running'),
  );
  if (!active) return apply();
  const ref = { workspaceId, workId, runId: active.id };
  const run = await processing.getAgentRun(ref);
  if (!run) throw new WorkError('REVISION_CONFLICT');
  await apply();
  const recorded = await deps.facts
    .in(tx)
    .revisions.recorded({ workspaceId, workId, packageVersion }, revision + 1);
  await requeueReviewedAnalysis(
    processing,
    ref,
    packageVersion,
    run.agentControl,
    {
      revision: revision + 1,
      inputRevision: work.inputRevision,
      ...(recorded && { previousRevision: revision }),
    },
  );
  await deps.works
    .in(tx)
    .internal.event(workspaceId, workId, 'processing.queued');
}
