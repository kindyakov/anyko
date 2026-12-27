import type { FieldDefinition } from '../../../profiles/fields';
import type {
  ObligationCellEvidence,
  ObligationEdit,
  ObligationEdits,
  ObligationField,
} from '../obligation-schema';
import type { WorkFacts } from '../schemas';

import { editObligations } from './obligation-draft';
import { balanceColumns } from './obligation-evidence';

type Evidence = WorkFacts['candidates'][number]['evidence'][number];

function copyRows(facts: WorkFacts, field: ObligationField): ObligationEdit[] {
  const values = facts.values[field];
  return (
    facts.obligations?.[field]?.rows.map(({ id }, index) => ({
      id,
      cells: Array.isArray(values) ? { ...values[index] } : {},
    })) ?? []
  );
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
      const exact = evidence.flatMap(({ documentId, fragment, quote }) =>
        fragment
          ? [
              {
                documentId,
                revision: fragment.revision,
                fragmentId: fragment.id,
                quote,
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

export function remainingObligationCellEvidence(
  collection: NonNullable<
    NonNullable<WorkFacts['obligations']>[ObligationField]
  >,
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
          if (remaining.length) return [[column, remaining]];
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
