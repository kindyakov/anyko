import { z } from 'zod';

import type { Database } from '@anyko/database';

import { agentDraftTargetSchema } from '../../../profiles/agent-draft-target';
import {
  type AgentChatStore,
  chatCitationSchema,
  chatModeSchema,
} from '../application/chat';
import { chatProgressSchema } from '../application/chat-progress';

export function createAgentChatStore(
  db: Pick<Database, 'run' | 'workChatTurn'>,
): AgentChatStore {
  return {
    async create({ editTarget, ...data }) {
      await db.workChatTurn.create({
        data: {
          ...data,
          ...(editTarget && {
            editTarget: z.record(z.string(), z.json()).parse(editTarget),
          }),
        },
        select: { runId: true },
      });
    },
    async get(where) {
      const turn = await db.workChatTurn.findFirst({
        where,
        select: {
          sessionId: true,
          userText: true,
          mode: true,
          editTarget: true,
          run: { select: { initiatedBy: true } },
        },
      });
      if (!turn) return null;
      const { run, editTarget, ...chat } = turn;
      return {
        ...chat,
        ...(editTarget !== null && {
          editTarget: agentDraftTargetSchema.parse(editTarget),
        }),
        mode: chatModeSchema.parse(chat.mode),
        userId: run.initiatedBy,
      };
    },
    async checkpoint(where, draft) {
      const changed = await db.workChatTurn.updateMany({
        where: {
          ...where,
          answer: null,
          run: { attempts: draft.attempt, status: 'running' },
        },
        data: { draft },
      });
      return changed.count === 1;
    },
    async answer(where, { answer, reasoning, citations }) {
      const changed = await db.workChatTurn.updateMany({
        where: { ...where, answer: null },
        data: {
          answer,
          answerReasoning: reasoning ?? null,
          ...(citations && { citations }),
          draft: {},
        },
      });
      if (changed.count !== 1) throw new Error('STALE_CHAT_TURN');
    },
    async context(ref) {
      const rows = await db.workChatTurn.findMany({
        where: {
          ...ref,
          answer: { not: null },
          run: { status: { in: ['succeeded', 'partial'] } },
        },
        orderBy: [{ run: { createdAt: 'desc' } }, { runId: 'desc' }],
        take: 12,
        select: { userText: true, answer: true },
      });
      return rows
        .reverse()
        .flatMap(({ userText, answer }) =>
          answer === null ? [] : [{ userText, answer }],
        );
    },
    async timeline(scope, page, pageSize) {
      const where = {
        ...scope,
        OR: [
          { kind: 'work.analysis' },
          { kind: 'work.chat', chatTurn: { isNot: null } },
        ],
      };
      const [rows, total] = await Promise.all([
        db.run.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
          select: {
            id: true,
            status: true,
            errorCode: true,
            createdAt: true,
            attempts: true,
            chatTurn: {
              select: {
                userText: true,
                answer: true,
                answerReasoning: true,
                mode: true,
                citations: true,
                draft: true,
              },
            },
          },
        }),
        db.run.count({ where }),
      ]);
      return {
        items: rows.map(({ id, createdAt, chatTurn, attempts, ...row }) => {
          const draft = chatProgressSchema.safeParse(chatTurn?.draft).data;
          const citations = z
            .array(chatCitationSchema)
            .safeParse(chatTurn?.citations).data;
          return {
            ...row,
            ...(chatTurn && { mode: chatModeSchema.parse(chatTurn.mode) }),
            ...(citations?.length && { citations }),
            runId: id,
            createdAt: createdAt.toISOString(),
            kind: chatTurn ? 'chat' : 'analysis',
            userText: chatTurn?.userText ?? null,
            answer: chatTurn?.answer ?? null,
            ...(chatTurn?.answerReasoning && {
              reasoning: chatTurn.answerReasoning,
            }),
            ...(chatTurn && row.status === 'running' && { attempt: attempts }),
            ...(row.status === 'running' &&
              draft?.attempt === attempts && { draft }),
          };
        }),
        total,
      };
    },
  };
}
