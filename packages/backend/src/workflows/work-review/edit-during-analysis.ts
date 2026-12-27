import { usesDraftHistory } from '../../modules/facts';
import { WorkError, type WorkSummary } from '../../modules/works';
import type { WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';
import type { Tx } from '../../platform/transactions';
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
  const current = run.agentControl?.review;
  const recorded = await deps.facts
    .in(tx)
    .revisions.recorded({ workspaceId, workId, packageVersion }, revision + 1);
  const previousRevision =
    current?.previousRevision ?? (recorded ? revision : undefined);
  const changed = await processing.reviewAgentRun(ref, {
    packageVersion,
    ...run.agentControl,
    ...(run.agentControl?.resume && {
      resume: {
        ...run.agentControl.resume,
        revision: revision + 1,
        inputRevision: work.inputRevision,
      },
    }),
    review: {
      version: (current?.version ?? 0) + 1,
      messages: current?.messages ?? [],
      ...(previousRevision !== undefined && { previousRevision }),
    },
  });
  if (!changed) throw new WorkError('REVISION_CONFLICT');
  await deps.works
    .in(tx)
    .internal.event(workspaceId, workId, 'processing.queued');
}
