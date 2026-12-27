import type { SourceStorage } from '../../modules/documents';

import { downloadResult } from './download-result';
import { startGeneration } from './start-generation';

type WorkGenerationDeps = Parameters<typeof startGeneration>[0] & {
  storage: SourceStorage;
};

// Процесс «генерация документов»: старт запуска и скачивание результата. Исполнение запуска
// находится в workflows/work-generation/run-generation.
export function createWorkGeneration(deps: WorkGenerationDeps) {
  return {
    startGeneration: startGeneration(deps),
    downloadResult: downloadResult(deps),
  };
}
export type WorkGeneration = ReturnType<typeof createWorkGeneration>;
