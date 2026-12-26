import type { DocumentPackage, FieldValues } from '@anyko/contracts/catalog';
import type {
  ObligationEdit,
  ObligationEdits,
  ObligationField,
  ObligationState,
} from '@anyko/contracts/works';
import { obligationFields } from '@anyko/document-values/obligations';

export function trackedObligationFields(
  pack: DocumentPackage,
): ObligationField[] {
  return obligationFields.filter((key) =>
    pack.fields.some(
      (field) =>
        field.key === key &&
        field.columns.some((column) => column.key === 'creditorRef'),
    ),
  );
}

export function asObligationField(key: string) {
  return obligationFields.find((candidate) => candidate === key);
}

export function savedObligations(
  values: FieldValues,
  state: ObligationState | undefined,
  key: ObligationField,
): ObligationEdit[] | null {
  const cells = values[key];
  if (!Array.isArray(cells)) return null;
  return (state?.[key]?.rows ?? []).flatMap(({ id }, index) => {
    const row = cells[index];
    return row ? [{ id, cells: row }] : [];
  });
}

export function previewObligationValues(
  values: FieldValues,
  edits: ObligationEdits,
): FieldValues {
  const preview = { ...values };
  for (const key of obligationFields) {
    const rows = edits[key];
    if (rows === undefined) continue;
    const active = rows?.filter(({ exclusionReason }) => !exclusionReason);
    preview[key] =
      rows?.length && !active?.length
        ? null
        : (active?.map(({ cells }) => cells) ?? null);
  }
  return preview;
}
