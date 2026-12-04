import type { WorkId } from '#backend/platform/ids';
import type { WorkspaceScope } from '#backend/platform/scope/workspace-scope';

import type { WorkStore } from '..';

// Курсор событий работы. Читается раньше данных: параллельные изменения придут повторно, но не пропадут.
export const readCursor =
  (deps: { store: WorkStore }) => (scope: WorkspaceScope, workId: WorkId) =>
    deps.store.cursor(scope.workspaceId, workId);
