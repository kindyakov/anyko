import { z } from 'zod';

import { factsSchema } from '../../modules/facts';
import type { WorkAttempt } from '../../modules/processing';

import { visualReadSchema } from './evidence';

const outcome = z.strictObject({
  position: z.number().int().nonnegative(),
  status: z.enum(['applied', 'rejected', 'unchanged']),
  fields: z.array(z.string()).optional(),
  field: z.string().optional(),
  rowId: z.string().optional(),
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
const draftBasisSchema = z.strictObject({
  sessionId: z.uuid(),
  sessionRevision: z.number().int().nonnegative(),
  settingsRevision: z.number().int().nonnegative(),
  sources: z.array(
    z.strictObject({ id: z.uuid(), revision: z.number().int().positive() }),
  ),
});

const checkpoint = z
  .strictObject({
    version: z.literal(1),
    baseRevision: z.number().int().nonnegative(),
    reviewVersion: z.number().int().positive().optional(),
    baseInputRevision: z.number().int().nonnegative().optional(),
    packageVersion: z.string(),
    basis: draftBasisSchema.optional(),
    work: factsSchema,
    interactionId: z.uuid(),
    response: draftModelAnswer.nullable(),
    visualReads: z.array(visualReadSchema).optional(),
    batchStart: z.number().int().nonnegative().optional(),
    operations: z
      .array(z.object({ toolCallId: z.string(), input: z.string() }))
      .max(100),
    outcomes: z.array(outcome).max(100),
  })
  .refine(
    ({ batchStart, operations, outcomes, response }) =>
      (batchStart === undefined ||
        (batchStart < operations.length && batchStart <= outcomes.length)) &&
      outcomes.length <= operations.length &&
      outcomes.every(({ position }, index) => position === index) &&
      (!response || outcomes.length === operations.length),
    'Draft operation outcomes must match the saved sequence',
  );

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
