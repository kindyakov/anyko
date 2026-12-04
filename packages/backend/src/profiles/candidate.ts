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

// Checkpoint and session payloads carry field keys across profiles. Profile validation
// still runs when values are accepted, edited or loaded from the facts store.
export const workFieldKeySchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[^{}#/]+$/u);
export const storedCandidateSchema = createCandidateBaseSchema(
  workFieldKeySchema,
  () => null,
)
  .safeExtend({
    ...inferredCandidateFields,
    creditorSource: z
      .strictObject({
        registry: z.enum(['cbr', 'fns']),
        url: z.url(),
        checkedAt: z.iso.datetime(),
      })
      .optional(),
    courtSources: z
      .strictObject({
        catalogueUrl: z.literal('https://arbitr.ru/'),
        contactUrl: z.url(),
        checkedAt: z.iso.datetime(),
        courtName: z.string().trim().min(1).max(250).optional(),
      })
      .optional(),
  })
  .superRefine(validateInferenceExplanation);
export type Candidate = z.infer<typeof storedCandidateSchema>;
