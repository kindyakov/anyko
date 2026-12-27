import { z } from 'zod';

import { fieldKeySchema, fieldValueSchema } from '../catalog';
import { pageResponseSchema } from '../common';

import { evidenceSchema } from './schemas';

const change = z.strictObject({
  field: fieldKeySchema,
  before: fieldValueSchema,
  after: fieldValueSchema,
  beforeEvidence: z.array(evidenceSchema),
  afterEvidence: z.array(evidenceSchema),
  beforeQuestions: z.number().int().nonnegative(),
  afterQuestions: z.number().int().nonnegative(),
});

const draftRevision = z.strictObject({
  revision: z.number().int().positive(),
  previousRevision: z.number().int().nonnegative(),
  createdAt: z.iso.datetime(),
  restoredFrom: z.number().int().nonnegative().nullable(),
  packageVersion: z.string().optional(),
  previousPackageVersion: z.string().nullable().optional(),
  author: z.strictObject({
    kind: z.enum(['lawyer', 'agent']),
    id: z.string().min(1),
    name: z.string().nullable(),
  }),
  changes: z.array(change),
});
export const draftRevisionPageSize = 10;
export const draftRevisionHistorySchema = pageResponseSchema(draftRevision, {
  baselineRevision: z.number().int().nonnegative().nullable(),
  changes: z.array(change),
});
export type DraftRevisionHistory = z.infer<typeof draftRevisionHistorySchema>;
