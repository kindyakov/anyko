import { z } from 'zod';

import type { Database } from '@anyko/database';

import { type Clock, systemClock } from '../../../platform/clock';
import { uuidV7 } from '../../../platform/ids';
import { transactionHandle, type Tx } from '../../../platform/transactions';
import {
  type AgentControl,
  agentControlSchema,
  type AgentRunRef,
  type ClaimedWorkRun,
  localSourceRevisionsSchema,
  type RunSourceRevision,
  sourceRevisionsSchema,
  stepOutputSchema,
  type WorkProcessingStore,
  workRunSchema,
} from '../application/work-ports';

import {
  activeAttempt,
  claimRun,
  finishRun,
  type RunConnection,
} from './run-engine';

type Connection = RunConnection &
  Pick<Database, 'runStep' | 'workAgentThread' | 'workRunCommand'>;
export async function eraseWorkAgentThreads(
  db: Pick<Database, 'workAgentThread'>,
  workspaceId: string,
  threadIds: string[],
) {
  if (threadIds.length)
    await db.workAgentThread.deleteMany({
      where: { workspaceId, id: { in: threadIds } },
    });
}

const pipelineKinds = ['work.analysis', 'work.generation'];
const workKinds = [...pipelineKinds, 'work.chat'];
const agentKinds = ['work.analysis', 'work.chat'];

const agentRunWhere = ({ workspaceId, workId, runId }: AgentRunRef) => ({
  workspaceId,
  workId,
  id: runId,
  kind: { in: agentKinds },
});
const workKind = (kind: string) =>
  z.enum(['analysis', 'generation', 'chat']).parse(kind.slice('work.'.length));
