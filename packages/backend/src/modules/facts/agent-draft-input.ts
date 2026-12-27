import { z } from 'zod';

import {
  columnKeySchema,
  fieldKeySchema,
  fieldValueSchema,
} from '../../profiles/fields';

import { obligationId } from './obligation-schema';

const evidenceRef = z.strictObject({
  documentId: z.uuid(),
  fragmentId: z.string().regex(/^[a-z][a-z0-9.]{0,63}$/u),
  quote: z.string().trim().min(1).max(2000),
});
export type AgentEvidenceRef = z.infer<typeof evidenceRef>;

const change = z.object({
  field: fieldKeySchema,
  evidence: z.array(evidenceRef).max(12).default([]),
});
const writeField = change.strict().extend({ value: fieldValueSchema });
const writeCell = change.strict().extend({
  evidence: z
    .array(evidenceRef.extend({ independent: z.literal(true).optional() }))
    .max(12)
    .default([]),
  rowId: z
    .string()
    .regex(
      /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|legacy-[1-9][0-9]{0,2}|new:[a-zA-Z0-9_-]{1,32})$/u,
    ),
  column: columnKeySchema,
  value: z.string().max(4000).nullable(),
});
const question = change
  .strict()
  .extend({
    question: z.string().trim().min(1).max(2000),
    rowId: obligationId.optional(),
    column: columnKeySchema.optional(),
    proposed: z.string().min(1).max(12000).optional(),
    relatedFields: z.array(fieldKeySchema).max(7).default([]),
  })
  .refine(({ rowId, column }) => !column || Boolean(rowId));
export const agentDraftOperationSchema = z.strictObject({
  materialFindings: z.unknown().optional(),
  changes: z
    .array(z.union([writeField, writeCell, question]))
    .min(1)
    .max(100),
});
export type AgentDraftChange = z.infer<
  typeof agentDraftOperationSchema
>['changes'][number];
