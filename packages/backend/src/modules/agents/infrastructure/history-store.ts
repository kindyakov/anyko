import { z } from 'zod';

import type { Database } from '@anyko/database';
import { LlmError } from '@anyko/llm';
import type { Logger } from '@anyko/logger';

import {
  checklistChangeSchema,
  checklistWriteSchema,
  checklistWriteTool,
  fieldChangeSchema,
  fieldWriteSchema,
  fieldWriteTool,
} from '../application/chat';
import type { AgentHistoryStore } from '../application/history';

type HistoryDb = Pick<Database, 'workAgentEvent' | 'run'> &
  Partial<Pick<Database, '$transaction'>>;

const lawyerMessageStage = 'lawyer-message';
const clarificationPayload = z.strictObject({
  version: z.number().int().positive(),
  text: z.string().trim().min(1).max(6000),
});

const successfulWrite = (tool: string) => ({
  stage: 'chat',
  kind: 'tool',
  status: 'succeeded',
  input: { startsWith: `{"tool":"${tool}",` },
});

type WriteEvent = {
  stage: string;
  kind: string;
  status: string;
  input: string | null;
  output: string | null;
};

function readWriteReceipt<Args, Change>(
  tool: string,
  argsSchema: z.ZodType<Args>,
  changeSchema: z.ZodType<Change>,
  matches: (args: Args, change: Change) => boolean,
) {
  const criteria = successfulWrite(tool);
  const inputSchema = z.strictObject({
    tool: z.literal(tool),
    toolCallId: z.string().min(1),
    arguments: argsSchema,
  });
  return (event: WriteEvent) => {
    if (
      event.stage !== criteria.stage ||
      event.kind !== criteria.kind ||
      event.status !== criteria.status ||
      !event.input?.startsWith(criteria.input.startsWith) ||
      !event.output
    )
      return null;
    try {
      const input = inputSchema.parse(JSON.parse(event.input));
      const change = changeSchema.parse(JSON.parse(event.output));
      if (matches(input.arguments, change))
        return { toolCallId: input.toolCallId, args: input.arguments, change };
    } catch {
      return null;
    }
    return null;
  };
}

const fieldReceipt = readWriteReceipt(
  fieldWriteTool,
  fieldWriteSchema,
  fieldChangeSchema,
  (args, change) => change.field === args.field,
);
const checklistReceipt = readWriteReceipt(
  checklistWriteTool,
  checklistWriteSchema,
  checklistChangeSchema,
  (args, change) =>
    change.requirementKey === args.requirementKey &&
    change.documentId === args.documentId &&
    change.after === args.decision,
);

function usage(
  sums: {
    inputTokens: number | null;
    outputTokens: number | null;
    cachedInputTokens: number | null;
    reasoningTokens: number | null;
  },
  counts: { inputTokens: number; outputTokens: number; _all: number },
) {
  return {
    calls: counts._all,
    inputTokens: sums.inputTokens,
    outputTokens: sums.outputTokens,
    cachedInputTokens: sums.cachedInputTokens,
    reasoningTokens: sums.reasoningTokens,
    unknownInputCalls: counts._all - counts.inputTokens,
    unknownOutputCalls: counts._all - counts.outputTokens,
  };
}

type Usage = ReturnType<typeof usage>;
function sumKnown(left: number | null, right: number | null) {
  return left === null ? right : left + (right ?? 0);
}
function sumUsage(all: Usage[]) {
  return all.reduce<Usage>(
    (total, next) => ({
      calls: total.calls + next.calls,
      inputTokens: sumKnown(total.inputTokens, next.inputTokens),
      outputTokens: sumKnown(total.outputTokens, next.outputTokens),
      cachedInputTokens: sumKnown(
        total.cachedInputTokens,
        next.cachedInputTokens,
      ),
      reasoningTokens: sumKnown(total.reasoningTokens, next.reasoningTokens),
      unknownInputCalls: total.unknownInputCalls + next.unknownInputCalls,
      unknownOutputCalls: total.unknownOutputCalls + next.unknownOutputCalls,
    }),
    {
      calls: 0,
      inputTokens: null,
      outputTokens: null,
      cachedInputTokens: null,
      reasoningTokens: null,
      unknownInputCalls: 0,
      unknownOutputCalls: 0,
    },
  );
}

