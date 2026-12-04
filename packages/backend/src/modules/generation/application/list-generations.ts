import type { WorkId } from '#backend/platform/ids';
import type { WorkspaceScope } from '#backend/platform/scope/workspace-scope';

import type { GenerationStore } from '..';

// Последние результаты работы для представления. Внутренний запрос.
export const listGenerations =
  (deps: { store: GenerationStore }) =>
  (scope: WorkspaceScope, workId: WorkId) =>
    deps.store.list(scope.workspaceId, workId);
