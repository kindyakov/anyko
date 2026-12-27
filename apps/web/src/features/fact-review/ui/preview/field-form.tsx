import { Table2 } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';

import type {
  DocumentPackage,
  FieldKey,
  FieldValue,
  FieldValues,
} from '@anyko/contracts/catalog';
import { hasSubmittedAttachments } from '@anyko/document-values/attachments';
import { Disclosure } from '@anyko/ui';

import { FieldEditor } from '../work-fields';

export function FieldForm({
  pack,
  paperValues,
  disabled,
  customEditor,
  form,
  formOpen,
  setFormOpen,
  onChange,
}: {
  pack: DocumentPackage;
  paperValues: FieldValues;
  disabled: boolean;
  customEditor?:
    ((field: DocumentPackage['fields'][number]) => ReactNode) | undefined;
  form: RefObject<HTMLDivElement | null>;
  formOpen: boolean;
  setFormOpen: (open: boolean) => void;
  onChange: (key: FieldKey, value: FieldValue) => void;
}) {
  return (
    <Disclosure
      open={formOpen}
      onOpenChange={setFormOpen}
      className="glass mt-6 rounded-3xl border border-white/[0.08] px-5 py-2 sm:px-6"
      title={
        <span className="flex items-center gap-3">
          <span className="grid size-9 place-items-center rounded-xl border border-white/10 bg-white/[0.03]">
            <Table2 size={16} />
          </span>
          <span>
            <span className="block">Все поля и таблицы формой</span>
            <span className="text-muted block text-xs font-normal">
              Строки кредиторов, имущества и счетов; отсутствие записей и
              неизвестный состав
            </span>
          </span>
        </span>
      }
    >
      <div
        ref={form}
        className="grid gap-4 sm:grid-cols-2 [&_[data-review-highlight]]:outline-2 [&_[data-review-highlight]]:outline-offset-2 [&_[data-review-highlight]]:outline-rose-500"
      >
        {pack.fields
          .filter(
            ({ key }) =>
              !hasSubmittedAttachments(pack.fields) ||
              (key !== 'attachments' && key !== 'submittedAttachments'),
          )
          .sort((a, b) => {
            if (Boolean(a.choices) !== Boolean(b.choices))
              return a.choices ? -1 : 1;
            return Number(b.columns.length > 0) - Number(a.columns.length > 0);
          })
          .map(
            (field) =>
              customEditor?.(field) ?? (
                <FieldEditor
                  key={field.key}
                  field={field}
                  value={paperValues[field.key] ?? null}
                  disabled={disabled}
                  onChange={(next) => {
                    onChange(field.key, next);
                  }}
                />
              ),
          )}
      </div>
    </Disclosure>
  );
}

export function LegacyPaperFields({
  fields,
  values,
  disabled,
  onChange,
}: {
  fields: DocumentPackage['fields'];
  values: FieldValues;
  disabled: boolean;
  onChange: (key: FieldKey, value: FieldValue) => void;
}) {
  return fields.map((field) => (
    <FieldEditor
      key={field.key}
      field={field}
      value={values[field.key] ?? null}
      disabled={disabled}
      onChange={(next) => {
        onChange(field.key, next);
      }}
    />
  ));
}
