import type { WorkId } from '#backend/platform/ids';
import type { WorkspaceScope } from '#backend/platform/scope/workspace-scope';
import type { FactPolicy } from '#backend/profiles/fact-policy';

import type { FactsStore } from '..';

// Сведения работы. Внутренний запрос: сценарий, который его вызывает, проверяет право.
export const readFacts =
  (deps: { store: FactsStore }) =>
  (scope: WorkspaceScope, workId: WorkId, policy?: FactPolicy) =>
    deps.store.get(scope.workspaceId, workId, policy);
