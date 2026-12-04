import { z } from 'zod';

import { storedCandidateSchema } from '#backend/profiles/candidate';

export const reconciliationSchema = z
  .object({
    summary: z.string().min(1).max(4000),
    candidates: z.array(storedCandidateSchema).max(500),
  })
  .strict();
export type Reconciliation = z.infer<typeof reconciliationSchema>;
