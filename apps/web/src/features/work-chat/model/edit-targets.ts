import type { WorkView } from '@anyko/contracts/works';

const collectionFields = ['debts', 'businessDebts'] as const;

export function obligationTargets(view: WorkView) {
  if (view.work.packageVersion !== 'bfl-bankruptcy-v16') return [];
  return collectionFields.flatMap((field) => {
    const values = view.facts.values[field];
    if (!Array.isArray(values)) return [];
    return (
      view.facts.obligations?.[field]?.rows.map(({ id }, index) => {
        const row = values[index];
        const creditor = row?.creditorLegalName || row?.name;
        const number = row?.contractNumber;
        return {
          label:
            [creditor, number && 'договор № ' + number]
              .filter(Boolean)
              .join(' · ') || 'Договор ' + String(index + 1),
          value: field + '/' + id,
          field,
          rowId: id,
        };
      }) ?? []
    );
  });
}
