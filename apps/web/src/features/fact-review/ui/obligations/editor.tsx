import { Fieldset } from '@base-ui/react';
import { Plus } from 'lucide-react';

import type { DocumentPackage, FieldRow } from '@anyko/contracts/catalog';
import type { ObligationField, WorkView } from '@anyko/contracts/works';
import { Button } from '@anyko/ui';

import type { FactsForm } from '../facts-form';
import type { OpenSource } from '../review/source-fragments';

import { ObligationHistory } from './history';
import { ObligationRow } from './row';

export function ObligationEditor({
  view,
  facts,
  field,
  fieldKey,
  disabled,
  onOpen,
}: {
  view: WorkView;
  facts: FactsForm;
  field: DocumentPackage['fields'][number];
  fieldKey: ObligationField;
  disabled: boolean;
  onOpen: OpenSource;
}) {
  const value = facts.obligationRows(fieldKey);
  const rows = value ?? [];
  const active = facts.values[fieldKey];
  const activeCount = Array.isArray(active) ? active.length : 0;
  const absenceRecorded = Array.isArray(active) && activeCount === 0;
  const allRows = facts.obligationFields.flatMap(
    (key) => facts.obligationRows(key) ?? [],
  );
  const creditors = new Map<string, FieldRow>();
  for (const { cells, exclusionReason } of allRows) {
    if (
      cells.creditorRef &&
      !exclusionReason &&
      (cells.name || cells.creditorLegalName) &&
      !creditors.has(cells.creditorRef)
    )
      creditors.set(cells.creditorRef, cells);
  }
  const state = view.facts.obligations?.[fieldKey];
  const savedValues = view.facts.values[fieldKey];
  const saved = new Map(
    state?.rows.map((decision, index) => [
      decision.id,
      {
        decision,
        amount: Array.isArray(savedValues)
          ? savedValues[index]?.amount
          : undefined,
      },
    ]),
  );
  const errors =
    facts.obligationErrors?.filter(
      ({ path }) => path[0] === 'obligations' && path[1] === fieldKey,
    ) ?? [];
  const move = (from: number, to: number) => {
    const row = rows[from];
    if (!row) return;
    const updated = [...rows];
    updated.splice(from, 1);
    updated.splice(to, 0, row);
    facts.changeObligations(fieldKey, updated);
  };
  return (
    <Fieldset.Root
      disabled={disabled}
      className="glass grid gap-3 rounded-2xl border border-white/[0.08] p-4 sm:col-span-full"
      data-field-editor={fieldKey}
    >
      <Fieldset.Legend className="font-heading text-sm font-bold">
        {field.label}
      </Fieldset.Legend>
      <p className="text-muted text-xs">
        {absenceRecorded
          ? 'Указано, что обязательств нет'
          : activeCount
            ? `Записей в таблице: ${String(activeCount)}`
            : 'Состав неизвестен'}
      </p>
      {errors.some(({ path }) => typeof path[2] !== 'number') && (
        <p role="alert" className="text-sm text-rose-200">
          Проверьте состав группы обязательств.
        </p>
      )}
      <ul className="grid gap-3">
        {rows.map((row, index) => (
          <ObligationRow
            key={row.id}
            view={view}
            row={row}
            field={field}
            index={index}
            length={rows.length}
            decision={saved.get(row.id)?.decision}
            savedAmount={saved.get(row.id)?.amount}
            disabled={disabled}
            creditors={creditors}
            errors={errors.filter(({ path }) => path[2] === index)}
            onOpen={onOpen}
            onChange={(updated) => {
              facts.changeObligations(
                fieldKey,
                rows.map((entry) => (entry.id === row.id ? updated : entry)),
              );
            }}
            onMove={(to) => {
              move(index, to);
            }}
            onRemove={() => {
              facts.changeObligations(
                fieldKey,
                rows.filter(({ id }) => id !== row.id),
              );
            }}
          />
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={disabled || rows.length >= (field.limits.maxRows ?? 100)}
          onClick={() => {
            facts.changeObligations(fieldKey, [
              ...rows,
              {
                id: crypto.randomUUID(),
                cells: { creditorRef: crypto.randomUUID() },
              },
            ]);
          }}
        >
          <Plus size={14} aria-hidden /> Добавить обязательство
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={disabled || rows.length > 0}
          aria-pressed={absenceRecorded}
          onClick={() => {
            facts.changeObligations(fieldKey, []);
          }}
        >
          Обязательств нет
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={disabled || rows.length > 0}
          aria-pressed={value === null}
          onClick={() => {
            facts.changeObligations(fieldKey, null);
          }}
        >
          Состав неизвестен
        </Button>
      </div>
      {state?.history.length ? (
        <ObligationHistory
          history={state.history}
          field={field}
          view={view}
          onOpen={onOpen}
        />
      ) : null}
    </Fieldset.Root>
  );
}
