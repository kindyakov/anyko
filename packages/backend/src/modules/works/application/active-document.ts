import type { DocumentId, WorkId } from '#backend/platform/ids';
import type { WorkspaceScope } from '#backend/platform/scope/workspace-scope';

import type { WorkStore } from '..';

export const activeDocument =
  (deps: { store: WorkStore }) =>
  (scope: WorkspaceScope, workId: WorkId, documentId: DocumentId) =>
    deps.store.activeDocument(scope.workspaceId, workId, documentId);
