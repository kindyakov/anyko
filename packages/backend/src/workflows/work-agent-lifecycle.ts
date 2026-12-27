import type { WorkspaceActorScope } from '../modules/access';
import { usesDraftHistory } from '../modules/facts';
import { WorkError } from '../modules/works';
import { AppError } from '../platform/errors';
import type { WorkId } from '../platform/ids';
import type { WorkspaceScope } from '../platform/scope/workspace-scope';
import type { Tx } from '../platform/transactions';

import { requireIdleWork } from './work-command-guards';
import type { WorkDependencies } from './work-dependencies';
import { requireCleanSources, requireWork, workLockKey } from './work-guards';
import { workRunRequest } from './work-run-request';

type Target = { workId: WorkId; runId: string; requestKey?: string };

export function createWorkAgentLifecycle(
  deps: Pick<
    WorkDependencies,
    'agents' | 'locks' | 'works' | 'processing' | 'uow' | 'connections'
  >,
  actorScope: WorkspaceActorScope,
) {
  function change<T>(
    scope: WorkspaceScope,
    { workId, runId }: Target,
    apply: (context: {
      ref: { workspaceId: string; workId: WorkId; runId: string };
      work: Awaited<ReturnType<typeof requireWork>>;
      tx: Tx;
    }) => Promise<T>,
  ) {
    scope.require('works.edit');
    const { workspaceId } = scope;
    const ref = { workspaceId, workId, runId };
    return deps.locks.run(workLockKey(workspaceId, workId), async (signal) => {
      const work = await requireWork(deps.works.queries, scope, workId);
      if (!usesDraftHistory(work.packageVersion))
        throw new WorkError('INVALID_WORK_INPUT');
      return deps.uow.run(async (tx) => {
        const currentScope = await actorScope(workspaceId, scope.userId, tx);
        if (!currentScope) throw new AppError('FORBIDDEN', 'forbidden');
        currentScope.require('works.edit');
        await deps.works
          .in(tx)
          .internal.lockRevision(workspaceId, workId, work.revision);
        return apply({ ref, work, tx });
      }, signal);
    });
  }

  return {
    stop: (scope: WorkspaceScope, input: Target) =>
      change(scope, input, async ({ ref, work, tx }) => {
        const ports = deps.processing.in(tx);
        const command = input.requestKey
          ? await workRunRequest(
              ports,
              {
                workspaceId: ref.workspaceId,
                workId: ref.workId,
                kind: 'stop',
                key: input.requestKey,
              },
              { runId: ref.runId },
            )
          : undefined;
        const response = { runId: ref.runId, status: 'stopped' as const };
        if (await command?.replay()) return response;
        const processing = ports.internal;
        const run = await processing.getAgentRun(ref);
        if (!run) throw new WorkError('NOT_FOUND');
        if (run.status !== 'stopped') {
          const stopped = await processing.stopAgentRun(ref, {
            packageVersion: work.packageVersion,
            ...run.agentControl,
          });
          if (!stopped) throw new WorkError('REVISION_CONFLICT');
          await deps.works
            .in(tx)
            .internal.event(ref.workspaceId, ref.workId, 'processing.stopped');
        }
        await command?.remember(ports, ref.runId);
        return response;
      }),
    resume: (
      scope: WorkspaceScope,
      input: Target & { revision: number; answer?: string },
    ) =>
      change(scope, input, async ({ ref, work, tx }) => {
        const ports = deps.processing.in(tx);
        const command = input.requestKey
          ? await workRunRequest(
              ports,
              {
                workspaceId: ref.workspaceId,
                workId: ref.workId,
                kind: 'resume',
                key: input.requestKey,
              },
              {
                runId: ref.runId,
                revision: input.revision,
                answer: input.answer,
              },
            )
          : undefined;
        const response = { runId: ref.runId, status: 'queued' as const };
        if (await command?.replay()) return response;
        if (input.revision !== work.revision)
          throw new WorkError('REVISION_CONFLICT');
        await requireCleanSources(deps.works.in(tx).queries, scope, ref.workId);
        const processing = ports.internal;
        const run = await processing.getAgentRun(ref);
        if (!run) throw new WorkError('NOT_FOUND');
        if (
          run.agentControl?.packageVersion !== work.packageVersion ||
          (run.status !== 'stopped' && run.status !== 'waiting')
        )
          throw new WorkError('REVISION_CONFLICT');
        if (run.kind === 'work.chat') {
          const chat = await deps.agents.in(tx).internal.chat.get(ref);
          if (!chat) throw new WorkError('NOT_FOUND');
          if (chat.editTarget && chat.editTarget.revision !== work.revision)
            throw new WorkError('REVISION_CONFLICT');
        }
        const originalActor = await actorScope(
          ref.workspaceId,
          run.actorId,
          tx,
        );
        if (!originalActor) throw new AppError('FORBIDDEN', 'forbidden');
        originalActor.require('works.edit');
        await deps.connections.internal.connection(
          ref.workspaceId,
          run.settingsRevision,
        );
        const documents = await deps.works
          .in(tx)
          .internal.documents(ref.workspaceId, ref.workId);
        const links = new Map(
          documents
            .filter(({ deleted }) => !deleted)
            .map((link) => [link.id, link.ocrRevision]),
        );
        if (
          run.documentIds.some((id) => !links.has(id)) ||
          run.sourceRevisions.some(
            ({ documentId, revision }) =>
              revision !== null && links.get(documentId) !== revision,
          )
        )
          throw new WorkError('REVISION_CONFLICT');
        requireIdleWork(await processing.active(ref.workspaceId, ref.workId));
        const answer = input.answer?.trim();
        if (
          (run.status === 'waiting') !== Boolean(answer) ||
          (answer && answer.length > 4000)
        )
          throw new WorkError('INVALID_WORK_INPUT');
        let answerEventId: string | undefined;
        if (answer) {
          const agents = deps.agents.in(tx).internal;
          const session = await agents.get(ref.workspaceId, ref.workId);
          if (!session || !run.agentControl.wait)
            throw new WorkError('REVISION_CONFLICT');
          answerEventId = await agents.history.saveLawyerMessage(
            { ...ref, sessionId: session.id },
            { kind: 'answer', text: answer },
          );
        }
        const resumed = await processing.resumeAgentRun(ref, {
          ...run.agentControl,
          resume: {
            ...run.agentControl.resume,
            revision: input.revision,
            ...(run.kind === 'work.analysis' && {
              inputRevision: work.inputRevision,
            }),
            ...(answerEventId && { answerEventId }),
          },
        });
        if (!resumed) throw new WorkError('REVISION_CONFLICT');
        await deps.works
          .in(tx)
          .internal.event(ref.workspaceId, ref.workId, 'processing.queued');
        await command?.remember(ports, ref.runId);
        return response;
      }),
  };
}

export type WorkAgentLifecycle = ReturnType<typeof createWorkAgentLifecycle>;
