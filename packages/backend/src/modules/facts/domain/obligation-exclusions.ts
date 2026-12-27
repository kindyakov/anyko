import type { ObligationField } from '../obligation-schema';
import type { WorkFacts } from '../schemas';

export function excludedObligationRows(
  facts: WorkFacts,
  field: ObligationField,
) {
  const latest = new Map(
    facts.obligations?.[field]?.history.map((entry) => [entry.id, entry]),
  );
  return [...latest.values()].flatMap((entry) =>
    entry.after === null && entry.before && entry.exclusionReason
      ? [
          {
            id: entry.id,
            cells: entry.before,
            reason: entry.exclusionReason,
            documentIds: [
              ...new Set([
                ...(entry.sourceDocumentIds ?? []),
                ...(entry.beforeEvidence
                  ? [entry.beforeEvidence.documentId]
                  : []),
              ]),
            ],
          },
        ]
      : [],
  );
}
