import { z } from 'zod';

import { factsSchema } from '../../modules/facts';
import type { WorkAttempt } from '../../modules/processing';

const outcome = z.strictObject({
  position: z.number().int().nonnegative(),
  status: z.enum(['applied', 'rejected', 'unchanged']),
  fields: z.array(z.string()).optional(),
  field: z.string().optional(),
  errorCode: z.string().optional(),
  proposalRejection: z.string().optional(),
  createdRows: z.record(z.string(), z.uuid()).optional(),
});
const draftModelAnswer = z.object({
  answer: z.string(),
  reasoning: z.string().optional(),
  citations: z
    .array(
      z.object({
        link: z.string(),
        documentId: z.uuid(),
        revision: z.number().int().positive(),
        fragmentId: z.string(),
      }),
    )
    .optional(),
  usage: z.object({
    inputTokens: z.number().int().nonnegative().nullable(),
    outputTokens: z.number().int().nonnegative().nullable(),
  }),
});
const checkpoint = z.strictObject({
  version: z.literal(1),
  baseRevision: z.number().int().nonnegative(),
  packageVersion: z.string(),
  work: factsSchema,
  interactionId: z.uuid(),
  response: draftModelAnswer.nullable(),
  operations: z
    .array(z.strictObject({ toolCallId: z.string(), input: z.string() }))
    .max(100),
  outcomes: z.array(outcome).max(100),
});

export type DraftOperationsCheckpoint = z.infer<typeof checkpoint>;
export type DraftModelAnswer = z.infer<typeof draftModelAnswer>;
export type DraftOperationCall =
  DraftOperationsCheckpoint['operations'][number];

export async function readDraftOperationsCheckpoint(attempt: WorkAttempt) {
  const value = (await attempt.analysisCheckpoint())?.draftOperationsCheckpoint;
  return value === undefined ? null : checkpoint.parse(value);
}

export function draftCheckpointOutput(
  checkpoint: DraftOperationsCheckpoint | null,
) {
  return {
    version: 1 as const,
    sourceDigest: '',
    visuals: [],
    candidates: [],
    ...(checkpoint && {
      draftOperationsCheckpoint: z.json().parse(checkpoint),
    }),
  };
}
