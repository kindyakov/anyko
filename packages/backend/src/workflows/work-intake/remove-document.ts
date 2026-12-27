import { keepsDraftHistory } from '../../modules/facts';
import { WorkError } from '../../modules/works';
import type { DocumentId, WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';
import { changeWork } from '../change-work';
import { workCommandPolicy } from '../work-command-guards';
import { requireWorkDocument } from '../work-view/require-work-document';

import type { WorkIntakeDeps } from './deps';

export const removeDocument =
  (
    deps: Pick<
      WorkIntakeDeps,
      | 'works'
      | 'resolvePackage'
      | 'locks'
      | 'processing'
      | 'uow'
      | 'facts'
      | 'redactWorkUploadResponses'
    >,
  ) =>
  async (
    scope: WorkspaceScope,
    {
      workId,
      documentId,
      revision,
    }: {
      workId: WorkId;
      documentId: DocumentId;
      revision?: number | undefined;
    },
  ) => {
    scope.require(workCommandPolicy.remove.right);
    await changeWork(
      deps,
      scope,
      {
        workId,
        command: 'remove',
        sourceChange: true,
        ...(revision !== undefined && { expectedRevision: revision }),
        event: 'sources.deleting',
      },
      async ({ work }) => {
        const source = await requireWorkDocument(
          deps.works.queries,
          scope,
          workId,
          documentId,
        );
        const preservesDraft = await keepsDraftHistory(deps.facts.revisions, {
          workspaceId: scope.workspaceId,
          workId,
          packageVersion: work.packageVersion,
        });
        if (preservesDraft && revision === undefined)
          throw new WorkError('INVALID_WORK_INPUT');
        return async (tx, lockRevision) => {
          // Attempt writes lock the run before publishing changes to the work.
          await deps.processing
            .in(tx)
            .internal.cancel(scope.workspaceId, workId);
          await lockRevision();
          const works = deps.works.in(tx).internal;
          let unlinkedPending = false;
          if (
            !preservesDraft &&
            (await works.unlinkPendingUpload(
              scope.workspaceId,
              workId,
              documentId,
            ))
          ) {
            // A source that never entered an analysis has no work artifacts to purge.
            await works.closeOpenUploadGroup(scope.workspaceId, workId);
            unlinkedPending = true;
          } else if (
            !(await works.removeSource(scope.workspaceId, workId, documentId))
          ) {
            throw new WorkError('NOT_FOUND');
          }
          const facts = deps.facts.in(tx).internal;
          if (preservesDraft) {
            if (source.uploaded && source.revision === null)
              await works.closeOpenUploadGroup(scope.workspaceId, workId);
          } else {
            await facts.purgeSourceHistory(
              scope.workspaceId,
              workId,
              documentId,
            );
            await facts.removeSubmittedAttachment(
              scope.workspaceId,
              workId,
              documentId,
              deps.resolvePackage(work.packageVersion).description.fields,
            );
          }
          if (source.uploaded)
            await deps.redactWorkUploadResponses(tx, scope.workspaceId, [
              documentId,
            ]);
          if (preservesDraft || unlinkedPending)
            return {
              confirmed:
                unlinkedPending && work.confirmedRevision === work.revision,
            };
        };
      },
    );
  };
