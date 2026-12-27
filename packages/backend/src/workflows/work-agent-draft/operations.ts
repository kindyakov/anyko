import { isDeepStrictEqual } from 'node:util';

import { applyAgentDraftOperation, type WorkFacts } from '../../modules/facts';
import type { AgentWait, WorkAttempt } from '../../modules/processing';
import { WorkError, type WorkSummary } from '../../modules/works';
import type { Tx } from '../../platform/transactions';
import type { AgentDraftTarget } from '../../profiles/agent-draft-target';
import type { WorkDependencies } from '../work-dependencies';
import { analysisContextRevision } from '../work-execution/run-state';
import { guardWorkRevision, workLockKey } from '../work-guards';

import {
  draftCheckpointOutput,
  type DraftModelAnswer,
  type DraftOperationCall,
  type DraftOperationsCheckpoint,
} from './checkpoint';

type AttemptWrite = Parameters<Parameters<WorkAttempt['write']>[0]>[1];

function parseOperation(input: string): unknown {
  try {
    return JSON.parse(input) as unknown;
  } catch {
    return null;
  }
}

export function createDraftExecution(
  deps: WorkDependencies,
  input: Omit<
    Parameters<typeof applyAgentDraftOperation>[2],
    'target' | 'runId' | 'revision' | 'newId'
  > & {
    editTarget?: AgentDraftTarget;
    visualReads(): NonNullable<DraftOperationsCheckpoint['visualReads']>;
    unreadable?: readonly string[];
    attempt: WorkAttempt;
    work: WorkSummary;
    facts: WorkFacts;
    sessionId: string;
    actorId: string;
    signal: AbortSignal;
    assertCurrent(): Promise<void>;
    authorize(tx: Tx): Promise<unknown>;
    afterPublication?(
      tx: Tx,
      answer: DraftModelAnswer,
      outcomes: DraftOperationsCheckpoint['outcomes'],
    ): Promise<void>;
  },
  initial: DraftOperationsCheckpoint,
) {
  const { attempt, work, signal } = input;
  const { run } = attempt;
  const workRef = { workspaceId: run.workspaceId, workId: run.workId };
  const ref = { ...workRef, runId: run.id, sessionId: input.sessionId };
  const { interactionId } = initial;
  const stage =
    run.kind === 'chat' ? ('chat' as const) : ('reconciliation' as const);
  if (
    work.revision !== initial.baseRevision ||
    work.packageVersion !== initial.packageVersion
  )
    throw new WorkError('REVISION_CONFLICT');

  let snapshot = initial;
  const batchOutcomes = new Map<
    string,
    DraftOperationsCheckpoint['outcomes'][number]
  >();
  const fenced = <T>(
    apply: (tx: Tx, write: AttemptWrite, revision: number) => Promise<T>,
  ) =>
    deps.locks.run(
      workLockKey(run.workspaceId, run.workId),
      async (lockSignal) => {
        await input.assertCurrent();
        const current = await deps.works.internal.get(
          run.workspaceId,
          run.workId,
        );
        if (!current) throw new WorkError('NOT_FOUND');
        if (
          current.packageVersion !== work.packageVersion ||
          (run.kind === 'analysis'
            ? analysisContextRevision(current) !== analysisContextRevision(work)
            : current.revision !== work.revision)
        )
          throw new WorkError('REVISION_CONFLICT');
        const guardedSignal = AbortSignal.any([signal, lockSignal]);
        return attempt.write(async (tx, write) => {
          await input.authorize(tx);
          await guardWorkRevision(
            deps.works.in(tx).internal,
            run,
            current.revision,
            guardedSignal,
          );
          return apply(tx, write, current.revision);
        }, guardedSignal);
      },
      signal,
    );

  const save = (write: AttemptWrite, next: DraftOperationsCheckpoint) =>
    write.step({
      stage: 'reconciliation',
      status: 'running',
      output: draftCheckpointOutput(next),
    });

  async function applyPending() {
    for (
      let position = snapshot.outcomes.length;
      position < snapshot.operations.length;
      position++
    ) {
      const call = snapshot.operations[position];
      if (!call) throw new Error('DRAFT_OPERATION_MISSING');
      await input.assertCurrent();
      const operation = parseOperation(call.input);
      const result = await applyAgentDraftOperation(snapshot.work, operation, {
        ...input,
        target: input.editTarget,
        runId: run.id,
        revision: work.revision + 1,
        reviewMaterialChanges: Boolean(run.agentControl?.materialChanges),
        newId: () => deps.newId(),
      });
      const outcome: DraftOperationsCheckpoint['outcomes'][number] =
        'errorCode' in result
          ? {
              position,
              status: 'rejected',
              errorCode: result.errorCode,
              ...('field' in result && { field: result.field }),
              ...('rowId' in result && { rowId: result.rowId }),
            }
          : {
              position,
              status: result.changed.length ? 'applied' : 'unchanged',
              fields: [...result.changed],
              ...('proposalRejection' in result && {
                proposalRejection: result.proposalRejection,
              }),
              ...('createdRows' in result && {
                createdRows: result.createdRows,
              }),
            };
      const next = {
        ...snapshot,
        work: 'facts' in result ? result.facts : snapshot.work,
        outcomes: [...snapshot.outcomes, outcome],
      };
      await fenced(async (tx, write) => {
        await save(write, next);
        await deps.agents
          .in(tx)
          .internal.history.record(ref)
          .tool({
            interactionId,
            stage,
            input: JSON.stringify({
              tool: 'applyDraftOperations',
              position,
              operation,
            }),
            output: JSON.stringify(outcome),
            status: outcome.status === 'rejected' ? 'failed' : 'succeeded',
            ...(outcome.errorCode && { errorCode: outcome.errorCode }),
          });
      });
      snapshot = next;
      batchOutcomes.set(call.toolCallId, outcome);
    }
  }

  return {
    applyPending,
    recovered() {
      const start = snapshot.batchStart ?? 0;
      const batch = snapshot.operations.slice(start);
      const uniqueIds = new Set(batch.map(({ toolCallId }) => toolCallId));
      return batch.map(({ toolCallId, input }, index) => {
        const position = start + index;
        const outcome = snapshot.outcomes[position];
        if (!outcome) throw new Error('DRAFT_OPERATION_NOT_RECORDED');
        return {
          toolCallId:
            uniqueIds.size === batch.length
              ? toolCallId
              : 'recovered-draft-operation-' + String(position),
          input: parseOperation(input),
          outcome,
        };
      });
    },
    async accept(calls: readonly DraftOperationCall[]) {
      if (!calls.length) return;
      if (snapshot.operations.length + calls.length > 100)
        throw new Error('DRAFT_OPERATIONS_LIMIT');
      const next = {
        ...snapshot,
        visualReads: input.visualReads(),
        batchStart: snapshot.operations.length,
        operations: [
          ...snapshot.operations,
          ...calls.map(({ toolCallId, input }) => ({ toolCallId, input })),
        ],
      };
      await fenced((_tx, write) => save(write, next));
      snapshot = next;
      batchOutcomes.clear();
      await applyPending();
    },
    outcome: (toolCallId: string) => batchOutcomes.get(toolCallId),
    currentFacts: () => Promise.resolve(snapshot.work),
    async pause(wait: AgentWait, usage: DraftModelAnswer['usage']) {
      const next = { ...snapshot, visualReads: input.visualReads() };
      await fenced(async (tx, write) => {
        await write.step({
          stage: 'reconciliation',
          status: 'running',
          usage,
          output: draftCheckpointOutput(next),
        });
        await write.finish({
          status: 'waiting',
          agentControl: {
            packageVersion: work.packageVersion,
            ...(run.agentControl?.review && {
              review: run.agentControl.review,
            }),
            ...(run.agentControl?.materialChanges && {
              materialChanges: run.agentControl.materialChanges,
            }),
            wait,
          },
        });
        await deps.works
          .in(tx)
          .internal.event(run.workspaceId, run.workId, 'processing.changed');
      });
    },
    async publish(response: DraftModelAnswer) {
      const next = { ...snapshot, response };
      await fenced((_tx, write) => save(write, next));
      snapshot = next;
      await fenced(async (tx, write, revision) => {
        const works = deps.works.in(tx).internal;
        const changed = !isDeepStrictEqual(input.facts, snapshot.work);
        if (changed) {
          await guardWorkRevision(works, run, revision, signal, 'draft');
          await deps.facts
            .in(tx)
            .revisions.publishAgent(workRef, input.facts, snapshot.work, {
              packageVersion: work.packageVersion,
              previousRevision: revision,
              authorKind: 'agent',
              actorId: input.actorId,
            });
        }
        await input.afterPublication?.(tx, response, snapshot.outcomes);
        const rejected = snapshot.outcomes.find(
          ({ status }) => status === 'rejected',
        );
        await deps.agents.in(tx).internal.history.outcome(ref, {
          interactionId,
          stage,
          status: rejected && !changed ? 'rejected' : 'accepted',
          output: JSON.stringify({
            summary: response.answer,
            outcomes: snapshot.outcomes,
            revision: changed ? revision + 1 : revision,
          }),
        });
        await write.step({
          stage: 'reconciliation',
          status: 'succeeded',
          usage: response.usage,
          output: draftCheckpointOutput(null),
        });
        await write.finish(
          rejected
            ? {
                status: changed ? 'partial' : 'failed',
                ...(rejected.errorCode && { errorCode: rejected.errorCode }),
              }
            : input.unreadable?.length
              ? { status: 'partial', errorCode: 'PARSING_FAILED' }
              : { status: 'succeeded' },
        );
        await works.event(
          run.workspaceId,
          run.workId,
          changed ? 'facts.changed' : 'processing.changed',
        );
      });
    },
  };
}
