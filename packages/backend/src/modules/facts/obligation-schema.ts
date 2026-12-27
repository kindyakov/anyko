import { z } from 'zod';

import { scanCheckSchema } from '../../profiles/scan-check';

export const obligationId = z
  .string()
  .regex(
    /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|legacy-(?:[1-9][0-9]?|100))$/u,
  );
const balanceEvidence = z.strictObject({
  documentId: z.uuid(),
  revision: z.number().int().positive(),
  fragmentId: z.string().regex(/^[a-z][a-z0-9.]{0,63}$/u),
});
const obligationCellEvidence = balanceEvidence.extend({
  quote: z.string().max(4000).optional(),
  scanCheck: scanCheckSchema.optional(),
  independent: z.literal(true).optional(),
});
export type ObligationCellEvidence = z.infer<typeof obligationCellEvidence>;
const exclusionReason = z.string().trim().min(1).max(500);
const cells = z.record(
  z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,39}$/u),
  z.string().max(4000).nullable(),
);
const obligationEdit = z.strictObject({
  id: obligationId,
  cells,
  balanceEvidence: balanceEvidence.nullable().optional(),
  exclusionReason: exclusionReason.optional(),
});
const editCollection = z.array(obligationEdit).max(100).nullable();
export const obligationEditsSchema = z.strictObject({
  debts: editCollection.optional(),
  businessDebts: editCollection.optional(),
});
const cellEvidence = z.record(
  z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,39}$/u),
  z.array(obligationCellEvidence).min(1).max(12),
);
export type ObligationCellSources = z.infer<typeof cellEvidence>;

const rowDecision = z.strictObject({
  id: obligationId,
  manual: z.array(z.string()),
  balanceQuote: z.string().max(4000).optional(),
  balanceEvidence: balanceEvidence.nullable(),
  cellEvidence: cellEvidence.optional(),
});
const change = z.strictObject({
  id: obligationId,
  revision: z.number().int().positive(),
  actorId: z.string().min(1),
  before: cells.nullable(),
  after: cells.nullable(),
  beforePosition: z.number().int().nonnegative().nullable(),
  afterPosition: z.number().int().nonnegative().nullable(),
  beforeEvidence: balanceEvidence.nullable(),
  afterEvidence: balanceEvidence.nullable(),
  sourceDocumentIds: z.array(z.uuid()).optional(),
  exclusionReason: exclusionReason.optional(),
});
const collection = z.strictObject({
  rows: z.array(rowDecision).max(100),
  history: z.array(change),
});
export const obligationStateSchema = z.strictObject({
  debts: collection.optional(),
  businessDebts: collection.optional(),
});

export type ObligationField = keyof z.infer<typeof obligationEditsSchema>;
export type ObligationEdits = z.infer<typeof obligationEditsSchema>;
export type ObligationEdit = z.infer<typeof obligationEdit>;
export type ObligationState = z.infer<typeof obligationStateSchema>;
export type BalanceEvidence = z.infer<typeof balanceEvidence>;
export function balanceEvidenceKey({
  documentId,
  revision,
  fragmentId,
}: BalanceEvidence) {
  return `${documentId}/${String(revision)}/${fragmentId}`;
}
