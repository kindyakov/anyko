import type { FieldKey, FieldValues } from '@anyko/contracts/catalog';
import type { WorkView } from '@anyko/contracts/works';
import { familyStatementNeedsReview } from '@anyko/document-values/bankruptcy-projection';
import { postalLookupAddress } from '@anyko/document-values/statement-layout';
import { Button } from '@anyko/ui';

import {
  familyConfirmationLines,
  familyConfirmations,
} from '@/features/fact-review/model/review';

import { PostalCodeLookup } from './postal-code-lookup';

export function ReviewFieldActions({
  fieldKey,
  values,
  view,
  busy,
  onApply,
}: {
  fieldKey: FieldKey;
  values: FieldValues;
  view: WorkView;
  busy: boolean;
  onApply: (patch: Partial<FieldValues>) => void;
}) {
  if (fieldKey === 'familyDetails') {
    const current = values.familyDetails;
    const lines = familyConfirmationLines(current);
    if (!lines)
      return typeof current === 'string' &&
        familyStatementNeedsReview(current) ? (
        <p className="mt-2 text-sm text-amber-200" role="status">
          Проверьте формулировку от первого лица.
        </p>
      ) : null;
    return (
      <div className="mt-3 flex flex-wrap gap-2">
        {familyConfirmations.map((statement) => {
          const confirmed = lines.includes(statement);
          return (
            <Button
              key={statement}
              size="sm"
              variant="secondary"
              disabled={busy}
              aria-pressed={confirmed}
              onClick={() => {
                const next = confirmed
                  ? lines.filter((line) => line !== statement)
                  : [...lines, statement];
                onApply({ familyDetails: next.join('\n') || null });
              }}
            >
              {statement}
            </Button>
          );
        })}
      </div>
    );
  }
  if (fieldKey !== 'postalCode' || values.postalCode) return null;
  const address = postalLookupAddress(values);
  return address ? (
    <PostalCodeLookup
      key={`${String(view.work.revision)}:${address}`}
      workId={view.work.id}
      revision={view.work.revision}
      disabled={busy}
      hasUnsavedAddress={postalLookupAddress(view.facts.values) !== address}
      onFound={(postalCode) => {
        onApply({ postalCode });
      }}
    />
  ) : null;
}
