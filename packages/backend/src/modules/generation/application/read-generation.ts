import type { GenerationId, WorkId } from '#backend/platform/ids';
import type { WorkspaceScope } from '#backend/platform/scope/workspace-scope';

import type { GenerationStore } from '..';

// Результат генерации работы. Внутренний запрос: сценарий скачивания проверяет право.
export const readGeneration =
  (deps: { store: GenerationStore }) =>
  (scope: WorkspaceScope, workId: WorkId, generationId: GenerationId) =>
    deps.store.get(scope.workspaceId, workId, generationId);
