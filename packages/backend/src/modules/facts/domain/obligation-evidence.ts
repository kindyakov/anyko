import type { ObligationCellSources } from '../obligation-schema';

export const balanceColumns = [
  'amount',
  'amountDate',
  'arrears',
  'penalties',
  'interest',
  'proof',
];

export function cellSourceDocumentIds(
  ...proofs: (ObligationCellSources | undefined)[]
) {
  return [
    ...new Set(
      proofs.flatMap((cells) =>
        Object.values(cells ?? {}).flatMap((sources) =>
          sources.map(({ documentId }) => documentId),
        ),
      ),
    ),
  ];
}

export function changeUsesSource(
  change: {
    beforeEvidence: { documentId: string } | null;
    afterEvidence: { documentId: string } | null;
    sourceDocumentIds?: string[] | undefined;
  },
  documentId: string,
) {
  return (
    change.beforeEvidence?.documentId === documentId ||
    change.afterEvidence?.documentId === documentId ||
    Boolean(change.sourceDocumentIds?.includes(documentId))
  );
}
