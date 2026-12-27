import type { DocumentsModule } from '../../modules/documents';
import type { WorksModule } from '../../modules/works';
import type { DocumentId, WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';

import { readWorkDocument } from './require-work-document';

// Результат распознавания документа работы доступен с правом works.read.
export const getResult =
  (deps: { works: WorksModule; documents: DocumentsModule }) =>
  async (
    scope: WorkspaceScope,
    workId: WorkId,
    documentId: DocumentId,
    revision?: number,
  ) =>
    readWorkDocument(
      deps.works.queries,
      scope,
      workId,
      documentId,
      revision,
      (ref) => deps.documents.internal.queries.result(ref),
    );

export const getFragment =
  (deps: { works: WorksModule; documents: DocumentsModule }) =>
  async (
    scope: WorkspaceScope,
    workId: WorkId,
    address: { documentId: DocumentId; revision: number; fragmentId: string },
  ) =>
    readWorkDocument(
      deps.works.queries,
      scope,
      workId,
      address.documentId,
      address.revision,
      (ref) =>
        deps.documents.internal.queries.fragment({
          workspaceId: ref.workspaceId,
          ...address,
        }),
    );
