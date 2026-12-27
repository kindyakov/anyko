import { obligationFields } from '@anyko/document-values/obligations';

import { factEvidenceQuoteMaxLength } from '../../../profiles/candidate';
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
        quote: source.quote?.slice(0, factEvidenceQuoteMaxLength) ?? '',
        ...('scanCheck' in source &&
          source.scanCheck && { scanCheck: source.scanCheck }),
        fragment: { revision: source.revision, id: source.fragmentId },
      });
    }
  }
  return [...sources.values()];
}

export function remainingObligationCellEvidence(
  collection: Collection,
  value: WorkFacts['values'][string] | undefined,
  documentId: string,
) {
  const affected = new Set<string>();
  const cells = Array.isArray(value) ? [...value] : undefined;
  const rows = collection.rows.map(
    ({ cellEvidence: previous, ...row }, index) => {
      if (!previous) return row;
      const entries = Object.entries(previous);
      if (
        !entries.some(([, evidence]) =>
          evidence.some((proof) => proof.documentId === documentId),
        )
      )
        return { ...row, cellEvidence: previous };
      const next = { ...cells?.[index] };
      const manual = new Set(row.manual);
      const cellEvidence = Object.fromEntries(
        entries.flatMap(([column, sources]) => {
          const remaining = sources.filter(
            (source) => source.documentId !== documentId,
          );
          if (remaining.length === sources.length) return [[column, remaining]];
          const joint = sources.filter(({ independent }) => !independent);
          const jointSurvives =
            joint.length > 1 &&
            joint.every((source) => source.documentId !== documentId);
          const supported = remaining.filter(
            ({ independent }) => independent || jointSurvives,
          );
          if (supported.length) return [[column, supported]];
          if (
            row.balanceEvidence &&
            row.balanceEvidence.documentId !== documentId &&
            balanceColumns.includes(column)
          )
            return [];
          next[column] = null;
          manual.delete(column);
          affected.add(row.id);
          return [];
        }),
      );
      if (cells) cells[index] = next;
      return {
        ...row,
        manual: [...manual],
        ...(Object.keys(cellEvidence).length && { cellEvidence }),
      };
    },
  );
  return {
    value: cells ?? value,
    collection: {
      rows,
      history: collection.history.filter(({ id }) => !affected.has(id)),
    },
  };
}
