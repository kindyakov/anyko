import { z } from 'zod';

import {
  type AnalysisDiscrepancy,
  proposalRejectionSchema,
} from '../../profiles/analysis-discrepancy';
import { candidateSchema } from '../../profiles/candidate';
import {
  columnKeySchema,
  fieldKeySchema,
  fieldValueSchema,
} from '../../profiles/fields';

import { obligationId } from './obligation-schema';

export const draftQuestionSchema = z.strictObject({
  id: z.uuid(),
  field: fieldKeySchema,
  rowId: obligationId.optional(),
  column: columnKeySchema.optional(),
  runId: z.uuid(),
  explanation: z.string().min(1).max(2000),
  evidence: z.array(candidateSchema.shape.evidence.element).max(12),
  previous: fieldValueSchema,
  previousEvidence: z.array(candidateSchema.shape.evidence.element),
  proposed: fieldValueSchema.optional(),
  proposalRejection: proposalRejectionSchema.optional(),
  resolved: z.literal(true).optional(),
  resolution: z.enum(['keep', 'apply']).optional(),
});

export type DraftQuestion = z.infer<typeof draftQuestionSchema>;
export interface AgentDraftReview {
  runId: string;
  discrepancies: readonly AnalysisDiscrepancy[];
}
