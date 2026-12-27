import { z } from 'zod';

import { candidateSchema } from './candidate';
import {
  type FieldDefinition,
  fieldKeySchema,
  packageValuesSchema,
} from './fields';
import { canonicalScalar, typedEvidence } from './value-types';

export const proposalRejectionSchema = z.enum([
  'multiple_fields',
  'invalid_value',
  'not_in_evidence',
]);

export const analysisDiscrepancySchema = z.strictObject({
  fields: z.array(fieldKeySchema).min(1).max(8),
  explanation: z.string().trim().min(1).max(2000),
  evidence: candidateSchema.shape.evidence.min(2),
  proposed: z.string().min(1).max(12000).optional(),
  proposalRejection: proposalRejectionSchema.optional(),
});
export type AnalysisDiscrepancy = z.infer<typeof analysisDiscrepancySchema>;

export function validateDiscrepancyProposal(
  proposed: unknown,
  field: FieldDefinition | undefined,
  evidence: AnalysisDiscrepancy['evidence'],
): Pick<AnalysisDiscrepancy, 'proposed' | 'proposalRejection'> {
  if (proposed === undefined) return {};
  if (!field) return { proposalRejection: 'multiple_fields' };
  if (
    typeof proposed !== 'string' ||
    !proposed.trim() ||
    !packageValuesSchema([field], { strictFields: true }).safeParse({
      [field.key]: proposed,
    }).success ||
    canonicalScalar(field, proposed) === undefined
  )
    return { proposalRejection: 'invalid_value' };
  const check = typedEvidence(field);
  const words = proposed.trim().split(/\s+/u).map(RegExp.escape).join('\\s+');
  const wholeValue = new RegExp(
    '(?<![\\p{L}\\p{M}\\p{N}‐‑-])' + words + '(?![\\p{L}\\p{M}\\p{N}‐‑-])',
    'u',
  );
  const supported = evidence.some(({ quote }) =>
    check ? check(proposed, quote) : wholeValue.test(quote),
  );
  return supported ? { proposed } : { proposalRejection: 'not_in_evidence' };
}

const missingFieldReasonSchema = z.enum([
  'not_in_sources',
  'unreadable_source',
  'lawyer_required',
]);
export const analysisMissingFieldSchema = z.strictObject({
  field: fieldKeySchema,
  reason: missingFieldReasonSchema,
});
export type AnalysisMissingField = z.infer<typeof analysisMissingFieldSchema>;

export const analysisProposalFeedbackSchema = z.strictObject({
  field: fieldKeySchema,
  fieldEmpty: z.boolean(),
  disposition: z.enum(['value_projected', 'saved_for_review', 'rejected']),
  reason: z.string().optional(),
});
export type AnalysisProposalFeedback = z.infer<
  typeof analysisProposalFeedbackSchema
>;

export const missingFieldReasonLabels = {
  not_in_sources: 'Сведений нет в источниках',
  unreadable_source: 'Источник неразборчив',
  lawyer_required: 'Заполняет юрист',
} satisfies Record<AnalysisMissingField['reason'], string>;
