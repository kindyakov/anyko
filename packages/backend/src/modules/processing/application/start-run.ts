import type { WorkRunStart } from '..';

import type { WorkProcessingStore } from './work-ports';

// Постановка запуска в очередь: строка запуска и исходящее сообщение в одной транзакции (вызывает сценарий).
export const startRun =
  (deps: { store: WorkProcessingStore; newId: () => string }) =>
  async (
    scope: { workspaceId: string; userId: string },
    input: WorkRunStart,
  ) => {
    const id = deps.newId();
    await deps.store.start({
      id,
      workspaceId: scope.workspaceId,
      workId: input.workId,
      kind: input.kind,
      inputRevision: input.inputRevision,
      ...(input.agentControl && { agentControl: input.agentControl }),
      waitForSources: input.waitForSources ?? false,
      documentIds: input.documentIds,
      ...(input.localSourceRevisions && {
        localSourceRevisions: input.localSourceRevisions,
      }),
      ...(input.sourceRevisions && {
        sourceRevisions: input.sourceRevisions,
      }),
      settingsRevision: input.settingsRevision,
      generationId: input.generationId,
      correlationId: input.correlationId,
      actorId: scope.userId,
      modelSnapshot: input.modelSnapshot,
    });
    return id;
  };
