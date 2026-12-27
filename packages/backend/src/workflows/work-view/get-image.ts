import type { DocumentsModule } from '../../modules/documents';
import type { WorksModule } from '../../modules/works';
import type { DocumentId, WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';

import { readWorkDocument } from './require-work-document';

// Изображение страницы исходного документа работы.
export const getImage =
  (deps: { works: WorksModule; documents: DocumentsModule }) =>
  async (
    scope: WorkspaceScope,
    workId: WorkId,
    documentId: DocumentId,
    index: number,
    revision?: number,
  ) =>
    readWorkDocument(
      deps.works.queries,
      scope,
      workId,
      documentId,
      revision,
      (ref) => deps.documents.internal.queries.image({ ...ref, index }),
    );
