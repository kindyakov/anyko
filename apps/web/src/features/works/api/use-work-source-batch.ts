'use client';
import { useRef, useState } from 'react';

import type { WorkView } from '@anyko/contracts/works';

import { useUploadMatchChoice } from '@/features/document-recognition';

import { useAttachWorkDocuments } from './mutations';
import {
  selectWorkFiles,
  type Upload,
  uploadWorkFiles,
  useUploadWorkDocument,
} from './source-commands';

export function useWorkSourceBatch(workspaceId: string, view: WorkView) {
  const workId = view.work.id;
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [fill, setFill] = useState(false);
  const sending = useRef(false);
  const decisions = useRef(new Map<string, { reuse: string | null }>());
  const upload = useUploadWorkDocument(workspaceId, workId);
  const attach = useAttachWorkDocuments(workspaceId);
  const match = useUploadMatchChoice(workspaceId);
  const uploading = uploads.some(({ state }) => state === 'uploading');

  function clear() {
    decisions.current.clear();
    setUploads([]);
    setFill(false);
  }

  return {
    uploads,
    uploading,
    fill,
    clear,
    markFillAccepted: (documentIds: readonly string[]) => {
      setUploads((items) =>
        items.filter(
          ({ documentId }) => !documentId || !documentIds.includes(documentId),
        ),
      );
      setFill(false);
    },
    matchDialog: match.dialog,
    select: (files: File[]) => {
      if (!sending.current) {
        clear();
        setUploads(selectWorkFiles(files));
      }
      return Promise.resolve(0);
    },
    submit: async (shouldFill: boolean) => {
      if (sending.current) return;
      sending.current = true;
      setFill(shouldFill);
      const attached = new Set(view.documents.map(({ id }) => id));
      try {
        return await uploadWorkFiles(
          uploads,
          async ({ id, file }) => {
            let decision = decisions.current.get(id);
            if (!decision) {
              const choice =
                view.availability.attach.available &&
                file.size <= 20 * 1024 * 1024
                  ? await match.decide(file, attached)
                  : ({ kind: 'separate' } as const);
              if (!choice) return null;
              decision = {
                reuse: choice.kind === 'reuse' ? choice.document.id : null,
              };
              decisions.current.set(id, decision);
            }
            if (decision.reuse) {
              if (!attached.has(decision.reuse))
                await attach.mutateAsync({
                  workId,
                  documentIds: [decision.reuse],
                });
              attached.add(decision.reuse);
              return decision.reuse;
            }
            const { document } = await upload.mutateAsync({
              file,
              idempotencyKey: id,
            });
            attached.add(document.id);
            return document.id;
          },
          setUploads,
        );
      } finally {
        sending.current = false;
      }
    },
  };
}

export function acceptedUploadIds(uploads: readonly Upload[]) {
  return [
    ...new Set(
      uploads.flatMap(({ documentId }) => (documentId ? [documentId] : [])),
    ),
  ];
}
