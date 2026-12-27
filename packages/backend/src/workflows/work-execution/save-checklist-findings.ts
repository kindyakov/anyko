import { diagnoseFailure } from '@anyko/logger';

import type { WorkAttempt } from '../../modules/processing';
import type { ChecklistFinding } from '../../modules/works';
import type { WorkDependencies } from '../work-dependencies';

export function saveChecklistFindingsAfterRun(
  deps: Pick<WorkDependencies, 'logger' | 'works'>,
  run: WorkAttempt['run'],
  readFindings: () =>
    readonly ChecklistFinding[] | Promise<readonly ChecklistFinding[]>,
): void {
  // Binding the findings can read source links. Keep it outside run completion too.
  void Promise.resolve()
    .then(readFindings)
    .then(async (findings) => {
      if (findings.length)
        await deps.works.internal.saveChecklistFindings(
          run.workspaceId,
          run.workId,
          findings,
        );
    })
    .catch((error: unknown) => {
      const failure = diagnoseFailure(error, {
        code: 'CHECKLIST_FINDINGS_WRITE_FAILED',
        message: 'Не удалось сохранить отметки чек-листа.',
        operation: 'work.checklist.saveFindings',
      });
      deps.logger.warn({
        event: 'work_checklist_findings_unavailable',
        correlationId: run.correlationId,
        jobId: run.id,
        errorCode: failure.code,
        failure,
      });
    });
}
