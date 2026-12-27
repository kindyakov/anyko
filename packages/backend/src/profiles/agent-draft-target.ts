import { z } from 'zod';

export const agentDraftTargetSchema = z
  .strictObject({
    revision: z.number().int().nonnegative(),
    field: z.string().min(1).max(80),
    rowId: z.string().min(1).max(40).optional(),
    column: z.string().min(1).max(40).optional(),
    allowProtected: z.boolean().optional(),
  })
  .refine(({ rowId, column }) => !column || Boolean(rowId));
export type AgentDraftTarget = z.infer<typeof agentDraftTargetSchema>;
