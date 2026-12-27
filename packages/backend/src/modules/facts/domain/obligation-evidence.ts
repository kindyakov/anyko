import { obligationFields } from '@anyko/document-values/obligations';

import {
  balanceEvidenceKey,
  type ObligationCellSources,
  type ObligationField,
  type ObligationState,
} from '../obligation-schema';
import type { WorkFacts } from '../schemas';

type Collection = NonNullable<ObligationState[ObligationField]>;
type FactEvidence = WorkFacts['candidates'][number]['evidence'][number];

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

export function obligationCollectionUsesSource(
  collection: Collection,
  documentId: string,
) {
  return (
    collection.rows.some(
      ({ balanceEvidence, cellEvidence }) =>
        balanceEvidence?.documentId === documentId ||
        cellSourceDocumentIds(cellEvidence).includes(documentId),
    ) ||
    collection.history.some((change) => changeUsesSource(change, documentId))
  );
}

export function obligationFieldEvidence(facts: WorkFacts, field: string) {
  const key = obligationFields.find((key) => key === field);
  const collection = key && facts.obligations?.[key];
  if (!collection) return [];
  const sources = new Map<string, FactEvidence>();
  for (const {
    balanceEvidence,
    balanceQuote,
    cellEvidence,
  } of collection.rows) {
    const proofs = Object.values(cellEvidence ?? {}).flat();
    if (balanceEvidence)
      proofs.push({ ...balanceEvidence, quote: balanceQuote });
    for (const source of proofs) {
      sources.set(balanceEvidenceKey(source), {
        documentId: source.documentId,
        imagePath: null,
        quote: source.quote ?? '',
        fragment: { revision: source.revision, id: source.fragmentId },
      });
    }
  }
  return [...sources.values()];
}
