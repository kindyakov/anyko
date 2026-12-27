import { canonicalCalendarDate } from '@anyko/document-values/calendar-date';
import { canonicalMoneyAmount } from '@anyko/document-values/money';
import { obligationFields } from '@anyko/document-values/obligations';

import { AppError, type FieldErrorCode } from '../../../platform/errors';
import type {
  FieldDefinition,
  FieldRow,
  FieldValues,
} from '../../../profiles/fields';
import {
  type BalanceEvidence,
  balanceEvidenceKey,
  type ObligationCellSources,
  type ObligationEdit,
  type ObligationEdits,
  type ObligationField,
  type ObligationState,
} from '../obligation-schema';
import type { WorkFacts } from '../schemas';

import { cellSourceDocumentIds } from './obligation-evidence';

export function trackedObligationFields(fields: readonly FieldDefinition[]) {
  return obligationFields.filter((key) =>
    fields.some(
      (field) =>
        field.key === key &&
        field.columns.some((column) => column.key === 'creditorRef'),
    ),
  );
}

export function sameObligationCells(a: FieldRow | null, b: FieldRow | null) {
  if (a === null || b === null) return a === b;
  return [...Object.keys(a), ...Object.keys(b)].every(
    (key) => (a[key] ?? null) === (b[key] ?? null),
  );
}

export function obligationCollectionValue(
  facts: WorkFacts,
  key: ObligationField,
) {
  const value = facts.values[key] ?? null;
  // Старый редактор сохранял [] после исключения последней строки.
  if (
    Array.isArray(value) &&
    value.length === 0 &&
    !facts.manual.includes(key) &&
    facts.obligations?.[key]?.history.at(-1)?.exclusionReason
  )
    return null;
  return value;
}

export function withObligationRows(
  facts: WorkFacts,
  fields: readonly FieldDefinition[],
): WorkFacts {
  const keys = trackedObligationFields(fields);
  if (!keys.length) return facts;
  const obligations = { ...facts.obligations };
  const values = { ...facts.values };
  for (const key of keys) {
    const value = obligationCollectionValue(facts, key);
    if (value === null && Array.isArray(values[key])) values[key] = null;
    if (obligations[key]) continue;
    if (!Array.isArray(value)) continue;
    obligations[key] = {
      rows: value.map((cells, index) => ({
        id: `legacy-${String(index + 1)}`,
        manual: facts.manual.includes(key) ? Object.keys(cells) : [],
        balanceEvidence: null,
      })),
      history: [],
    };
  }
  return { ...facts, values, obligations };
}

export function filterObligationEvidence(
  state: ObligationState,
  allows: (documentId: string) => boolean,
  { includeQuotes = false, includeHistorySources = false } = {},
): ObligationState {
  const available = (evidence: BalanceEvidence | null) =>
    evidence && allows(evidence.documentId) ? evidence : null;
  const result: ObligationState = {};
  for (const key of obligationFields) {
    const collection = state[key];
    if (!collection) continue;
    result[key] = {
      rows: collection.rows.map(
        ({ balanceQuote, balanceEvidence, cellEvidence, ...decision }) => {
          const evidence = available(balanceEvidence);
          const cells = Object.fromEntries(
            Object.entries(cellEvidence ?? {}).flatMap(([column, sources]) => {
              const allowed = sources
                .filter(({ documentId }) => allows(documentId))
                .map(
                  ({ documentId, revision, fragmentId, quote, scanCheck }) => ({
                    documentId,
                    revision,
                    fragmentId,
                    ...((includeQuotes || scanCheck) && quote && { quote }),
                    ...(scanCheck && { scanCheck }),
                  }),
                );
              return allowed.length ? [[column, allowed]] : [];
            }),
          );
          return {
            ...decision,
            balanceEvidence: evidence,
            ...(Object.keys(cells).length && { cellEvidence: cells }),
            ...(includeQuotes &&
              evidence &&
              balanceQuote !== undefined && { balanceQuote }),
          };
        },
      ),
      history: collection.history.flatMap(({ sourceDocumentIds, ...change }) =>
        sourceDocumentIds?.some((id) => !allows(id))
          ? []
          : [
              {
                ...change,
                beforeEvidence: available(change.beforeEvidence),
                afterEvidence: available(change.afterEvidence),
                ...(includeHistorySources &&
                  sourceDocumentIds && { sourceDocumentIds }),
              },
            ],
      ),
    };
  }
  return result;
}

