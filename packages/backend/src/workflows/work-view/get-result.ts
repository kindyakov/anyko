import type { DocumentsModule } from '../../modules/documents';
import type { WorksModule } from '../../modules/works';
import type { DocumentId, WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';

import { requireWorkDocument } from './require-work-document';

// Результат распознавания документа работы доступен с правом works.read.
export const getResult =
  (deps: { works: WorksModule; documents: DocumentsModule }) =>
  async (
    scope: WorkspaceScope,
    workId: WorkId,
    documentId: DocumentId,
    revision?: number,
  ) => {
    const ref = await requireWorkDocument(
      deps.works.queries,
      scope,
      workId,
      documentId,
      revision,
    );
    return deps.documents.internal.queries.result(ref);
  };

export const getFragment =
  (deps: { works: WorksModule; documents: DocumentsModule }) =>
  async (
    scope: WorkspaceScope,
    workId: WorkId,
    address: { documentId: DocumentId; revision: number; fragmentId: string },
  ) => {
    const ref = await requireWorkDocument(
      deps.works.queries,
      scope,
      workId,
      address.documentId,
      address.revision,
    );
    return deps.documents.internal.queries.fragment({
      workspaceId: ref.workspaceId,
      ...address,
    });
  };
