import { z } from 'zod';

import { candidateEvidenceSchema, workFieldKeySchema } from './candidate';

const missingFieldReasonSchema = z.enum([
  'not_in_sources',
  'unreadable_source',
  'lawyer_required',
]);

export const missingFieldReasonLabels = {
  not_in_sources: 'Сведений нет в источниках',
  unreadable_source: 'Источник неразборчив',
  lawyer_required: 'Заполняет юрист',
} satisfies Record<z.infer<typeof missingFieldReasonSchema>, string>;

export function createAnalysisDiscrepancySchemas<Field extends string>(
  fieldKeySchema: z.ZodType<Field>,
) {
  const analysisDiscrepancySchema = z.strictObject({
    fields: z.array(fieldKeySchema).min(1).max(8),
    explanation: z.string().trim().min(1).max(2000),
    evidence: candidateEvidenceSchema.min(2),
  });

  const analysisMissingFieldSchema = z.strictObject({
    field: fieldKeySchema,
    reason: missingFieldReasonSchema,
  });

  const analysisProposalFeedbackSchema = z.strictObject({
    field: fieldKeySchema,
    fieldEmpty: z.boolean(),
    disposition: z.enum(['value_projected', 'saved_for_review', 'rejected']),
    reason: z.string().optional(),
  });

  return {
    analysisDiscrepancySchema,
    analysisMissingFieldSchema,
    analysisProposalFeedbackSchema,
  };
}

export const workAnalysisSchemas =
  createAnalysisDiscrepancySchemas(workFieldKeySchema);
export type AnalysisDiscrepancy = z.infer<
  typeof workAnalysisSchemas.analysisDiscrepancySchema
>;
export type AnalysisMissingField = z.infer<
  typeof workAnalysisSchemas.analysisMissingFieldSchema
>;
export type AnalysisProposalFeedback = z.infer<
  typeof workAnalysisSchemas.analysisProposalFeedbackSchema
>;
