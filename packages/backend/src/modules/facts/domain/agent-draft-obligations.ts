import { normalizeObligationContractNumber } from '@anyko/document-values/obligations';

import type { FieldDefinition } from '../../../profiles/fields';
import type {
  ObligationCellEvidence,
  ObligationEdit,
  ObligationEdits,
  ObligationField,
} from '../obligation-schema';
import type { WorkFacts } from '../schemas';

import { editObligations, sameObligationCells } from './obligation-draft';
import { balanceColumns } from './obligation-evidence';
import { excludedObligationRows } from './obligation-exclusions';

type Evidence = WorkFacts['candidates'][number]['evidence'][number] & {
  independent?: true;
};

function copyRows(facts: WorkFacts, field: ObligationField): ObligationEdit[] {
  const values = facts.values[field];
  return (
    facts.obligations?.[field]?.rows.map(({ id }, index) => ({
      id,
      cells: Array.isArray(values) ? { ...values[index] } : {},
    })) ?? []
  );
}

function sameContractIdentity(
  left: ObligationEdit['cells'],
  right: ObligationEdit['cells'],
) {
  const number = normalizeObligationContractNumber(left.contractNumber);
  if (
    !number ||
    number !== normalizeObligationContractNumber(right.contractNumber)
  )
    return false;
  if (left.creditorRef && left.creditorRef === right.creditorRef) return true;
  // Новый адрес сам по себе не подтверждает, что это другой кредитор.
  return Boolean(left.name && left.name === right.name);
}

export function draftAgentObligations(
  base: WorkFacts,
  input: {
    readableFields: readonly FieldDefinition[];
    actorId: string;
    revision: number;
    newId(): string;
  },
) {
  const edits: ObligationEdits = {};
  const newRows = new Map<string, string>();
  const rowSources = new Map<string, Map<string, ObligationCellEvidence[]>>();
  return {
    write(
      field: ObligationField,
      change: { rowId: string; column: string; value: string | null },
      evidence: Evidence[],
    ) {
      const rowKey = field + '/' + change.rowId;
      const isNew = change.rowId.startsWith('new:');
      const id = isNew ? (newRows.get(rowKey) ?? input.newId()) : change.rowId;
      const rows = edits[field] ?? copyRows(base, field);
      const existing = rows.find((row) => row.id === id);
      const row: ObligationEdit = existing ?? { id, cells: {} };
      const previous = row.cells[change.column] ?? null;
      if (previous === change.value && !evidence.length) return false;
      if (isNew) newRows.set(rowKey, id);
      edits[field] = rows;
      if (!existing) rows.push(row);
      const decision = base.obligations?.[field]?.rows.find(
        (state) => state.id === id,
      );
      const sourceKey = field + '/' + id;
      const sources =
        rowSources.get(sourceKey) ??
        new Map(Object.entries(decision?.cellEvidence ?? {}));
      if (
        decision?.balanceEvidence &&
        row.balanceEvidence === undefined &&
        balanceColumns.includes(change.column)
      ) {
        const legacy = {
          ...decision.balanceEvidence,
          quote: decision.balanceQuote,
        };
        for (const column of balanceColumns) {
          if (row.cells[column] != null && !sources.has(column))
            sources.set(column, [legacy]);
        }
        row.balanceEvidence = null;
      }
      const exact = evidence.flatMap(
        ({ documentId, fragment, quote, independent, scanCheck }) =>
          fragment
            ? [
                {
                  documentId,
                  revision: fragment.revision,
                  fragmentId: fragment.id,
                  quote,
                  ...(scanCheck && { scanCheck }),
                  ...(independent && { independent }),
                },
              ]
            : [],
      );
      if (exact.length && change.value !== null)
        sources.set(change.column, exact);
      else sources.delete(change.column);
      row.cells[change.column] = change.value;
      rowSources.set(sourceKey, sources);
      return true;
    },
    conflictingNewRow() {
      for (const field of ['debts', 'businessDebts'] as const) {
        const proposed = edits[field];
        if (!proposed) continue;
        const recorded = new Set(
          base.obligations?.[field]?.rows.map(({ id }) => id),
        );
        const known = proposed.filter(({ id }) => recorded.has(id));
        const excluded = excludedObligationRows(base, field);
        for (const { id, cells } of proposed) {
          if (recorded.has(id)) continue;
          if (!cells.contractNumber) continue;
          const exclusion = excluded.find(
            (row) =>
              sameObligationCells(row.cells, cells) ||
              sameContractIdentity(row.cells, cells),
          );
          if (exclusion)
            return {
              field,
              rowId: exclusion.id,
              errorCode: 'OBLIGATION_EXCLUDED',
            } as const;
          const matches = known.filter(
            (row) =>
              sameObligationCells(row.cells, cells) ||
              sameContractIdentity(row.cells, cells),
          );
          if (matches.length > 1)
            return {
              field,
              errorCode: 'OBLIGATION_IDENTITY_AMBIGUOUS',
            } as const;
          const existing = matches[0];
          if (existing)
            return {
              field,
              ...(recorded.has(existing.id) && { rowId: existing.id }),
              errorCode: sameObligationCells(existing.cells, cells)
                ? 'OBLIGATION_ALREADY_RECORDED'
                : 'OBLIGATION_IDENTITY_CONFLICT',
            } as const;
          known.push({ id, cells });
        }
      }
      return undefined;
    },
    finish(work: WorkFacts) {
      if (!Object.keys(edits).length) return work;
      return editObligations(work, edits, input.readableFields, {
        authorKind: 'agent',
        actorId: input.actorId,
        revision: input.revision,
        quotes: new Map(),
        cellEvidence(field, id) {
          const sources = rowSources.get(field + '/' + id);
          return sources && Object.fromEntries(sources);
        },
      });
    },
    createdRows() {
      return newRows.size ? Object.fromEntries(newRows) : undefined;
    },
  };
}
