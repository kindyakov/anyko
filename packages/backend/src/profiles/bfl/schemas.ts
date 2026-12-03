import type { z } from 'zod';

import { createAnalysisDiscrepancySchemas } from '../analysis-discrepancy';
import {
  createCandidateBaseSchema,
  extractedCandidateFields,
  inferredCandidateFields,
  validateInferenceExplanation,
} from '../candidate';

import {
  registrySourceFields,
  validateCourtSources,
  validateCreditorSource,
} from './evidence/registry-sources';
import { fieldKeySchema, fieldValueIssue } from './fields';

const candidateBaseSchema = createCandidateBaseSchema(
  fieldKeySchema,
  fieldValueIssue,
);
export const extractedCandidateSchema = candidateBaseSchema.safeExtend(
  extractedCandidateFields,
);
export const candidateSchema = candidateBaseSchema
  .safeExtend({ ...inferredCandidateFields, ...registrySourceFields })
  .superRefine((candidate, ctx) => {
    validateCreditorSource(candidate, ctx);
    validateInferenceExplanation(candidate, ctx);
    validateCourtSources(candidate, ctx);
  });

export const {
  analysisDiscrepancySchema,
  analysisMissingFieldSchema,
  analysisProposalFeedbackSchema,
} = createAnalysisDiscrepancySchemas(fieldKeySchema);
export type AnalysisDiscrepancy = z.infer<typeof analysisDiscrepancySchema>;
export type AnalysisMissingField = z.infer<typeof analysisMissingFieldSchema>;
export type AnalysisProposalFeedback = z.infer<
  typeof analysisProposalFeedbackSchema
>;
