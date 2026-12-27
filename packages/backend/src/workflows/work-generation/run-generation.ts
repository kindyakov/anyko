import { DiagnosticError } from '@anyko/logger';

import { checksum, StorageWriteOutcomeUnknown } from '../../modules/documents';
import { generateDocument } from '../../modules/generation';
import type { WorkAttempt } from '../../modules/processing';
import type { WorkDependencies } from '../work-dependencies';
import { logWorkFailure } from '../work-execution/failure';
import { createRunState } from '../work-execution/run-state';
import { guardWorkRevision, workLockKey } from '../work-guards';

import { readGenerationTemplate } from './read-generation-template';

const DOCX =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

// Исполнение генерации: файлы по шаблонам из снимка запуска, публикация и итог. Внешние записи — вне
// UnitOfWork; публикация файла и итог запуска — отдельные транзакции.
export function createWorkGenerationRun(deps: WorkDependencies) {
  return async (attempt: WorkAttempt, signal: AbortSignal) => {
    const { run } = attempt;
    const record =
      run.generationId &&
      (await deps.generation.internal.get(
        run.workspaceId,
        run.workId,
        run.generationId,
      ));
    if (!record)
      throw new DiagnosticError({
        code: 'GENERATION_MISSING',
        message: 'Не найдены данные задания на формирование документов.',
        operation: 'work.generation.load',
      });
    const { current, step } = createRunState(
      deps,
      attempt,
      record.packageVersion,
    );
    await current();
    const write: WorkAttempt['write'] = (apply) =>
      deps.locks.run(
        workLockKey(run.workspaceId, run.workId),
        async (lockSignal) => {
          const work = await current();
          return attempt.write(async (tx, attemptWrite) => {
            await guardWorkRevision(
              deps.works.in(tx).internal,
              run,
              work.revision,
              lockSignal,
            );
            return apply(tx, attemptWrite);
          }, lockSignal);
        },
        signal,
      );
    const resolved = deps.resolvePackage(record.packageVersion);
    await step({ stage: 'generation', status: 'running' });
    for (const file of record.files) {
      if (file.status !== 'queued') continue;
      signal.throwIfAborted();
      await current();
      const failFile = async (
        error: unknown,
        failure: DiagnosticError['description'],
      ) => {
        // Ошибка с неопределённым исходом PUT должна дойти до барьера записи.
        if (error instanceof StorageWriteOutcomeUnknown) throw error;
        signal.throwIfAborted();
        await write(async (tx) => {
          await deps.generation
            .in(tx)
            .internal.failFile(
              run.workspaceId,
              record.id,
              file.id,
              failure.code,
            );
          await deps.works
            .in(tx)
            .internal.event(
              run.workspaceId,
              run.workId,
              'generation.file.failed',
            );
        });
        logWorkFailure(deps.logger, run, error, {
          ...failure,
          state: 'failed',
        });
      };
      let bytes: Uint8Array;
      try {
        const { template, source } = await readGenerationTemplate(
          deps.storage,
          resolved,
          file.templateVersion,
          signal,
        );
        bytes = generateDocument(
          source,
          resolved.templateData(record.values, template, {
            referenceDate:
              record.referenceDate ??
              record.createdAt.toISOString().slice(0, 10),
            defaultDocumentDate: record.defaultDocumentDate,
            needsReview: record.needsReview,
          }),
          {
            logger: deps.logger,
            templateVersion: template.version,
            jobId: run.id,
            correlationId: run.correlationId,
          },
        );
      } catch (error) {
        await failFile(
          error,
          error instanceof DiagnosticError
            ? error.description
            : {
                code: 'DOCUMENT_GENERATION_FAILED',
                message: 'Не удалось сформировать файл из шаблона.',
                operation: 'work.generation.renderDocument',
              },
        );
        continue;
      }
      const key = `generated/${run.workspaceId}/${run.workId}/${deps.newId()}.docx`;
      await deps.generation.internal.stage(run.workspaceId, run.workId, key);
      try {
        await deps.storage.put(key, bytes, DOCX, signal);
      } catch (error) {
        await failFile(error, {
          code: 'DOCUMENT_WRITE_FAILED',
          message: 'Не удалось сохранить сформированный файл.',
          operation: 'work.generation.writeDocument',
        });
        continue;
      }
      await write(async (tx) => {
        await deps.generation.in(tx).internal.publish({
          workspaceId: run.workspaceId,
          workId: run.workId,
          id: record.id,
          fileId: file.id,
          key,
          checksum: await checksum(bytes),
        });
        await deps.works
          .in(tx)
          .internal.event(run.workspaceId, run.workId, 'generation.file.ready');
      });
    }
    await write(async (tx, attemptWrite) => {
      const status = await deps.generation
        .in(tx)
        .internal.finish(run.workspaceId, record.id);
      await attemptWrite.step({
        stage: 'generation',
        status: status === 'succeeded' ? 'succeeded' : 'failed',
      });
      await attemptWrite.finish({ status });
      await deps.works
        .in(tx)
        .internal.event(run.workspaceId, run.workId, 'generation.ready');
    });
  };
}