const totals = {
  _sum: {
    inputTokens: true,
    outputTokens: true,
    cachedInputTokens: true,
    reasoningTokens: true,
  },
  _count: { _all: true, inputTokens: true, outputTokens: true },
} as const;

export function createAgentHistoryStore(
  db: HistoryDb,
  newId: () => string,
  logger?: Pick<Logger, 'warn'>,
  maxProviderCalls?: number,
): AgentHistoryStore {
  return {
    async saveLawyerMessage(ref, { kind, ...message }) {
      const id = newId();
      await db.workAgentEvent.create({
        data: {
          id,
          ...ref,
          interactionId: id,
          stage: lawyerMessageStage,
          kind,
          status: 'accepted',
          input: JSON.stringify(message),
        },
        select: { id: true },
      });
      return id;
    },
    async clarifications(scope, runIds, throughVersion = Infinity) {
      if (!runIds.length) return new Map();
      const rows = await db.workAgentEvent.findMany({
        where: {
          ...scope,
          runId: { in: runIds },
          stage: lawyerMessageStage,
          kind: 'clarification',
        },
        select: { runId: true, input: true },
      });
      const messages = rows.map(({ runId, input }) => ({
        runId,
        ...clarificationPayload.parse(
          input === null ? null : JSON.parse(input),
        ),
      }));
      const byRun = new Map<string, string[]>();
      for (const { runId, version, text } of messages.sort(
        (a, b) => a.version - b.version,
      )) {
        if (version > throughVersion) continue;
        const previous = byRun.get(runId);
        if (previous) previous.push(text);
        else byRun.set(runId, [text]);
      }
      return byRun;
    },
    async lawyerAnswer(ref, id) {
      const row = await db.workAgentEvent.findFirst({
        where: { ...ref, id, stage: lawyerMessageStage, kind: 'answer' },
        select: { input: true },
      });
      return row?.input === undefined
        ? null
        : z
            .strictObject({ text: z.string().trim().min(1).max(4000) })
            .parse(row.input === null ? null : JSON.parse(row.input)).text;
    },
    record(ref) {
      return {
        async tool(event) {
          await db.workAgentEvent.create({
            data: { id: newId(), ...ref, ...event, kind: 'tool' },
            select: { id: true },
          });
        },
        observe:
          ({ imagePath, ...call }) =>
          async (input) => {
            const id = newId();
            const create = async (tx: Pick<HistoryDb, 'workAgentEvent'>) => {
              await tx.workAgentEvent.create({
                data: {
                  id,
                  ...ref,
                  ...call,
                  kind: 'provider',
                  status: 'running',
                  input: imagePath
                    ? JSON.stringify({
                        imagePath,
                        request: input ? (JSON.parse(input) as unknown) : null,
                      })
                    : input,
                },
                select: { id: true },
              });
            };
            if (maxProviderCalls === undefined) {
              await create(db);
            } else {
              if (!db.$transaction)
                throw new Error('PROVIDER_RESERVATION_REQUIRES_TRANSACTION');
              await db.$transaction(async (tx) => {
                const { workspaceId, workId, runId } = ref;
                const lock = `anyko:provider-calls:${workspaceId}:${runId}`;
                await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock}, 0))::text`;
                const used = await tx.workAgentEvent.count({
                  where: { workspaceId, workId, runId, kind: 'provider' },
                });
                if (used >= maxProviderCalls)
                  throw new LlmError('LLM_PROVIDER_CALL_LIMIT');
                await create(tx);
              });
            }
            return {
              async finish(result) {
                // Erasure cascades through the session. A late response cannot recreate it.
                try {
                  const { count } = await db.workAgentEvent.updateMany({
                    where: { id, ...ref },
                    data: result,
                  });
                  if (!count) throw new Error('PROVIDER_HISTORY_MISSING');
                } catch (error) {
                  logger?.warn({
                    event: 'work_agent_history_completion_failed',
                    jobId: ref.runId,
                    jobType: call.stage,
                    provider: call.provider,
                    model: call.model,
                  });
                  throw error;
                }
              },
              async release() {
                try {
                  await db.workAgentEvent.deleteMany({
                    where: { id, ...ref, status: 'running' },
                  });
                } catch (error) {
                  logger?.warn({
                    event: 'work_agent_history_reservation_release_failed',
                    jobId: ref.runId,
                    jobType: call.stage,
                    provider: call.provider,
                    model: call.model,
                  });
                  throw error;
                }
              },
            };
          },
      };
    },
    async outcome(ref, outcome) {
      await db.workAgentEvent.create({
        data: { id: newId(), ...ref, ...outcome, kind: 'decision' },
        select: { id: true },
      });
    },
    async fieldChange({ eventId: id, ...ref }) {
      const event = await db.workAgentEvent.findFirst({
        where: {
          id,
          ...ref,
          ...successfulWrite(fieldWriteTool),
          run: { kind: 'work.chat' },
        },
      });
      return event ? (fieldReceipt(event)?.change ?? null) : null;
    },
    async fieldWrites(ref) {
      const events = await db.workAgentEvent.findMany({
        where: { ...ref, ...successfulWrite(fieldWriteTool) },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      return events.flatMap((event) => {
        const receipt = fieldReceipt(event);
        return receipt ? [receipt] : [];
      });
    },
    async runs(scope, page, pageSize) {
      const where = { ...scope, kind: 'work.analysis' };
      const [rows, total] = await Promise.all([
        db.run.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
          select: { id: true, status: true, createdAt: true },
        }),
        db.run.count({ where }),
      ]);
      return {
        items: rows.map((row) => ({
          ...row,
          createdAt: row.createdAt.toISOString(),
        })),
        total,
        page,
        pageSize,
      };
    },
    async read(ref, page, pageSize) {
      const { workspaceId, workId, runId } = ref;
      const run = await db.run.findFirst({
        where: {
          id: runId,
          workspaceId,
          workId,
          kind: { in: ['work.analysis', 'work.chat'] },
        },
        select: { id: true },
      });
      if (!run) return null;
      const where = { ...ref, stage: { not: lawyerMessageStage } };
      const [events, total, groups] = await Promise.all([
        db.workAgentEvent.findMany({
          where,
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
          omit: {
            workspaceId: true,
            workId: true,
            sessionId: true,
            runId: true,
          },
        }),
        db.workAgentEvent.count({ where }),
        db.workAgentEvent.groupBy({
          where: { workspaceId, workId, kind: 'provider' },
          by: ['runId', 'stage', 'documentId'],
          orderBy: [{ stage: 'asc' }, { documentId: 'asc' }],
          ...totals,
        }),
      ]);
      // All three usage levels come from the same snapshot while calls are in flight.
      const usages = groups.map(
        ({ runId, stage, documentId, _sum, _count }) => ({
          runId,
          stage,
          documentId,
          usage: usage(_sum, _count),
        }),
      );
      const steps = usages
        .filter((group) => group.runId === runId)
        .map(({ stage, documentId, usage }) => ({
          stage,
          documentId,
          usage,
        }));
      return {
        items: events.map((event) => ({
          ...event,
          fieldChange: fieldReceipt(event)?.change ?? null,
          checklistChange: checklistReceipt(event)?.change ?? null,
          createdAt: event.createdAt.toISOString(),
        })),
        total,
        page,
        pageSize,
        runUsage: sumUsage(steps.map((step) => step.usage)),
        workUsage: sumUsage(usages.map((group) => group.usage)),
        steps,
      };
    },
  };
}
