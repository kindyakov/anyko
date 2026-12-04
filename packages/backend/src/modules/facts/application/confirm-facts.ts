import type { WorkId } from '#backend/platform/ids';
import type { WorkspaceScope } from '#backend/platform/scope/workspace-scope';
import { bflFactPolicy } from '#backend/profiles/bfl/fact-policy';

import type { FactsStore } from '..';
import { createFactRules } from '../domain/values';

// Подтверждение полей пакета выполняется после проверки ревизии работы.
export const confirmValues =
  (deps: { store: FactsStore }) =>
  async (
    scope: WorkspaceScope,
    input: { workId: WorkId; fields: readonly string[] },
  ) => {
    scope.require('works.edit');
    const policy =
      (await deps.store.policy?.(scope.workspaceId, input.workId)) ??
      bflFactPolicy;
    const { confirmFacts } = createFactRules(policy, new Set(input.fields));
    await deps.store.save(
      scope.workspaceId,
      input.workId,
      confirmFacts(
        await deps.store.get(scope.workspaceId, input.workId, policy),
      ),
      policy,
    );
  };
