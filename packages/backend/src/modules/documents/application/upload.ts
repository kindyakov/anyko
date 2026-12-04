import type { WorkspaceScope } from '#backend/platform/scope/workspace-scope';

import { DocumentError } from '../errors';
import type { DocumentUploadInput, InternalUploadInput } from '../index';

import { checksum } from './checksum';
import {
  type DocumentDeps,
  type DocumentView,
  StorageWriteOutcomeUnknown,
} from './ports';
import {
  matchesSourceFormat,
  sourceContentTypes,
  sourceFormatFromKey,
} from './source-format';

// Загрузка исходника. Право проверяет вызывающий: распознавание вне работы — recognitions.use,
// исходник работы — процесс work-intake (documents.upload) до вызова.
export const uploadDocument = (deps: DocumentDeps) => {
  const internal = async (
    input: InternalUploadInput,
  ): Promise<DocumentView> => {
    const format = sourceFormatFromKey(input.filename);
    if (!format) throw new DocumentError('UNSUPPORTED_DOCUMENT_FORMAT');
    if (!matchesSourceFormat(input.bytes, format))
      throw new DocumentError('INVALID_DOCUMENT');
    return deps.locks.run(
      `upload:${input.workspaceId}:${input.requestKey}`,
      async (signal) => {
        await deps.store.assertUploadAllowed(
          input.workspaceId,
          input.requestKey,
        );
        const upload = (id: string) =>
          deps.io.run(
            {
              kind: 'document',
              workspaceId: input.workspaceId,
              documentId: id,
              requestKey: input.requestKey,
            },
            async () => {
              const sourceKey = `sources/${input.workspaceId}/${id}.${format}`;
              const sourceChecksum = await checksum(input.bytes);
              await deps.store.stageSource(sourceKey, input.workspaceId);
              await deps.artifacts.stage({
                key: sourceKey,
                workspaceId: input.workspaceId,
                documentId: id,
                requestKey: input.requestKey,
                kind: 'source',
                contentType: sourceContentTypes[format],
                size: input.bytes.length,
                checksum: sourceChecksum,
              });
              signal.throwIfAborted();
              await deps.storage.put(
                sourceKey,
                input.bytes,
                sourceContentTypes[format],
                signal,
              );
              signal.throwIfAborted();
              try {
                const registered = await deps.store.register({
                  id,
                  runId: deps.newId(),
                  workspaceId: input.workspaceId,
                  filename: input.filename.slice(0, 200),
                  sourceKey,
                  sourceChecksum,
                  size: input.bytes.length,
                  actorId: input.actorId,
                  correlationId: input.correlationId,
                  requestKey: input.requestKey,
                });
                if (registered.id !== id) {
                  await deps.storage.delete(sourceKey);
                  await deps.artifacts.forget(sourceKey);
                  await deps.store.forgetSource(sourceKey);
                }
                return registered;
              } catch (error) {
                deps.logger.warn({
                  event: 'source_registration_failed',
                  correlationId: input.correlationId,
                });
                throw error;
              }
            },
          );
        try {
          return await upload(deps.newId());
        } catch (error) {
          if (
            !(error instanceof StorageWriteOutcomeUnknown) ||
            !error.retryable
          )
            throw error;
          signal.throwIfAborted();
          // A timed-out PUT may still commit. Keep its cleanup barrier and use a fresh key.
          deps.logger.warn({
            event: 'source_upload_retry',
            correlationId: input.correlationId,
            errorCode: 'STORAGE_WRITE_OUTCOME_UNKNOWN',
          });
          return upload(deps.newId());
        }
      },
    );
  };
  return {
    internal,
    recognition: async (scope: WorkspaceScope, input: DocumentUploadInput) => {
      scope.require('recognitions.use');
      return internal({
        ...input,
        workspaceId: scope.workspaceId,
        actorId: scope.userId,
      });
    },
  };
};
