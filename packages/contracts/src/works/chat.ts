import { z } from 'zod';

import { pageResponseSchema } from '../common';

import { workRunSchema } from './schemas';

export const chatProgress = z.object({
  runId: z.uuid(),
  attempt: z.number().int().positive(),
  sequence: z.number().int().positive(),
  text: z.string().max(32000),
  reasoning: z.string().max(128000),
});
export type ChatProgress = z.infer<typeof chatProgress>;

const chatMode = z.enum(['question', 'edit']);
const chatCitation = z.object({
  link: z.string().regex(/^#source-[1-9]\d*$/u),
  documentId: z.uuid(),
  revision: z.number().int().positive(),
  fragmentId: z.string().regex(/^[a-z][a-z0-9.]{0,63}$/u),
});

export const workChatTimeline = pageResponseSchema(
  z.object({
    runId: z.uuid(),
    kind: z.enum(['analysis', 'chat']),
    status: workRunSchema.shape.status,
    errorCode: z.string().nullable(),
    createdAt: z.iso.datetime(),
    userText: z.string().nullable(),
    answer: z.string().nullable(),
    clarifications: z.array(z.string()).optional(),
    reasoning: z.string().optional(),
    mode: chatMode.optional(),
    citations: z.array(chatCitation).optional(),
    attempt: z.number().int().positive().optional(),
    draft: chatProgress.optional(),
  }),
  { canSend: z.boolean(), canEdit: z.boolean() },
);

export const workChatEditTarget = z
  .strictObject({
    revision: z.number().int().nonnegative(),
    field: z.string().min(1).max(80),
    rowId: z.string().min(1).max(40).optional(),
    column: z.string().min(1).max(40).optional(),
    allowProtected: z.boolean().optional(),
  })
  .refine(({ rowId, column }) => !column || Boolean(rowId));
export type WorkChatEditTarget = z.infer<typeof workChatEditTarget>;

export const workChatMessage = z
  .strictObject({
    userText: z.string().trim().min(1).max(6000),
    mode: chatMode.optional(),
    editTarget: workChatEditTarget.optional(),
    runId: z.uuid().optional(),
  })
  .refine(({ mode, editTarget, runId }) =>
    runId ? !mode && !editTarget : !editTarget || mode === 'edit',
  );

export type WorkChatTimeline = z.infer<typeof workChatTimeline>;
