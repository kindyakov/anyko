import {
  useIsMutating,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import { type Dispatch, type SetStateAction } from 'react';

import {
  editWorkDocumentRecognition,
  removeWorkDocument,
  uploadWorkDocument,
} from '@anyko/contracts/works';

import {
  invalidateDocumentCatalog,
  useRetryDocument,
} from '@/features/document-recognition';
import { callApi, newIdempotencyKey } from '@/lib/api/call';
import { isUnauthorized } from '@/lib/api/errors';

import { uploadFailureMessage } from '../model/upload-errors';

import { invalidateWork } from './mutations';

export interface Upload {
  id: string;
  name: string;
  file: File;
  documentId?: string;
  state: 'selected' | 'uploading' | 'done' | 'failed';
  reason?: string;
}

// Загрузка файла в работу: ключ создаёт вызывающий на каждый файл при выборе.
export function useUploadWorkDocument(workspaceId: string, workId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      file,
      idempotencyKey,
    }: {
      file: File;
      idempotencyKey: string;
    }) =>
      callApi(uploadWorkDocument, {
        params: { workspaceId, workId },
        body: { file },
        idempotencyKey,
        timeoutMs: 60000,
      }),
    onSuccess: () =>
      Promise.all([
        invalidateWork(client, workspaceId, workId),
        invalidateDocumentCatalog(client, workspaceId),
      ]),
    onError: () => invalidateWork(client, workspaceId, workId),
  });
}

export function useDeleteWorkDocument(workspaceId: string, workId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      documentId,
      revision,
    }: {
      documentId: string;
      revision: number;
    }) =>
      callApi(removeWorkDocument, {
        params: { workspaceId, workId, documentId },
        query: { revision },
      }),
    onSuccess: () =>
      Promise.all([
        invalidateWork(client, workspaceId, workId),
        invalidateDocumentCatalog(client, workspaceId),
      ]),
  });
}

export function useUpdateWorkDocumentRecognition(
  workspaceId: string,
  workId: string,
) {
  const client = useQueryClient();
  return useMutation({
    mutationKey: recognitionRevisionKey(workspaceId, workId),
    mutationFn: ({
      documentId,
      ocrRevision,
    }: {
      documentId: string;
      ocrRevision: number;
    }) =>
      callApi(editWorkDocumentRecognition, {
        params: { workspaceId, workId, documentId },
        body: { ocrRevision },
      }),
    onSettled: () => invalidateWork(client, workspaceId, workId),
  });
}

function recognitionRevisionKey(workspaceId: string, workId: string) {
  return ['works', workspaceId, workId, 'update-recognition'] as const;
}

export function useUpdatingWorkRecognition(
  workspaceId: string,
  workId: string,
) {
  return (
    useIsMutating({
      mutationKey: recognitionRevisionKey(workspaceId, workId),
      exact: true,
    }) > 0
  );
}

export function useRetryWorkDocument(workspaceId: string, workId: string) {
  const client = useQueryClient();
  return useRetryDocument(workspaceId, () =>
    invalidateWork(client, workspaceId, workId),
  );
}

export function selectWorkFiles(files: File[]): Upload[] {
  return files.map((file) => ({
    id: newIdempotencyKey(),
    name: file.name,
    file,
    state: 'selected',
  }));
}

// Сохраняет ключ файла до подтверждения сервера, в том числе при повторе передачи.
export async function uploadWorkFiles(
  uploads: Upload[],
  send: (item: Upload) => Promise<string | null>,
  setUploads: Dispatch<SetStateAction<Upload[]>>,
): Promise<Upload[]> {
  let batch = uploads.map((item): Upload =>
    item.state === 'done' ? item : { ...item, state: 'uploading' },
  );
  const mark = (id: string, next: Partial<Upload>) => {
    batch = batch.map((item) => (item.id === id ? { ...item, ...next } : item));
    setUploads(batch);
  };
  setUploads(batch);
  for (const item of batch) {
    if (item.state === 'done') continue;
    try {
      const documentId = await send(item);
      if (documentId) mark(item.id, { state: 'done', documentId });
      else
        mark(item.id, {
          state: 'failed',
          reason: `${item.name}: передача отменена`,
        });
    } catch (failure) {
      if (isUnauthorized(failure)) {
        batch = batch.map((entry): Upload =>
          entry.state === 'uploading'
            ? {
                ...entry,
                state: 'failed',
                reason: `${entry.name}: войдите, чтобы повторить передачу`,
              }
            : entry,
        );
        setUploads(batch);
        break;
      }
      mark(item.id, {
        state: 'failed',
        reason: uploadFailureMessage(item.name, failure),
      });
    }
  }
  return batch;
}
