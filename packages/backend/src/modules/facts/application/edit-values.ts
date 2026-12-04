import type { WorkId } from '#backend/platform/ids';
import type { WorkspaceScope } from '#backend/platform/scope/workspace-scope';
import { bflFactPolicy } from '#backend/profiles/bfl/fact-policy';

import type { FactsStore, FieldValues } from '..';
import { createFactRules } from '../domain/values';

// Ручная правка значений: поля, изменённые юристом, помечаются как ручные (правила в editFacts).
export const editValues =
  (deps: { store: FactsStore }) =>
  async (
    scope: WorkspaceScope,
    input: { workId: WorkId; values: Partial<FieldValues> },
  ) => {
    scope.require('works.edit');
    const policy =
      (await deps.store.policy?.(scope.workspaceId, input.workId)) ??
      bflFactPolicy;
    const { editFacts } = createFactRules(policy);
    const current = await deps.store.get(
      scope.workspaceId,
      input.workId,
      policy,
    );
    const next = editFacts(current, input.values);
    await deps.store.save(scope.workspaceId, input.workId, next, policy);
    return { before: current.values, after: next.values };
  };
