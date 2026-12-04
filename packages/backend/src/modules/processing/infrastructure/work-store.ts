import { z } from 'zod';

import type { Database } from '@anyko/database';

import { type Clock, systemClock } from '#backend/platform/clock';
import { uuidV7 } from '#backend/platform/ids';
import {
  transactionHandle,
  type Tx,
} from '#backend/platform/transactions/index';

import {
  type ClaimedWorkRun,
  stepOutputV1Schema,
  type WorkProcessingStore,
  workRunSchema,
} from '../application/work-ports';

import {
  activeAttempt,
  claimRun,
  finishRun,
  type RunConnection,
} from './run-engine';

type Connection = RunConnection & Pick<Database, 'runStep'>;

const pipelineKinds = ['work.analysis', 'work.generation'];
const workKinds = [...pipelineKinds, 'work.chat'];
const isSourceStage = (stage: string) =>
  stage === 'vision' || stage === 'extraction';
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
  return {
    async latestAnalysisRecovery(workspaceId, workId) {
      const row = await db.run.findFirst({
        where: { workspaceId, workId, kind: 'work.analysis' },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          status: true,
          inputRevision: true,
          documentIds: true,
          automaticUpload: true,
        },
      });
      if (
        !row ||
        row.inputRevision === null ||
        !['partial', 'failed', 'cancelled'].includes(row.status)
      )
        return null;
      const documentIds = z.array(z.uuid()).safeParse(row.documentIds);
      if (!documentIds.success) return null;
      return {
        inputRevision: row.inputRevision,
        automaticUpload: row.automaticUpload,
        documentIds: documentIds.data,
      };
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
          settingsRevision: input.settingsRevision,
          generationId: input.generationId,
          documentIds: input.documentIds,
          modelSnapshot: input.modelSnapshot,
          initiatedBy: input.actorId,
          correlationId: input.correlationId,
          outbox: { create: { id: deps.newId() } },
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
          workspaceId,
          workId: row.workId,
          kind: workKind(row.kind),
          inputRevision: row.inputRevision,
          automaticUpload: row.automaticUpload,
          settingsRevision: row.settingsRevision,
          generationId: row.generationId,
          documentIds: z.array(z.uuid()).parse(row.documentIds),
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
    async finish({ snapshot: run, attemptToken }, { status, errorCode }) {
      return (
        (await finishRun(db, {
          workspaceId: run.workspaceId,
          id: run.id,
          attemptToken,
          kinds: workKinds,
          now: deps.clock.now(),
          outcome: { status, errorCode: errorCode ?? null },
        })) !== null
      );
    },
    async step(claim, input) {
      await atomic(async (tx) => {
        await fence(tx, claim);
        const run = claim.snapshot;
        const documentId = input.documentId ?? '';
        const output =
          input.output && isSourceStage(input.stage)
            ? stepOutputV1Schema.parse(input.output)
            : input.output;
        const data = {
          status: input.status,
          errorCode: input.errorCode ?? null,
          ...(input.usage ? { usage: input.usage } : {}),
          ...(output ? { output } : {}),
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
    async cached(run, documentId, stage, sourceDigest) {
      const row = await db.runStep.findFirst({
        where: {
          workspaceId: run.workspaceId,
          documentId,
          stage,
          status: { in: ['succeeded', 'skipped'] },
          output: { path: ['sourceDigest'], equals: sourceDigest },
          run: {
            workId: run.workId,
            settingsRevision: run.settingsRevision,
          },
        },
        orderBy: { updatedAt: 'desc' },
      });
      return row?.output ? stepOutputV1Schema.parse(row.output) : null;
    },
    async stepOutput(run, stage, documentId = '') {
      const row = await db.runStep.findUnique({
        where: {
          workspaceId_runId_stage_documentId: {
            workspaceId: run.workspaceId,
            runId: run.id,
            stage,
            documentId,
          },
        },
        select: { output: true },
      });
      return row?.output ?? null;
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
      return row?.output ? stepOutputV1Schema.parse(row.output).visuals : [];
    },
    async list(workspaceId, workId) {
      return (
        await db.run.findMany({
          where: { workspaceId, workId, kind: { in: pipelineKinds } },
          include: { steps: { orderBy: { updatedAt: 'asc' } } },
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
            visuals:
              step.output && isSourceStage(step.stage)
                ? stepOutputV1Schema.parse(step.output).visuals
                : [],
          })),
          createdAt: row.createdAt.toISOString(),
        }),
      );
    },
    async cancel(workspaceId, workId) {
      await db.run.updateMany({
        where: { workspaceId, workId, status: { in: ['queued', 'running'] } },
        data: { status: 'cancelled', attemptToken: null, leaseUntil: null },
      });
    },
    async erase(workspaceId, workId) {
      await db.run.deleteMany({ where: { workspaceId, workId } });
    },
  };
}

// Запуски внутри транзакции действия: токен превращается в клиент транзакции драйвера.
export function workProcessingStoreFor(tx: Tx): WorkProcessingStore {
  return createWorkProcessingStore(transactionHandle<Connection>(tx));
}
