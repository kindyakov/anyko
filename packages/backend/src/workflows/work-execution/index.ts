import { LlmError } from '@anyko/llm';

import type { WorkspaceActorScope } from '../../modules/access';
import type { ExecutionScope } from '../../modules/processing';
import { type SubscribeDatabaseEvents, WorkError } from '../../modules/works';
import { isAppError } from '../../platform/errors';
import type { RunPolicy } from '../../platform/jobs';
import { createWorkAnalysis } from '../work-analysis';
import { createWorkChatRun } from '../work-chat/run-chat';
import type { WorkDependencies } from '../work-dependencies';
import { createWorkGenerationRun } from '../work-generation/run-generation';

import { logWorkFailure } from './failure';
import { isAgentResumeCurrent } from './run-state';

// Исполнение запуска работы: захват попытки, блокировки, выбор анализа или генерации и итог при сбое.
export function createWorkExecution(
  deps: WorkDependencies,
  actorScope: WorkspaceActorScope,
  subscribe: SubscribeDatabaseEvents,
) {
  const analysis = createWorkAnalysis(deps, actorScope);
  const chat = createWorkChatRun(deps, actorScope);
  const generation = createWorkGenerationRun(deps);

  return async (
    { workspaceId, runId }: ExecutionScope,
    signal: AbortSignal,
    connection: RunPolicy['connection'],
  ) => {
    await deps.locks.run(
      `work-run:${workspaceId}:${runId}`,
      async (lockSignal) => {
        const attempt = await deps.processing.claimAttempt(workspaceId, runId);
        if (!attempt) return;
        const { run } = attempt;
        deps.logger.info({
          event: 'work_started',
          jobId: run.id,
          jobType: run.kind,
          correlationId: run.correlationId,
        });
        const timeoutMs = 1_500_000;
        const deadline = Date.now() + timeoutMs;
        const stopped = new AbortController();
        const checkFailed = new Error('WORK_ATTEMPT_CHECK_FAILED');
        let observing = true;
        const unsubscribe =
          run.kind === 'generation'
            ? undefined
            : subscribe((event) => {
                if (
                  event !== null &&
                  (event === 'unavailable' ||
                    event.kind !== 'work' ||
                    event.workspaceId !== workspaceId ||
                    event.workId !== run.workId ||
                    (event.eventKind !== 'processing.stopped' &&
                      event.eventKind !== 'processing.queued' &&
                      event.eventKind !== 'sources.deleting'))
                )
                  return;
                void attempt.assertCurrent().catch((error: unknown) => {
                  if (!observing || stopped.signal.aborted) return;
                  if (
                    error instanceof Error &&
                    error.message === 'STALE_WORK_ATTEMPT'
                  ) {
                    stopped.abort(error);
                    return;
                  }
                  stopped.abort(checkFailed);
                  logWorkFailure(deps.logger, run, error, {
                    code: 'WORK_ATTEMPT_CHECK_FAILED',
                    message: 'Не удалось проверить актуальность попытки.',
                    operation: 'work.attempt.check',
                    state: 'cancelled',
                  });
                });
              });
        const bounded = AbortSignal.any([
          stopped.signal,
          signal,
          lockSignal,
          AbortSignal.timeout(timeoutMs),
        ]);
        const execute = async () => {
          if (run.agentControl?.resume) {
            const work = await deps.works.internal.get(workspaceId, run.workId);
            if (!isAgentResumeCurrent(run, work))
              throw new WorkError('REVISION_CONFLICT');
          }
          if ((run.kind !== 'generation') !== (connection === 'required'))
            throw new Error('RUN_CONNECTION_POLICY_MISMATCH');
          if (run.kind === 'chat') return chat(attempt, bounded);
          if (run.kind === 'generation') return generation(attempt, bounded);
          return analysis(
            attempt,
            bounded,
            (revision) =>
              deps.connections.internal.connection(run.workspaceId, revision),
            deadline,
          );
        };
        const guarded = (index: number): Promise<void> => {
          const id = run.documentIds[index];
          return id
            ? deps.io.run(
                { kind: 'document', workspaceId, documentId: id },
                () => guarded(index + 1),
              )
            : execute();
        };
        try {
          await deps.io.run(
            { kind: 'work', workspaceId, workId: run.workId },
            () => guarded(0),
          );
        } catch (error) {
          const errorCode =
            error instanceof LlmError || isAppError(error)
              ? error.code
              : 'WORK_PROCESSING_FAILED';
          const finished = await attempt.finish(
            { status: bounded.aborted ? 'cancelled' : 'failed', errorCode },
            async (tx) => {
              if (run.generationId)
                await deps.generation
                  .in(tx)
                  .internal.fail(workspaceId, run.generationId);
              await deps.works
                .in(tx)
                .internal.event(workspaceId, run.workId, 'processing.failed');
            },
          );
          if (!finished || bounded.reason === checkFailed) return;
          logWorkFailure(deps.logger, run, error, {
            code: errorCode,
            message: 'Не удалось завершить обработку работы.',
            operation: `work.${run.kind}`,
            state: bounded.aborted ? 'cancelled' : 'failed',
          });
        } finally {
          observing = false;
          unsubscribe?.();
        }
      },
    );
  };
}
