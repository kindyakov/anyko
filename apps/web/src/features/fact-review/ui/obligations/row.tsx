import { Field } from '@base-ui/react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { useRef } from 'react';

import type { DocumentPackage, FieldRow } from '@anyko/contracts/catalog';
import type {
  ObligationEdit,
  ObligationField,
  ObligationState,
  WorkView,
} from '@anyko/contracts/works';
import { Button, Disclosure, Select } from '@anyko/ui';

import type { FactsForm } from '../facts-form';
import { type OpenSource, SourceFragments } from '../review/source-fragments';
import { TextSlot } from '../work-fields';

import { ObligationEvidence } from './evidence';

type Definition = DocumentPackage['fields'][number];
export type RowDecision = NonNullable<
  ObligationState[ObligationField]
>['rows'][number];
const mainColumns = new Set([
  'name',
  'contractNumber',
  'amount',
  'amountDate',
  'basis',
  'interest',
]);

function obligationLabel(cells: FieldRow) {
  return [cells.name ?? cells.creditorLegalName, cells.contractNumber]
    .filter(Boolean)
    .join(' · ');
}

export function ObligationRow({
  view,
  row,
  field,
  decision,
  savedCells,
  index,
  length,
  disabled,
  creditors,
  errors,
  onOpen,
  onChange,
  onMove,
  onRemove,
}: {
  view: WorkView;
  row: ObligationEdit;
  field: Definition;
  decision: RowDecision | undefined;
  savedCells: FieldRow | undefined;
  index: number;
  length: number;
  disabled: boolean;
  creditors: Map<string, FieldRow>;
  errors: NonNullable<FactsForm['obligationErrors']>;
  onOpen: OpenSource;
  onChange: (row: ObligationEdit) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
}) {
  const amountInput = useRef<HTMLTextAreaElement>(null);
  const number = String(index + 1);
  const label = `${field.label}, строка ${number}`;
  const evidence =
    row.balanceEvidence === undefined
      ? (decision?.balanceEvidence ?? null)
      : row.balanceEvidence;
  const amountEvidence =
    row.balanceEvidence === undefined &&
    row.cells.amount != null &&
    row.cells.amount === savedCells?.amount
      ? decision?.cellEvidence?.amount
      : undefined;
  const renderColumn = (column: Definition['columns'][number]) => {
    const evidence =
      row.cells[column.key] === savedCells?.[column.key]
        ? (decision?.cellEvidence?.[column.key]?.flatMap(
            ({ documentId, revision, fragmentId, quote, scanCheck }) =>
              scanCheck
                ? [
                    {
                      documentId,
                      imagePath: null,
                      quote: quote ?? '',
                      fragment: { revision, id: fragmentId },
                      scanCheck,
                    },
                  ]
                : [],
          ) ?? [])
        : [];
    return (
      <Field.Root key={column.key} className="grid gap-1">
        <Field.Label className="text-muted text-xs">{column.label}</Field.Label>
        <TextSlot
          label={`${label}, ${column.label}`}
          inputRef={column.key === 'amount' ? amountInput : undefined}
          value={row.cells[column.key] ?? null}
          disabled={disabled}
          multiline={column.key === 'basis'}
          maxLength={column.maxLength}
          tone="panel"
          onChange={(next) => {
            onChange({ ...row, cells: { ...row.cells, [column.key]: next } });
          }}
        />
        {column.key === 'amount' && row.cells.amount == null && (
          <span className="text-muted text-xs">Остаток неизвестен</span>
        )}
        {decision?.manual.includes(column.key) && (
          <span className="text-muted text-xs">Решение юриста</span>
        )}
        {evidence.length > 0 && (
          <Disclosure title="Чтения по оригиналу">
            <SourceFragments
              title="Фрагменты реквизита"
              evidence={evidence}
              documents={view.documents}
              onOpen={onOpen}
            />
          </Disclosure>
        )}
      </Field.Root>
    );
  };
  const ref = row.cells.creditorRef ?? '';
  const choices = [
    { value: ref, label: 'Текущая связь' },
    ...[...creditors]
      .filter(([id]) => id !== ref)
      .map(([id, cells]) => ({
        value: id,
        label: obligationLabel(cells),
      })),
    { value: 'new', label: 'Создать связь с отдельным кредитором' },
  ];
  return (
    <li className="grid gap-3 rounded-xl border border-white/10 bg-black/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">
          {obligationLabel(row.cells) || `Обязательство ${number}`}
        </h3>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={disabled || index === 0}
            aria-label={`Поднять строку ${number}`}
            onClick={() => {
              onMove(index - 1);
            }}
          >
            <ArrowUp size={14} aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={disabled || index === length - 1}
            aria-label={`Опустить строку ${number}`}
            onClick={() => {
              onMove(index + 1);
            }}
          >
            <ArrowDown size={14} aria-hidden />
          </Button>
        </div>
      </div>
      {errors.map(({ path, code }) => {
        const column = field.columns.find(({ key }) => key === path[4])?.label;
        const part =
          column ??
          (path[3] === 'balanceEvidence'
            ? 'Основание расчёта'
            : 'Обязательство');
        return (
          <p
            role="alert"
            key={JSON.stringify(path)}
            className="text-sm text-rose-200"
          >
            {part} ·{' '}
            {code === 'required'
              ? 'Заполните поле.'
              : 'Проверьте это значение.'}
          </p>
        );
      })}
      <div className="grid gap-1">
        <span className="text-muted text-xs">Связь с кредитором</span>
        <Select
          label={`${label}, связь с кредитором`}
          value={ref}
          items={choices}
          disabled={disabled}
          onValueChange={(id) => {
            const creditor = creditors.get(id);
            onChange({
              ...row,
              cells: {
                ...row.cells,
                creditorRef: id === 'new' ? crypto.randomUUID() : id,
                ...(creditor && {
                  name: creditor.name ?? creditor.creditorLegalName ?? null,
                }),
              },
            });
          }}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {field.columns
          .filter(({ key }) => mainColumns.has(key))
          .map(renderColumn)}
      </div>
      <ObligationEvidence
        view={view}
        label={label}
        value={evidence}
        amountEvidence={amountEvidence}
        disabled={disabled}
        onOpen={(document, page, selection) => {
          onOpen(document, page, selection, amountInput.current ?? undefined);
        }}
        onChange={(balanceEvidence) => {
          const changed =
            evidence &&
            balanceEvidence &&
            JSON.stringify(evidence) !== JSON.stringify(balanceEvidence);
          onChange({
            ...row,
            balanceEvidence,
            ...(changed && { cells: { ...row.cells, amountDate: null } }),
          });
        }}
      />
      <Disclosure title="Другие реквизиты обязательства">
        <div className="grid gap-3 py-2 sm:grid-cols-2 lg:grid-cols-3">
          {field.columns
            .filter(({ key }) => key !== 'creditorRef' && !mainColumns.has(key))
            .map(renderColumn)}
        </div>
      </Disclosure>
      <Disclosure title="Исключить из расчёта">
        <div className="grid gap-1 py-2">
          <span className="text-muted text-xs">Причина исключения</span>
          <TextSlot
            label={`${label}, причина исключения`}
            value={row.exclusionReason ?? null}
            multiline
            disabled={disabled}
            maxLength={500}
            tone="panel"
            onChange={(reason) => {
              const { id, cells, balanceEvidence } = row;
              onChange({
                id,
                cells,
                balanceEvidence,
                ...(reason?.trim() && { exclusionReason: reason }),
              });
            }}
          />
          {row.exclusionReason && (
            <p className="text-muted text-xs">
              Строка будет исключена при сохранении.
            </p>
          )}
        </div>
      </Disclosure>
      {!decision && (
        <Button
          variant="ghost"
          size="sm"
          className="justify-self-start"
          disabled={disabled}
          onClick={onRemove}
        >
          Удалить новую строку
        </Button>
      )}
    </li>
  );
}
