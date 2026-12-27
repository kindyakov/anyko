import type { ProcessingPorts, WorkAttempt } from '../modules/processing';
import { WorkError } from '../modules/works';
import type { WorkId } from '../platform/ids';

export async function requeueReviewedAnalysis(
  processing: ProcessingPorts['internal'],
  ref: { workspaceId: string; workId: WorkId; runId: string },
  packageVersion: string,
  control: WorkAttempt['run']['agentControl'],
  edit?: { revision: number; inputRevision: number; previousRevision?: number },
) {
  const version = (control?.review?.version ?? 0) + 1;
  const previousRevision =
    control?.review?.previousRevision ?? edit?.previousRevision;
  const changed = await processing.reviewAgentRun(ref, {
    packageVersion,
    ...control,
    ...(control?.resume &&
      edit && {
        resume: {
          ...control.resume,
          revision: edit.revision,
          inputRevision: edit.inputRevision,
        },
      }),
    review: {
      version,
      ...(previousRevision !== undefined && { previousRevision }),
    },
  });
  if (!changed) throw new WorkError('REVISION_CONFLICT');
  return version;
}
