import { canonicalCalendarDate } from '@anyko/document-values/calendar-date';
import {
  matchesObligationForReview,
  sameObligation,
} from '@anyko/document-values/obligations';

import { literalSourceQuote } from '../../../platform/source-quote';
import type { FactSourceText } from '../../../profiles/agent-policy';
import type { FactPolicy } from '../../../profiles/fact-policy';
import type { FieldDefinition } from '../../../profiles/fields';
import { typedEvidence } from '../../../profiles/value-types';
import type { BalanceEvidence, ObligationField } from '../obligation-schema';
import type { WorkFacts } from '../schemas';

type Candidate = WorkFacts['candidates'][number];
const balanceColumns = new Set([
  'amount',
  'amountDate',
  'interest',
  'arrears',
  'penalties',
  'debtStatus',
  'proof',
]);
const breakdown = [
  { column: 'interest', label: /процент/iu },
  { column: 'arrears', label: /просроч/iu },
  { column: 'penalties', label: /неустойк|пени|штраф/iu },
];
const moneyEvidence = typedEvidence({ valueType: 'money' });

function matchingProof(
  evidence: Candidate['evidence'],
  proof: BalanceEvidence,
  quote: string,
) {
  return evidence.some(
    (source) =>
      source.documentId === proof.documentId &&
      source.imagePath === null &&
      Boolean(literalSourceQuote(source.quote, quote)),
  );
}

export function followObligationDecisions(
  before: WorkFacts,
  projected: WorkFacts,
  field: ObligationField,
  inputs: {
    candidates: readonly Candidate[];
    definition: FieldDefinition | undefined;
    policy: FactPolicy | undefined;
    sources: readonly FactSourceText[] | undefined;
    newObligationId: (() => string) | undefined;
  },
) {
  const saved = before.values[field] ?? null;
  const decisions = before.obligations?.[field];
  if (!decisions) return;
  const accepted = projected.values[field];
  projected.values[field] = saved;
  if (Array.isArray(saved) && saved.length === 0) return;
  const savedRows = Array.isArray(saved) ? saved : [];
  const proposals = inputs.candidates.flatMap((candidate) => {
    if (candidate.field !== field || candidate.origin === 'inference')
      return [];
    const validated = inputs.policy?.automaticValue?.(candidate, {
      definition: inputs.definition,
      sources: inputs.sources,
    });
    return Array.isArray(validated)
      ? validated.map((cells) => ({ cells, evidence: candidate.evidence }))
      : [];
  });
  const rows = savedRows.map((row, index) => {
    const decision = decisions.rows[index];
    if (!decision) return row;
    const { balanceEvidence, balanceQuote, manual } = decision;
    const pinnedProof =
      balanceEvidence &&
      balanceQuote &&
      inputs.sources?.some(
        ({ documentId, revision }) =>
          documentId === balanceEvidence.documentId &&
          revision === balanceEvidence.revision,
      );
    const matches = proposals.filter(({ cells }) => sameObligation(row, cells));
    const next = { ...row };
    for (const column of new Set(
      matches.flatMap(({ cells }) => Object.keys(cells)),
    )) {
      if (
        column === 'creditorRef' ||
        manual.includes(column) ||
        balanceColumns.has(column)
      )
        continue;
      const values = new Set(
        matches.flatMap(({ cells }) => cells[column] || []),
      );
      const [value] = values;
      if (values.size === 1 && value && !row[column]) next[column] = value;
    }
    const date = canonicalCalendarDate(row.amountDate ?? '');
    if (!pinnedProof || !date) return next;
    const calculations = matches.filter(
      ({ cells, evidence }) =>
        canonicalCalendarDate(cells.amountDate ?? '') === date &&
        matchingProof(evidence, balanceEvidence, balanceQuote),
    );
    for (const { column, label } of breakdown) {
      if (manual.includes(column) || row[column]) continue;
      const values = new Set(
        calculations.flatMap(({ cells, evidence }) => {
          const value = cells[column];
          return value &&
            evidence.some(
              (source) =>
                source.documentId === balanceEvidence.documentId &&
                source.imagePath === null &&
                source.quote
                  .split('\n')
                  .some(
                    (line) => label.test(line) && moneyEvidence?.(value, line),
                  ),
            )
            ? [value]
            : [];
        }),
      );
      const [value] = values;
      if (values.size === 1 && value) next[column] = value;
    }
    return next;
  });
  const known = [
    ...savedRows,
    ...decisions.history.flatMap(({ before, after }) => [before, after]),
  ].filter((row) => row !== null);
  const added = [];
  if (Array.isArray(accepted)) {
    for (const row of accepted) {
      if (rows.length >= 100) break;
      // Без реквизитов договора нельзя отличить новую строку от уже известной.
      if (
        !row.contractNumber ||
        !canonicalCalendarDate(row.contractDate ?? '') ||
        known.some((prior) => matchesObligationForReview(prior, row))
      )
        continue;
      known.push(row);
      rows.push(row);
      // Предпросмотр передаёт значения, а идентификаторы выдаются при записи.
      if (inputs.newObligationId)
        added.push({
          id: inputs.newObligationId(),
          manual: [],
          balanceEvidence: null,
        });
    }
  }
  projected.values[field] = rows.length ? rows : saved;
  if (added.length)
    projected.obligations = {
      ...projected.obligations,
      [field]: { ...decisions, rows: [...decisions.rows, ...added] },
    };
}