export function obligationError(
  key: ObligationField,
  path: (string | number)[],
  code: FieldErrorCode = 'invalid_value',
): never {
  throw new AppError('INVALID_WORK_INPUT', 'invalid', {
    fields: [{ path: ['obligations', key, ...path], code }],
  });
}

function normalizeCells(
  item: ObligationEdit,
  key: ObligationField,
  index: number,
  field: FieldDefinition,
) {
  const cells: FieldRow = {};
  for (const [column, value] of Object.entries(item.cells)) {
    const definition = field.columns.find(
      (candidate) => candidate.key === column,
    );
    const path = [index, 'cells', column];
    if (!definition) obligationError(key, path);
    if (value !== null && value.length > definition.maxLength)
      obligationError(key, path, 'too_long');
    const text = value?.trim() || null;
    let normalized = text;
    if (text && definition.valueType === 'money') {
      normalized = canonicalMoneyAmount(text) ?? null;
      if (!normalized || normalized.startsWith('-'))
        obligationError(key, path, 'invalid_format');
    }
    if (text && definition.valueType === 'date' && !canonicalCalendarDate(text))
      obligationError(key, path, 'invalid_format');
    cells[column] = normalized;
  }
  if (!item.exclusionReason && !cells.name && !cells.creditorLegalName)
    obligationError(key, [index, 'cells', 'name'], 'required');
  return cells;
}

type Collection = NonNullable<ObligationState[ObligationField]>;
type EditContext = {
  actorId: string;
  revision: number;
  quotes: ReadonlyMap<string, string>;
  authorKind?: 'agent' | 'lawyer';
  cellEvidence?(
    field: ObligationField,
    id: string,
  ): ObligationCellSources | undefined;
};

function editCollection(
  facts: WorkFacts,
  key: ObligationField,
  field: FieldDefinition,
  edits: ObligationEdit[] | null,
  context: EditContext,
) {
  const previous = facts.values[key];
  const state = facts.obligations?.[key];
  const history: Collection['history'] = [...(state?.history ?? [])];
  const rows: Collection['rows'] = [];
  const values: FieldRow[] = [];
  const seen = new Set<string>();
  const latest = new Map(history.map((change) => [change.id, change]));
  const retired = new Set(
    [...latest.values()]
      .filter(({ after }) => after === null)
      .map(({ id }) => id),
  );
  const previousIds = new Map(
    state?.rows.map((row, index) => [row.id, { row, index }]),
  );
  if ((edits?.length ?? 0) > (field.limits.maxRows ?? 100))
    obligationError(key, [], 'too_big');
  for (const [index, item] of (edits ?? []).entries()) {
    const { id, exclusionReason } = item;
    const existing = previousIds.get(id);
    if (
      seen.has(id) ||
      retired.has(id) ||
      (id.startsWith('legacy-') && !existing)
    )
      obligationError(key, [index, 'id']);
    seen.add(id);
    const before =
      existing && Array.isArray(previous)
        ? (previous[existing.index] ?? null)
        : null;
    const cells =
      before && sameObligationCells(before, item.cells)
        ? before
        : normalizeCells(item, key, index, field);
    if (item.balanceEvidence && !cells.amountDate)
      obligationError(key, [index, 'cells', 'amountDate'], 'required');
    const beforeEvidence = existing?.row.balanceEvidence ?? null;
    if (
      beforeEvidence &&
      item.balanceEvidence === undefined &&
      cells.amountDate !== before?.amountDate
    )
      obligationError(key, [index, 'balanceEvidence'], 'required');
    const balanceEvidence =
      item.balanceEvidence === undefined
        ? beforeEvidence
        : item.balanceEvidence;
    const sourceChanged =
      JSON.stringify(balanceEvidence) !== JSON.stringify(beforeEvidence);
    const after = exclusionReason ? null : cells;
    const cellEvidence = after
      ? (context.cellEvidence?.(key, id) ??
        Object.fromEntries(
          Object.entries(existing?.row.cellEvidence ?? {}).filter(
            ([column]) =>
              (before?.[column] ?? null) === (after[column] ?? null),
          ),
        ))
      : undefined;
    const oldIndex = existing?.index ?? null;
    const newIndex = after ? rows.length : null;
    if (
      !sameObligationCells(before, after) ||
      sourceChanged ||
      oldIndex !== newIndex ||
      exclusionReason
    ) {
      const sourceDocumentIds = cellSourceDocumentIds(
        existing?.row.cellEvidence,
        cellEvidence,
      );
      history.push({
        actorId: context.actorId,
        revision: context.revision,
        id,
        before: before ?? (exclusionReason ? cells : null),
        after,
        beforeEvidence,
        afterEvidence: balanceEvidence,
        ...(sourceDocumentIds.length && { sourceDocumentIds }),
        beforePosition: oldIndex,
        afterPosition: newIndex,
        ...(exclusionReason && { exclusionReason }),
      });
    }
    if (!after) continue;
    const manual = new Set(existing?.row.manual);
    for (const { key: column } of field.columns) {
      if (
        context.authorKind !== 'agent' &&
        (before?.[column] ?? null) !== (after[column] ?? null)
      )
        manual.add(column);
    }
    if (sourceChanged && context.authorKind !== 'agent') {
      manual.add('amount');
      manual.add('amountDate');
    }
    const balanceQuote =
      balanceEvidence &&
      (context.quotes.get(balanceEvidenceKey(balanceEvidence)) ??
        (!sourceChanged ? existing?.row.balanceQuote : undefined));
    rows.push({
      id,
      manual: [...manual],
      balanceEvidence,
      ...(balanceQuote && { balanceQuote }),
      ...(cellEvidence && Object.keys(cellEvidence).length && { cellEvidence }),
    });
    values.push(after);
  }
  for (const id of previousIds.keys())
    if (!seen.has(id)) obligationError(key, [], 'required');
  return {
    rows,
    history,
    value: edits?.length === 0 || values.length > 0 ? values : null,
  };
}

