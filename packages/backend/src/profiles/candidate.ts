import { z } from 'zod';

import { type FieldValue, fieldValueSchema } from './field-values';

export const candidateEvidenceSchema = z
  .array(
    z
      .object({
        documentId: z.uuid(),
        imagePath: z.string().max(240).nullable(),
        quote: z.string().max(2000),
        page: z.number().int().min(1).optional(),
      })
      .strict(),
  )
  .min(1)
  .max(12);

export function createCandidateBaseSchema<Field extends string>(
  fieldKeySchema: z.ZodType<Field>,
  fieldValueIssue: (field: Field, value: FieldValue) => string | null,
) {
  return z
    .object({
      field: fieldKeySchema,
      value: fieldValueSchema.refine(
        (value) =>
          value !== null &&
          (typeof value !== 'string' || value.trim().length > 0),
      ),
      evidence: candidateEvidenceSchema,
    })
    .strict()
    .superRefine((value, ctx) => {
      const issue = fieldValueIssue(value.field, value.value);
      if (issue)
        ctx.addIssue({ code: 'custom', path: ['value'], message: issue });
    });
}

export const extractedCandidateFields = {
  origin: z.enum(['document', 'context']).optional(),
};

export const inferredCandidateFields = {
  origin: z.enum(['document', 'context', 'inference']).optional(),
  explanation: z.string().trim().min(1).max(2000).optional(),
};

export function validateInferenceExplanation(
  {
    origin,
    explanation,
  }: { origin?: string | undefined; explanation?: string | undefined },
  ctx: z.RefinementCtx,
) {
  if ((origin === 'inference') !== (explanation !== undefined))
    ctx.addIssue({
      code: 'custom',
      path: ['explanation'],
      message: 'Only inferred values require an explanation',
    });
}
