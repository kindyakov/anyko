import type { WorkId } from '#backend/platform/ids';
import type { WorkspaceScope } from '#backend/platform/scope/workspace-scope';

import type { WorkStore } from '..';

// Работа в доверенной области или null. Внутренний запрос: право проверяет вызывающий сценарий.
export const findWork =
  (deps: { store: WorkStore }) => (scope: WorkspaceScope, workId: WorkId) =>
    deps.store.get(scope.workspaceId, workId);
