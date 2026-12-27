import type { GenerationStore } from '..';
import type { FileId, GenerationId, WorkId } from '../../../platform/ids';
import type { WorkspaceScope } from '../../../platform/scope/workspace-scope';

// Метаданные файла. Доступ проверяет сценарий скачивания.
export const readGenerationFile =
  (deps: { store: GenerationStore }) =>
  (
    scope: WorkspaceScope,
    workId: WorkId,
    generationId: GenerationId,
    fileId: FileId | undefined,
  ) =>
    deps.store.file(scope.workspaceId, workId, generationId, fileId);
