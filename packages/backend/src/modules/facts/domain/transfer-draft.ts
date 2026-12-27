import type { FieldDefinition } from '../../../profiles/fields';
import type { WorkFacts } from '../schemas';

import { withObligationRows } from './obligation-draft';
import { packageFacts } from './values';

export function transferDraft(
  current: WorkFacts,
  fields: readonly FieldDefinition[],
  compatible: ReadonlySet<string>,
  evidenceChanged: ReadonlySet<string>,
) {
  const kept = packageFacts(
    current,
    fields.filter(({ key }) => compatible.has(key)),
  );
  const needsReview = new Set(kept.needsReview ?? []);
  for (const key of evidenceChanged)
    if (kept.values[key] != null) needsReview.add(key);

  const { obligations, ...facts } = kept;
  for (const key of new Set([...kept.manual, ...kept.confirmed])) {
    if (Array.isArray(kept.values[key]) && !hasObligationDecisions(key, kept))
      needsReview.add(key);
  }

  return withObligationRows(
    packageFacts(
      {
        ...facts,
        confirmed: facts.confirmed.filter((key) => facts.values[key] != null),
        needsReview: [...needsReview],
        ...(obligations && {
          obligations: {
            ...(compatible.has('debts') && { debts: obligations.debts }),
            ...(compatible.has('businessDebts') && {
              businessDebts: obligations.businessDebts,
            }),
          },
        }),
      },
      fields,
    ),
    fields,
  );
}

function hasObligationDecisions(key: string, facts: WorkFacts) {
  return (
    (key === 'debts' || key === 'businessDebts') &&
    facts.obligations?.[key] !== undefined
  );
}
