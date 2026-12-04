import type { FactsStore } from '..';
import type { WorkId } from '../../../platform/ids';
import type { WorkspaceScope } from '../../../platform/scope/workspace-scope';
import { bflFactPolicy } from '../../../profiles/bfl/fact-policy';
import { createFactRules } from '../domain/values';

// Подтверждение всех сведений: выполняется сценарием правки после проверки ревизии.
export const confirmValues =
  (deps: { store: FactsStore }) =>
  async (scope: WorkspaceScope, input: { workId: WorkId }) => {
    scope.require('works.edit');
    const policy =
      (await deps.store.policy?.(scope.workspaceId, input.workId)) ??
      bflFactPolicy;
    const { confirmFacts } = createFactRules(policy);
    await deps.store.save(
      scope.workspaceId,
      input.workId,
      confirmFacts(
        await deps.store.get(scope.workspaceId, input.workId, policy),
      ),
      policy,
    );
  };
