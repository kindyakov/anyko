import type { WorkAttempt } from '../../modules/processing';
import type { WorkSourceRow, WorkSummary } from '../../modules/works';
import type { WorkDependencies } from '../work-dependencies';

export function analysisContextRevision(work: WorkSummary) {
  // Source membership is fixed for the run, so additions to later groups
  // do not invalidate the current context. Fact edits still change this revision.
  return work.revision - work.inputRevision;
}

export function isAgentResumeCurrent(
  run: WorkAttempt['run'],
  work: WorkSummary | null,
) {
  const control = run.agentControl;
  const resume = control?.resume;
  if (!resume) return true;
  if (!work || work.packageVersion !== control.packageVersion) return false;
  return run.kind === 'analysis' && resume.inputRevision !== undefined
    ? resume.revision - resume.inputRevision === analysisContextRevision(work)
    : resume.revision === work.revision;
}

function generationSourcesChanged(
  run: WorkAttempt['run'],
  work: WorkSummary,
  documents: readonly WorkSourceRow[],
) {
  const inputChanged = work.inputRevision !== run.inputRevision;
  if (!run.sourceRevisions) return inputChanged;
  const revisionById = new Map(
    documents.map(({ id, ocrRevision }) => [id, ocrRevision]),
  );
  if (
    run.sourceRevisions.some(({ documentId, revision }) => {
      const current = revisionById.get(documentId);
      return (
        current === undefined || (revision !== null && current !== revision)
      );
    })
  )
    return true;
  if (!inputChanged) return false;
  // Незакреплённую связь можно снять и восстановить между проверками.
  return (
    documents.length <= run.sourceRevisions.length ||
    run.sourceRevisions.some(({ revision }) => revision === null)
  );
}

// Входы работы могут измениться независимо от состояния попытки.
export function createRunState(
  deps: Pick<WorkDependencies, 'logger'> & {
    works: {
      internal: Pick<
        WorkDependencies['works']['internal'],
        'get' | 'documents' | 'event'
      >;
    };
  },
  attempt: Pick<WorkAttempt, 'run' | 'assertCurrent' | 'step'>,
  expectedPackageVersion = attempt.run.agentControl?.packageVersion,
) {
  const { run } = attempt;
  let packageVersion = expectedPackageVersion;
  return {
    current: async () => {
      const work = await deps.works.internal.get(run.workspaceId, run.workId);
      const docs = await deps.works.internal.documents(
        run.workspaceId,
        run.workId,
      );
      if (
        !work ||
        (packageVersion !== undefined &&
          work.packageVersion !== packageVersion) ||
        docs.some((doc) => doc.deleted) ||
        (run.kind === 'generation'
          ? generationSourcesChanged(run, work, docs)
          : run.documentIds.some((id) => !docs.some((doc) => doc.id === id)))
      )
        throw new Error('STALE_WORK_ATTEMPT');
      await attempt.assertCurrent();
      packageVersion ??= work.packageVersion;
      return work;
    },
    step: async (input: Parameters<WorkAttempt['step']>[0]) => {
      await attempt.step(input);
      deps.logger.info({
        event: 'work_step_changed',
        jobId: run.id,
        jobType: input.stage,
        state: input.status,
        correlationId: run.correlationId,
      });
      await deps.works.internal.event(
        run.workspaceId,
        run.workId,
        'processing.changed',
      );
    },
  };
}
