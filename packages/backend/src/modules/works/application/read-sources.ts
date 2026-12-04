import type { WorkId } from '#backend/platform/ids';
import type { WorkspaceScope } from '#backend/platform/scope/workspace-scope';

import type { WorkIoPort, WorkStore } from '..';

// Исходники работы и готовность к изменениям. Внутренний запрос: сценарий решает, что делать с ответом.
export const readSources =
  (deps: { store: WorkStore; io: WorkIoPort }) =>
  async (scope: WorkspaceScope, workId: WorkId) => {
    const documents = await deps.store.documents(scope.workspaceId, workId);
    const cleanupPending =
      documents.some((row) => row.deleted) ||
      !(await deps.io.clean(scope.workspaceId, workId));
    return { documents, cleanupPending };
  };
