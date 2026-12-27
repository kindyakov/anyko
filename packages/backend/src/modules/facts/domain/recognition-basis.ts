import type { BalanceEvidence } from '../obligation-schema';
import type { WorkFacts } from '../schemas';

export function invalidateObligationRecognition(
  facts: WorkFacts,
  documentId: string,
): WorkFacts {
  if (!facts.obligations) return facts;
  const obligations = { ...facts.obligations };
  const needsReview = new Set(facts.needsReview);
  const available = (evidence: BalanceEvidence | null) =>
    evidence?.documentId !== documentId ? evidence : null;
  for (const field of ['debts', 'businessDebts'] as const) {
    const collection = obligations[field];
    if (!collection) continue;
    obligations[field] = {
      rows: collection.rows.map(
        ({ balanceEvidence, balanceQuote, cellEvidence, ...row }) => {
          const kept = Object.fromEntries(
            Object.entries(cellEvidence ?? {}).flatMap(([column, sources]) => {
              const jointDamaged = sources.some(
                ({ documentId: id, independent }) =>
                  id === documentId && !independent,
              );
              const current = sources.filter(
                ({ documentId: id, independent }) =>
                  id !== documentId && (!jointDamaged || independent),
              );
              if (current.length !== sources.length) needsReview.add(field);
              return current.length ? [[column, current]] : [];
            }),
          );
          const balance = available(balanceEvidence);
          if (balance !== balanceEvidence) needsReview.add(field);
          return {
            ...row,
            balanceEvidence: balance,
            ...(balance && balanceQuote !== undefined && { balanceQuote }),
            ...(Object.keys(kept).length && { cellEvidence: kept }),
          };
        },
      ),
      history: collection.history.map((entry) => ({
        ...entry,
        beforeEvidence: available(entry.beforeEvidence),
        afterEvidence: available(entry.afterEvidence),
      })),
    };
  }
  return {
    ...facts,
    obligations,
    confirmed: facts.confirmed.filter((field) => !needsReview.has(field)),
    needsReview: [...needsReview],
  };
}
