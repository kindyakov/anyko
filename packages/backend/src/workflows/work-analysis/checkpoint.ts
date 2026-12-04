import { z } from 'zod';

import { stepOutputV1Schema } from '../../modules/processing';
import { workAnalysisSchemas } from '../../profiles/analysis-discrepancy';
import {
  storedCandidateSchema,
  workFieldKeySchema as fieldKeySchema,
} from '../../profiles/candidate';

const {
  analysisDiscrepancySchema,
  analysisMissingFieldSchema,
  analysisProposalFeedbackSchema,
} = workAnalysisSchemas;

const analysisCheckpointSchema = z.strictObject({
  fingerprint: z.string().min(1),
  finished: z
    .array(
      z.strictObject({
        key: z.string(),
        summary: z.string().max(2000),
        missingFields: z.array(fieldKeySchema),
      }),
    )
    .max(20),
  receipts: z
    .array(
      z.strictObject({
        id: z.string(),
        status: z.array(z.string()).max(100),
        feedback: z.array(analysisProposalFeedbackSchema).max(40).optional(),
      }),
    )
    .max(500),
  pendingCandidates: z.array(storedCandidateSchema).max(500),
  discrepancies: z.array(analysisDiscrepancySchema).max(100),
  reviewReasons: z.array(analysisMissingFieldSchema).max(100).optional(),
  reviewModelCalls: z.number().int().nonnegative().optional(),
  reviewReads: z.number().int().nonnegative().optional(),
  reviewOutcome: z
    .strictObject({
      summary: z.string().max(2000),
      unreportedFields: z.array(fieldKeySchema),
      errorCode: z.string().optional(),
      limit: z.enum(['model_calls', 'reads']).optional(),
    })
    .optional(),
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
});

export type AnalysisCheckpoint = z.infer<typeof analysisCheckpointSchema>;

// V1 stored checkpoints alongside the usual step fields in RunStep.output.
export const analysisCheckpointOutputSchema = stepOutputV1Schema.extend({
  analysisCheckpoint: analysisCheckpointSchema.optional(),
});
