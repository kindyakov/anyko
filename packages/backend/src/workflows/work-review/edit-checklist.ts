import type { ReadTemplateRequirements } from '../../modules/templates';
import { WorkError, type WorksModule } from '../../modules/works';
import type { DocumentId, WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';
import type { UnitOfWork } from '../../platform/transactions';
import { requireWork } from '../work-guards';

export const editChecklistLink =
  (deps: {
    uow: UnitOfWork;
    works: WorksModule;
    templateRequirements: ReadTemplateRequirements;
  }) =>
  async (
    scope: WorkspaceScope,
    input: {
      workId: WorkId;
      requirementKey: string;
      documentId: DocumentId;
      decision: 'confirmed' | 'rejected';
      ocrRevision: number | null;
    },
  ) => {
    scope.require('works.edit');
    const { workId, requirementKey, documentId, decision, ocrRevision } = input;
    const work = await requireWork(deps.works.queries, scope, workId);
    const requirements = await deps.templateRequirements(work.packageVersion);
    if (!requirements.some(({ key }) => key === requirementKey))
      throw new WorkError('INVALID_WORK_INPUT');

    await deps.uow.run(async (tx) => {
      const works = deps.works.in(tx);
      const { cleanupPending } = await works.queries.sources(scope, workId);
      if (cleanupPending) throw new WorkError('CLEANUP_PENDING');
      const source = await works.queries.activeDocument(
        scope,
        workId,
        documentId,
      );
      if (!source) throw new WorkError('NOT_FOUND');
      if (source.ocrRevision !== ocrRevision)
        throw new WorkError('REVISION_CONFLICT');
      const previous = (
        await works.internal.checklistLinks(scope.workspaceId, workId)
      ).find(
        (link) =>
          link.requirementKey === requirementKey &&
          link.documentId === documentId &&
          link.ocrRevision === ocrRevision,
      );
      if (previous?.decision === decision) return;
      await works.internal.saveChecklistLink(scope.workspaceId, workId, {
        documentId,
        requirementKey,
        decision,
        ocrRevision,
        quote: decision === 'confirmed' ? (previous?.quote ?? null) : null,
        page: decision === 'confirmed' ? (previous?.page ?? null) : null,
      });
    });
  };