function checkCreditorLinks(
  values: FieldValues,
  editedKeys: readonly ObligationField[],
) {
  const linked = new Map<string, FieldRow>();
  const orderedKeys = [
    ...obligationFields.filter((key) => !editedKeys.includes(key)),
    ...editedKeys,
  ];
  for (const key of orderedKeys) {
    const rows = values[key];
    if (!Array.isArray(rows)) continue;
    for (const [index, cells] of rows.entries()) {
      if (!cells.creditorRef) continue;
      const previous = linked.get(cells.creditorRef);
      for (const column of ['inn', 'ogrn']) {
        if (
          previous?.[column] &&
          cells[column] &&
          previous[column] !== cells[column]
        )
          obligationError(key, [index, 'cells', 'creditorRef']);
      }
      linked.set(cells.creditorRef, {
        ...previous,
        ...Object.fromEntries(
          Object.entries(cells).filter(([, value]) => value),
        ),
      });
    }
  }
}

export function editObligations(
  current: WorkFacts,
  edits: ObligationEdits,
  fields: readonly FieldDefinition[],
  context: EditContext,
): WorkFacts {
  const facts = withObligationRows(current, fields);
  const values = { ...facts.values };
  const obligations = { ...facts.obligations };
  const tracked = trackedObligationFields(fields);
  const edited: ObligationField[] = [];
  const manual = new Set(facts.manual);
  for (const key of obligationFields) {
    const draft = edits[key];
    if (draft === undefined) continue;
    const field = fields.find((definition) => definition.key === key);
    if (!field || !tracked.includes(key)) obligationError(key, []);
    const { rows, history, value } = editCollection(
      facts,
      key,
      field,
      draft,
      context,
    );
    values[key] = value;
    obligations[key] = { rows, history };
    if (draft?.length === 0) manual.add(key);
    else manual.delete(key);
    edited.push(key);
  }
  checkCreditorLinks(values, edited);
  return {
    ...facts,
    values,
    obligations,
    manual: [...manual],
  };
}
