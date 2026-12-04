import { z } from 'zod';

import type { Candidate } from './candidate';
import type { FieldValues } from './field-values';

export interface WorkFacts {
  version: 1;
  values: FieldValues;
  manual: string[];
  confirmed: string[];
  needsReview?: string[] | undefined;
  candidates: Candidate[];
}

export function createCandidateListSchema(
  candidateSchema: z.ZodType<Candidate>,
) {
  return z.array(candidateSchema).max(500);
}

export function createFactsSchema(input: {
  fieldKeySchema: z.ZodType<string>;
  fieldValuesSchema: z.ZodType<FieldValues>;
  candidateSchema: z.ZodType<Candidate>;
  emptyFieldValues(): FieldValues;
}) {
  return z
    .object({
      version: z.literal(1),
      values: z.preprocess(
        (value) =>
          typeof value === 'object' && value !== null && !Array.isArray(value)
            ? { ...input.emptyFieldValues(), ...value }
            : value,
        input.fieldValuesSchema,
      ),
      manual: z.array(input.fieldKeySchema),
      confirmed: z.array(input.fieldKeySchema).default([]),
      needsReview: z.array(input.fieldKeySchema).optional(),
      candidates: createCandidateListSchema(input.candidateSchema),
    })
    .strict();
}
