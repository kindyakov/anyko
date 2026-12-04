import { brandGenerationId, type WorkId } from '#backend/platform/ids';
import type { WorkspaceScope } from '#backend/platform/scope/workspace-scope';

import type { FieldValues, GenerationStore, GenerationTemplate } from '..';

// Запись результата с файлами по шаблонам пакета. Внутри транзакции запуска (вызывает сценарий).
export const createGeneration =
  (deps: { store: GenerationStore; newId: () => string }) =>
  async (
    scope: WorkspaceScope,
    input: {
      workId: WorkId;
      revision: number;
      confirmed: boolean;
      values: FieldValues;
      packageVersion: string;
      templates: GenerationTemplate[];
    },
  ) => {
    const id = brandGenerationId(deps.newId());
    await deps.store.create({
      id,
      workspaceId: scope.workspaceId,
      workId: input.workId,
      revision: input.revision,
      confirmed: input.confirmed,
      values: input.values,
      packageVersion: input.packageVersion,
      files: input.templates.map((template) => ({
        id: deps.newId(),
        templateVersion: template.templateVersion,
        title: template.title,
        filename: template.filename,
      })),
    });
    return id;
  };
