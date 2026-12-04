import type { WorkSearch, WorkStore } from '..';

export const listWorks =
  (deps: { store: WorkStore }) =>
  async (scope: WorkspaceScope, input: WorkSearch) => {
    scope.require('works.read');
    return deps.store.list(scope.workspaceId, input);
  };
import type { WorkspaceScope } from '#backend/platform/scope/workspace-scope';
