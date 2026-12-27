import type { WorkspaceActorScope } from '../../modules/access';
import { usesDraftHistory } from '../../modules/facts';
import { WorkError } from '../../modules/works';
import { AppError } from '../../platform/errors';
import type { WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';
import { changeWork } from '../change-work';
import { requeueReviewedAnalysis } from '../requeue-reviewed-analysis';
import type { WorkDependencies } from '../work-dependencies';
import { workRunRequest } from '../work-run-request';

export async function clarifyWorkAnalysis(
  deps: Pick<
    WorkDependencies,
    'agents' | 'locks' | 'processing' | 'uow' | 'works'
  >,
  actorScope: WorkspaceActorScope,
  scope: WorkspaceScope,
  input: {
    workId: WorkId;
    runId: string;
    userText: string;
    requestKey?: string | undefined;
  },
) {
  const { workspaceId } = scope;
  const { workId, runId } = input;
  const userText = input.userText.trim();
  if (!userText || userText.length > 6000)
    throw new WorkError('INVALID_WORK_INPUT');
  const command = input.requestKey
    ? await workRunRequest(
        deps.processing,
        { workspaceId, workId, kind: 'chat', key: input.requestKey },
        { runId, userText },
      )
    : undefined;
  await changeWork(
    deps,
    scope,
    {
      workId,
      command: 'edit',
      event: 'processing.queued',
      replay: async () => Boolean(await command?.replay()),
    },
    ({ work }) =>
      async (tx) => {
        const actor = await actorScope(workspaceId, scope.userId, tx);
        if (!actor) throw new AppError('FORBIDDEN', 'forbidden');
        actor.require('works.edit');
        const ports = deps.processing.in(tx);
        const ref = { workspaceId, workId, runId };
        const run = await ports.internal.getAgentRun(ref);
        if (!run) throw new WorkError('NOT_FOUND');
        if (
          run.kind !== 'work.analysis' ||
          !usesDraftHistory(work.packageVersion) ||
          (run.status !== 'queued' && run.status !== 'running')
        )
          throw new WorkError('REVISION_CONFLICT');
        const version = await requeueReviewedAnalysis(
          ports.internal,
          ref,
          work.packageVersion,
          run.agentControl,
        );
        const agents = deps.agents.in(tx).internal;
        const session = await agents.ensure(workspaceId, workId);
        await agents.history.saveLawyerMessage(
          { ...ref, sessionId: session.id },
          { kind: 'clarification', version, text: userText },
        );
        // A retry after a lost HTTP response must find the same accepted order.
        await command?.remember(ports, runId);
      },
  );
  return { runId, status: 'queued' as const };
}
