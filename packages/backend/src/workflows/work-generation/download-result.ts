import {
  checksum,
  type ResourceLocks,
  type SourceStorage,
} from '../../modules/documents';
import type { GenerationModule } from '../../modules/generation';
import { WorkError, type WorksModule } from '../../modules/works';
import type { FileId, GenerationId, WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';
import { requireCleanSources, requireWork, workLockKey } from '../work-guards';

// Скачивание готового файла: доступ к работе, проверка контрольной суммы перед отдачей.
export const downloadResult =
  (deps: {
    works: WorksModule;
    generation: GenerationModule;
    storage: SourceStorage;
    locks: ResourceLocks;
  }) =>
  async (
    scope: WorkspaceScope,
    input: { workId: WorkId; generationId: GenerationId; fileId?: FileId },
  ) => {
    scope.require('works.read');
    await requireWork(deps.works.queries, scope, input.workId);
    await requireCleanSources(deps.works.queries, scope, input.workId);
    const file = await deps.generation.queries.file(
      scope,
      input.workId,
      input.generationId,
      input.fileId,
    );
    if (!file) throw new WorkError('NOT_FOUND');
    if (file.status !== 'succeeded' || !file.key || !file.checksum)
      throw new WorkError('NOT_READY');
    const bytes = await deps.storage.get(file.key);
    if ((await checksum(bytes)) !== file.checksum)
      throw new Error('INVALID_GENERATED_DOCUMENT');
    // Очистка может завершиться, пока уже прочитанные байты проходят проверку.
    await deps.locks.run(
      workLockKey(scope.workspaceId, input.workId),
      async () => {
        await requireWork(deps.works.queries, scope, input.workId);
        await requireCleanSources(deps.works.queries, scope, input.workId);
        const current = await deps.generation.queries.file(
          scope,
          input.workId,
          input.generationId,
          input.fileId,
        );
        if (
          !current ||
          current.key !== file.key ||
          current.checksum !== file.checksum
        )
          throw new WorkError('NOT_FOUND');
      },
    );
    // Только выпуски прежнего процесса носили префикс по состоянию подтверждения.
    const { confirmed, referenceDate } = file.generation;
    return {
      bytes,
      filename:
        !confirmed && referenceDate === null
          ? `draft-${file.filename}`
          : file.filename,
    };
  };