export function createWorkProcessingStore(
  db: Connection & Partial<Pick<Database, '$transaction'>>,
  deps: { newId(): string; clock: Clock } = {
    newId: uuidV7,
    clock: systemClock,
  },
): WorkProcessingStore {
  const atomic = <T>(operation: (tx: Connection) => Promise<T>) =>
    db.$transaction ? db.$transaction(operation) : operation(db);
  const fence = async (
    tx: Connection,
    { snapshot: run, attemptToken }: ClaimedWorkRun,
  ) => {
    const now = deps.clock.now();
    const change = await tx.run.updateMany({
      where: {
        ...activeAttempt(run.workspaceId, run.id, attemptToken, now),
        kind: { in: workKinds },
      },
      data: { updatedAt: now },
    });
    if (change.count !== 1) throw new Error('STALE_WORK_ATTEMPT');
  };
  const requeue = (
    ref: AgentRunRef,
    agentControl: AgentControl,
    statuses: string[],
  ) =>
    atomic(async (tx) => {
      const result = await tx.run.updateMany({
        where: { ...agentRunWhere(ref), status: { in: statuses } },
        data: {
          status: 'queued',
          attemptToken: null,
          leaseUntil: null,
          agentControl,
          errorCode: null,
        },
      });
      if (result.count !== 1) return false;
      await tx.runOutbox.update({
        where: {
          workspaceId_runId: { workspaceId: ref.workspaceId, runId: ref.runId },
        },
        data: { deliveredAt: null, leaseToken: null, leaseUntil: null },
      });
      return true;
    });
  return {
    async analyzedSources(workspaceId, workId) {
      const runs = await db.run.findMany({
        where: {
          workspaceId,
          workId,
          kind: 'work.analysis',
          status: { in: ['succeeded', 'partial'] },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { sourceRevisions: true },
      });
      const latest = new Map<string, RunSourceRevision>();
      for (const { sourceRevisions } of runs) {
        for (const source of sourceRevisionsSchema.parse(
          sourceRevisions ?? [],
        )) {
          if (source.revision !== null && !latest.has(source.documentId))
            latest.set(source.documentId, source);
        }
      }
      return [...latest.values()];
    },
    async commandReceipt(key) {
      const row = await db.workRunCommand.findUnique({
        where: { workspaceId_kind_key: key },
      });
      if (!row) return null;
      const run = await db.run.findFirst({
        where: {
          workspaceId: key.workspaceId,
          workId: row.workId,
          id: row.runId,
        },
        select: { generationId: true },
      });
      return {
        ...key,
        workId: row.workId,
        fingerprint: row.fingerprint,
        runId: row.runId,
        runAvailable: Boolean(run),
        generationId: run?.generationId ?? null,
      };
    },
    async rememberCommand(receipt) {
      const result = await db.workRunCommand.createMany({
        data: [receipt],
        skipDuplicates: true,
      });
      return result.count === 1;
    },
    async getAgentRun(ref) {
      const row = await db.run.findFirst({ where: agentRunWhere(ref) });
      return (
        row && {
          id: row.id,
          status: workRunSchema.shape.status.parse(row.status),
          kind: z.enum(['work.analysis', 'work.chat']).parse(row.kind),
          documentIds: z.array(z.uuid()).parse(row.documentIds),
          sourceRevisions: sourceRevisionsSchema.parse(
            row.sourceRevisions ?? [],
          ),
          settingsRevision: row.settingsRevision,
          actorId: row.initiatedBy,
          ...(row.agentControl && {
            agentControl: agentControlSchema.parse(row.agentControl),
          }),
        }
      );
    },
    async agentRuns(workspaceId, workId) {
      const rows = await db.run.findMany({
        where: {
          workspaceId,
          workId,
          kind: { in: agentKinds },
          status: { in: ['queued', 'running', 'waiting', 'stopped'] },
        },
        include: { outbox: { select: { waitingForSources: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      return rows.map(({ id, kind, status, outbox, agentControl }) => {
        const control = agentControl
          ? agentControlSchema.parse(agentControl)
          : undefined;
        return {
          id,
          kind: z.enum(['analysis', 'chat']).parse(workKind(kind)),
          status: z
            .enum(['queued', 'running', 'stopped', 'waiting'])
            .parse(status),
          waitingForSources: outbox?.waitingForSources ?? false,
          ...(control?.wait && !control.resume && { wait: control.wait }),
        };
      });
    },
    async agentClarifications(workspaceId, workId, runIds) {
      if (!runIds.length) return new Map();
      const rows = await db.run.findMany({
        where: {
          workspaceId,
          workId,
          kind: 'work.analysis',
          id: { in: runIds },
        },
        select: { id: true, agentControl: true },
      });
      return new Map(
        rows.flatMap(({ id, agentControl }) => {
          const messages = agentControl
            ? agentControlSchema.parse(agentControl).review?.messages
            : undefined;
          return messages?.length ? [[id, messages] as const] : [];
        }),
      );
    },
    async stopAgentRun(ref, agentControl) {
      const result = await db.run.updateMany({
        where: { ...agentRunWhere(ref), status: { in: ['queued', 'running'] } },
        data: {
          status: 'stopped',
          attemptToken: null,
          leaseUntil: null,
          agentControl,
        },
      });
      return result.count === 1;
    },
    resumeAgentRun: (ref, agentControl) =>
      requeue(ref, agentControl, ['stopped', 'waiting']),
    reviewAgentRun: (ref, agentControl) =>
      requeue(ref, agentControl, ['queued', 'running']),
    async waitingAnalyses() {
      const rows = await db.run.findMany({
        where: {
          kind: 'work.analysis',
          status: 'queued',
          outbox: { waitingForSources: true },
          work: { deletedAt: null },
        },
        select: {
          id: true,
          workspaceId: true,
          workId: true,
          documentIds: true,
          sourceRevisions: true,
        },
      });
      return rows.flatMap(({ workId, documentIds, sourceRevisions, ...row }) =>
        workId
          ? [
              {
                ...row,
                workId,
                documentIds: z.array(z.uuid()).parse(documentIds),
                ...(sourceRevisions && {
                  sourceRevisions: sourceRevisionsSchema.parse(sourceRevisions),
                }),
              },
            ]
          : [],
      );
    },
    async releaseAnalysis(workspaceId, runId, revisions) {
      return atomic(async (tx) => {
        const changed = await tx.runOutbox.updateMany({
          where: {
            workspaceId,
            runId,
            waitingForSources: true,
            run: { status: 'queued' },
          },
          data: { waitingForSources: false },
        });
        if (changed.count !== 1) return false;
        await tx.run.update({
          where: { workspaceId_id: { workspaceId, id: runId } },
          data: { sourceRevisions: revisions },
        });
        return true;
      });
    },
    async start(input) {
      await db.run.create({
        data: {
          id: input.id,
          workspaceId: input.workspaceId,
          workId: input.workId,
          kind: `work.${input.kind}`,
          inputRevision: input.inputRevision,
          automaticUpload: input.automaticUpload ?? false,
          ...(input.agentControl && { agentControl: input.agentControl }),
          settingsRevision: input.settingsRevision,
          generationId: input.generationId,
          documentIds: input.documentIds,
          ...(input.localSourceRevisions && {
            localSourceRevisions: input.localSourceRevisions,
          }),
          modelSnapshot: input.modelSnapshot,
          initiatedBy: input.actorId,
          correlationId: input.correlationId,
          ...(input.sourceRevisions && {
            sourceRevisions: input.sourceRevisions,
          }),
          outbox: {
            create: {
              id: deps.newId(),
              waitingForSources: input.waitForSources ?? false,
            },
          },
        },
      });
    },
    async claim(workspaceId, id, attemptToken, leaseUntil) {
      const row = await atomic((tx) =>
        claimRun(tx, {
          workspaceId,
          id,
          attemptToken,
          kinds: workKinds,
          leaseUntil,
        }),
      );
      if (!row?.workId || row.inputRevision === null) return null;
      return {
        attemptToken,
        snapshot: {
          id: row.id,
          attempts: row.attempts,
          actorId: row.initiatedBy,
          workspaceId,
          workId: row.workId,
          kind: workKind(row.kind),
          inputRevision: row.inputRevision,
          automaticUpload: row.automaticUpload,
          ...(row.agentControl && {
            agentControl: agentControlSchema.parse(row.agentControl),
          }),
          settingsRevision: row.settingsRevision,
          generationId: row.generationId,
          documentIds: z.array(z.uuid()).parse(row.documentIds),
          localSourceRevisions: localSourceRevisionsSchema.parse(
            row.localSourceRevisions ?? [],
          ),
          ...(row.sourceRevisions && {
            sourceRevisions: sourceRevisionsSchema.parse(row.sourceRevisions),
          }),
          correlationId: row.correlationId,
        },
      };
    },
    async active(workspaceId, workId, kind) {
      return (
        (await db.run.count({
          where: {
            workspaceId,
            workId,
            ...(kind === 'chat' && { kind: 'work.chat' }),
            status: { in: ['queued', 'running'] },
          },
        })) > 0
      );
    },
    async activeChatId(workspaceId, workId) {
      const run = await db.run.findFirst({
        where: {
          workspaceId,
          workId,
          kind: 'work.chat',
          status: { in: ['queued', 'running'] },
        },
        select: { id: true },
      });
      return run?.id ?? null;
    },
    fence: (run) => fence(db, run),
    async valid({ snapshot: run, attemptToken }) {
      return (
        (await db.run.count({
          where: {
            ...activeAttempt(
              run.workspaceId,
              run.id,
              attemptToken,
              deps.clock.now(),
            ),
            kind: { in: workKinds },
          },
        })) === 1
      );
    },
    async finish(
      { snapshot: run, attemptToken },
      { status, errorCode, agentControl },
    ) {
      return (
        (await finishRun(db, {
          workspaceId: run.workspaceId,
          id: run.id,
          attemptToken,
          kinds: workKinds,
          now: deps.clock.now(),
          outcome: {
            status,
            errorCode: errorCode ?? null,
            ...(agentControl && { agentControl }),
          },
        })) !== null
      );
    },
    async step(claim, input) {
      await atomic(async (tx) => {
        await fence(tx, claim);
        const run = claim.snapshot;
        const documentId = input.documentId ?? '';
        const data = {
          status: input.status,
          errorCode: input.errorCode ?? null,
          ...(input.usage ? { usage: input.usage } : {}),
          ...(input.output
            ? { output: stepOutputSchema.parse(input.output) }
            : {}),
        };
        await tx.runStep.upsert({
          where: {
            workspaceId_runId_stage_documentId: {
              workspaceId: run.workspaceId,
              runId: run.id,
              stage: input.stage,
              documentId,
            },
          },
          update: data,
          create: {
            id: deps.newId(),
            workspaceId: run.workspaceId,
            runId: run.id,
            stage: input.stage,
            documentId,
            ...data,
          },
        });
      });
    },
    async cached(run, documentId, key) {
      const row = await db.runStep.findFirst({
        where: {
          workspaceId: run.workspaceId,
          documentId,
          stage: key.stage,
          status: { in: ['succeeded', 'skipped'] },
          output: { path: ['sourceDigest'], equals: key.sourceDigest },
          ...(key.stage === 'extraction' && {
            AND: {
              output: { path: ['stageRevision'], equals: key.stageRevision },
            },
          }),
          run: {
            workId: run.workId,
            kind: 'work.analysis',
            settingsRevision: run.settingsRevision,
          },
        },
        orderBy: { updatedAt: 'desc' },
      });
      return row?.output ? stepOutputSchema.parse(row.output) : null;
    },
    async analysisCheckpoint(run) {
      const row = await db.runStep.findUnique({
        where: {
          workspaceId_runId_stage_documentId: {
            workspaceId: run.workspaceId,
            runId: run.id,
            stage: 'reconciliation',
            documentId: '',
          },
        },
        select: { output: true },
      });
      return row?.output ? stepOutputSchema.parse(row.output) : null;
    },
    async sourceVisuals(workspaceId, workId, documentId, sourceDigest) {
      const row = await db.runStep.findFirst({
        where: {
          workspaceId,
          documentId,
          stage: 'vision',
          status: 'succeeded',
          run: { workId, kind: 'work.analysis' },
          OR: [
            { output: { path: ['sourceDigest'], equals: sourceDigest } },
            {
              output: {
                path: ['sourceDigest'],
                string_ends_with: `:${sourceDigest}`,
              },
            },
          ],
        },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        select: { output: true },
      });
      return row?.output ? stepOutputSchema.parse(row.output).visuals : [];
    },
    async sourceCoverage(workspaceId, workId, runId) {
      const rows = await db.runStep.findMany({
        where: {
          workspaceId,
          stage: 'source-coverage',
          run: {
            workId,
            ...(runId ? { id: runId } : { kind: 'work.analysis' }),
          },
        },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        distinct: ['documentId'],
        select: { output: true },
      });
      return rows.flatMap(({ output }) => {
        const coverage = stepOutputSchema.parse(output).sourceCoverage;
        return coverage == null ? [] : [coverage];
      });
    },
    async list(workspaceId, workId) {
      return (
        await db.run.findMany({
          where: { workspaceId, workId, kind: { in: pipelineKinds } },
          include: {
            steps: {
              where: { stage: { not: 'source-coverage' } },
              orderBy: { updatedAt: 'asc' },
            },
          },
          orderBy: { createdAt: 'desc' },
          take: 20,
        })
      ).map((row) =>
        workRunSchema.parse({
          ...row,
          kind: workKind(row.kind),
          steps: row.steps.map((step) => ({
            ...step,
            documentId: step.documentId || null,
            visuals: step.output
              ? stepOutputSchema.parse(step.output).visuals
              : [],
          })),
          createdAt: row.createdAt.toISOString(),
        }),
      );
    },
    async cancel(workspaceId, workId) {
      await db.run.updateMany({
        where: {
          workspaceId,
          workId,
          status: { in: ['queued', 'running', 'waiting', 'stopped'] },
        },
        data: { status: 'cancelled', attemptToken: null, leaseUntil: null },
      });
    },
    async erase(workspaceId, workId) {
      await db.run.deleteMany({ where: { workspaceId, workId } });
    },
    async thread(workspaceId, workId, id) {
      await db.workAgentThread.create({ data: { id, workspaceId, workId } });
    },
    async threads(workspaceId, workId) {
      return (
        await db.workAgentThread.findMany({
          where: { workspaceId, workId },
          select: { id: true },
        })
      ).map((row) => row.id);
    },
    async eraseThreads(workspaceId, workId) {
      await db.workAgentThread.deleteMany({ where: { workspaceId, workId } });
    },
  };
}

// Запуски внутри транзакции действия: токен превращается в клиент транзакции драйвера.
export function workProcessingStoreFor(tx: Tx): WorkProcessingStore {
  return createWorkProcessingStore(transactionHandle<Connection>(tx));
}
