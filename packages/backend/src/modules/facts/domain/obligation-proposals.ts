import { canonicalCalendarDate } from '@anyko/document-values/calendar-date';

import { literalSourceQuote } from '../../../platform/source-quote';
import type { FactSourceText } from '../../../profiles/agent-policy';
import type { FactPolicy } from '../../../profiles/fact-policy';
import type { FieldDefinition, FieldRow } from '../../../profiles/fields';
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

function sameContract(saved: FieldRow, proposal: FieldRow) {
  return Boolean(
    saved.contractNumber &&
    saved.contractNumber === proposal.contractNumber &&
    !(saved.inn && proposal.inn && saved.inn !== proposal.inn) &&
    !(saved.ogrn && proposal.ogrn && saved.ogrn !== proposal.ogrn),
  );
}

function sameCreditor(saved: FieldRow, proposal: FieldRow) {
  return ['creditorRef', 'inn', 'ogrn'].some(
    (key) => saved[key] && saved[key] === proposal[key],
  );
}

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
  },
) {
  const saved = before.values[field] ?? null;
  const decisions = before.obligations?.[field];
  if (!decisions) return;
  projected.values[field] = saved;
  if (!Array.isArray(saved)) return;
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
  projected.values[field] = saved.map((row, index) => {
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
    const matches = proposals.filter(
      ({ cells, evidence }) =>
        sameContract(row, cells) &&
        (sameCreditor(row, cells) ||
          (pinnedProof &&
            matchingProof(evidence, balanceEvidence, balanceQuote))),
    );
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
}
