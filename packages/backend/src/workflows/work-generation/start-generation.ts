import {
  hasSubmittedAttachments,
  submittedAttachmentRows,
} from '@anyko/document-values/attachments';

import type { AuditModule } from '../../modules/audit';
import { WorkError } from '../../modules/works';
import type { Clock } from '../../platform/clock';
import type { GenerationId, WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';
import { changeWork } from '../change-work';
import { workCommandPolicy } from '../work-command-guards';
import type { WorkDependencies } from '../work-dependencies';
import { workRunRequest } from '../work-run-request';

import { readFillingDates } from './filling-dates';

// Старт генерации: снимок сведений, результат, запуск и журнал в одной транзакции. Исполнение — в worker.
export const startGeneration =
  (
    deps: Pick<
      WorkDependencies,
      | 'resolvePackage'
      | 'uow'
      | 'works'
      | 'facts'
      | 'processing'
      | 'connections'
      | 'generation'
      | 'locks'
    > & {
      audit: AuditModule;
      clock: Clock;
      replayLegacyGeneration(
        workspaceId: string,
        key: string,
        fingerprint: string,
      ): Promise<boolean>;
    },
  ) =>
  async (
    scope: WorkspaceScope,
    input: {
      workId: WorkId;
      revision: number;
      referenceDate?: string | undefined;
      correlationId: string;
      requestKey?: string;
    },
  ) => {
    scope.require(workCommandPolicy.generate.right);
    const { workId, revision, referenceDate, requestKey } = input;
    const command = requestKey
      ? await workRunRequest(
          deps.processing,
          {
            workspaceId: scope.workspaceId,
            workId,
            kind: 'generation',
            key: requestKey,
          },
          { revision, ...(referenceDate && { referenceDate }) },
        )
      : undefined;
    let generationId: GenerationId | null | undefined;
    await changeWork(
      deps,
      scope,
      {
        workId: input.workId,
        expectedRevision: input.revision,
        command: 'generate',
        event: 'generation.queued',
        replay: async () => {
          if (!command || !requestKey) return false;
          generationId = await command.replayGeneration();
          if (generationId) return true;
          if (
            !(await deps.replayLegacyGeneration(
              scope.workspaceId,
              requestKey,
              command.fingerprint,
            ))
          )
            return false;
          generationId = null;
          return true;
        },
      },
      ({ work }) =>
        async (tx) => {
          const documents = await deps.works
            .in(tx)
            .internal.documents(scope.workspaceId, input.workId);
          if (documents.some(({ deleted }) => deleted))
            throw new WorkError('CLEANUP_PENDING');
          const connection = await deps.connections
            .in(tx)
            .internal.configuration(scope.workspaceId);
          const facts = deps.facts.in(tx);
          const resolved = deps.resolvePackage(work.packageVersion);
          const { description: pack } = resolved;
          const { values, needsReview } = await facts.queries.get(
            scope,
            input.workId,
            pack.fields,
          );
          if (hasSubmittedAttachments(pack.fields))
            values.submittedAttachments = submittedAttachmentRows(
              values.submittedAttachments,
              new Set(documents.map(({ id }) => id)),
              pack.attachments ?? [],
            );
          const confirmed =
            !needsReview?.length && work.confirmedRevision === work.revision;
          const fillingDates = resolved.requiresFillingPreview
            ? await readFillingDates(
                deps.generation.in(tx).internal,
                deps.clock,
                {
                  workspaceId: scope.workspaceId,
                  workId: input.workId,
                  useDefaultDocumentDate: Boolean(pack.defaultDocumentDate),
                  fixedDate: work.defaultDocumentDate,
                },
              )
            : null;
          if (
            fillingDates &&
            input.referenceDate !== fillingDates.referenceDate
          )
            throw new WorkError('FILLING_DATE_CHANGED');

          let revision = work.revision;
          if (
            !fillingDates &&
            pack.defaultDocumentDate &&
            values.documentDate === null
          ) {
            const date = deps.clock
              .now()
              .toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow' });
            await facts.internal.defaultDocumentDate(
              scope.workspaceId,
              input.workId,
              date,
            );
            await deps.works
              .in(tx)
              .internal.touch(scope.workspaceId, input.workId, {
                expectedRevision: work.revision,
                confirmed,
              });
            values.documentDate = date;
            revision++;
          }
          generationId = await deps.generation.in(tx).commands.create(scope, {
            workId: input.workId,
            revision,
            confirmed,
            values,
            packageVersion: work.packageVersion,
            referenceDate: fillingDates?.referenceDate ?? null,
            defaultDocumentDate:
              values.documentDate == null
                ? (fillingDates?.defaultDocumentDate ?? null)
                : null,
            needsReview: fillingDates ? (needsReview ?? []) : [],
            templates: pack.documents.map((template) => ({
              templateVersion: template.version,
              title: template.title,
              filename: template.filename,
            })),
          });
          const processing = deps.processing.in(tx);
          const runId = await processing.commands.start(scope, {
            workId: input.workId,
            kind: 'generation',
            inputRevision: work.inputRevision,
            documentIds: documents.map(({ id }) => id),
            ...(fillingDates && {
              sourceRevisions: documents.map(({ id, ocrRevision }) => ({
                documentId: id,
                revision: ocrRevision,
              })),
            }),
            settingsRevision: connection?.revision ?? null,
            generationId,
            correlationId: input.correlationId,
            modelSnapshot: { vision: '', extraction: '' },
          });
          await command?.remember(processing, runId);
          await deps.audit.in(tx).commands.record({
            workspaceId: scope.workspaceId,
            actorId: scope.userId,
            action: 'generation.started',
            target: { kind: 'generation', id: generationId },
            data: { workId: input.workId },
            correlationId: input.correlationId,
          });
        },
    );
    if (generationId === undefined) throw new Error('GENERATION_MISSING');
    return generationId;
  };
