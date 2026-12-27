import type { FieldDefinition } from '../../../profiles/fields';
import type { ObligationField, ObligationState } from '../obligation-schema';
import type { DraftRevisionOrigin } from '../revisions';
import type { WorkFacts } from '../schemas';

import {
  sameObligationCells,
  trackedObligationFields,
  withObligationRows,
} from './obligation-draft';
import { cellSourceDocumentIds } from './obligation-evidence';

type Collection = NonNullable<ObligationState[ObligationField]>;

function indexedRows(
  facts: WorkFacts,
  field: ObligationField,
  state: Collection | undefined,
) {
  const values = facts.values[field];
  return new Map(
    Array.isArray(values)
      ? state?.rows.flatMap((row, position) => {
          const cells = values[position];
          return cells
            ? [
                [
                  row.id,
                  {
                    cells,
                    position,
                    evidence: row.balanceEvidence,
                    cellEvidence: row.cellEvidence,
                  },
                ] as const,
              ]
            : [];
        })
      : [],
  );
}

export function restoreDraft(
  current: WorkFacts,
  target: WorkFacts,
  fields: readonly FieldDefinition[],
  { actorId, previousRevision }: DraftRevisionOrigin,
): WorkFacts {
  const before = withObligationRows(current, fields);
  const after = withObligationRows(target, fields);
  const obligations = { ...after.obligations };
  for (const field of trackedObligationFields(fields)) {
    const old = before.obligations?.[field];
    const restored = after.obligations?.[field];
    if (!old && !restored) continue;
    const history = [...(old?.history ?? [])];
    const oldRows = indexedRows(before, field, old);
    const newRows = indexedRows(after, field, restored);
    for (const id of new Set([...oldRows.keys(), ...newRows.keys()])) {
      const prior = oldRows.get(id);
      const next = newRows.get(id);
      if (
        prior?.position === next?.position &&
        sameObligationCells(prior?.cells ?? null, next?.cells ?? null) &&
        JSON.stringify(prior?.evidence) === JSON.stringify(next?.evidence)
      )
        continue;
      const sourceDocumentIds = cellSourceDocumentIds(
        prior?.cellEvidence,
        next?.cellEvidence,
      );
      history.push({
        id,
        revision: previousRevision + 1,
        actorId,
        before: prior?.cells ?? null,
        after: next?.cells ?? null,
        beforePosition: prior?.position ?? null,
        afterPosition: next?.position ?? null,
        beforeEvidence: prior?.evidence ?? null,
        afterEvidence: next?.evidence ?? null,
        ...(sourceDocumentIds.length && { sourceDocumentIds }),
      });
    }
    obligations[field] = { rows: restored?.rows ?? [], history };
  }
  return { ...after, obligations };
}
