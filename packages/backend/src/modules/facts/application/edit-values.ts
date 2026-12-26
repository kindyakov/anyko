import type { FactsStore, FieldValues } from '..';
import { AppError } from '../../../platform/errors';
import type { WorkId } from '../../../platform/ids';
import type { WorkspaceScope } from '../../../platform/scope/workspace-scope';
import type { FieldDefinition } from '../../../profiles/fields';
import {
  editObligations,
  sameObligationCells,
  trackedObligationFields,
} from '../domain/obligation-draft';
import { editFacts } from '../domain/values';
import type { ObligationEdits } from '../obligation-schema';

export interface EditValuesInput {
  workId: WorkId;
  values: Partial<FieldValues>;
  fields: readonly FieldDefinition[];
  obligations?: {
    edits: ObligationEdits;
    revision: number;
    quotes: ReadonlyMap<string, string>;
  };
}

// Ручная правка значений: поля, изменённые юристом, помечаются как ручные (правила в editFacts).
export const editValues =
  (deps: { store: FactsStore }) =>
  async (scope: WorkspaceScope, input: EditValuesInput) => {
    scope.require('works.edit');
    const current = await deps.store.get(scope.workspaceId, input.workId);
    const tracked = trackedObligationFields(input.fields);
    for (const key of tracked) {
      if (!Object.hasOwn(input.values, key)) continue;
      const before = current.values[key] ?? null;
      const after = input.values[key] ?? null;
      const unchanged =
        Array.isArray(before) && Array.isArray(after)
          ? before.length === after.length &&
            before.every((row, index) =>
              sameObligationCells(row, after[index] ?? null),
            )
          : before === after;
      if (!unchanged || input.obligations?.edits[key] !== undefined)
        throw new AppError('INVALID_WORK_INPUT', 'invalid', {
          fields: [{ path: ['values', key], code: 'invalid_value' }],
        });
    }
    const values = Object.fromEntries(
      Object.entries(input.values).filter(
        ([key]) => !tracked.some((field) => field === key),
      ),
    );
    const edited = input.obligations
      ? editObligations(current, input.obligations.edits, input.fields, {
          actorId: scope.userId,
          revision: input.obligations.revision,
          quotes: input.obligations.quotes,
        })
      : current;
    const next = editFacts(edited, values, input.fields);
    await deps.store.save(scope.workspaceId, input.workId, next);
    return { before: current.values, after: next.values };
  };
