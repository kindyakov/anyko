'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import type { WorkView } from '@anyko/contracts/works';

import { ApiError, isUnauthorized } from '@/lib/api/errors';
import { isUnsettledOutcome } from '@/lib/api/idempotency';

import {
  describeWorkCommandError,
  workCommandReasons,
} from '../model/command-errors';
import { sourceReviewLabel } from '../model/source-review-label';

import { useGenerateWork } from './generation-command';
import { invalidateWork, useAnalyzeWork, useConfirmWork } from './mutations';
import {
  useDeleteWorkDocument,
  useRetryWorkDocument,
  useUpdatingWorkRecognition,
} from './source-commands';
import { acceptedUploadIds, useWorkSourceBatch } from './use-work-source-batch';
import { isUnsettledWorkCommand } from './work-command-outcome';

export function useWorkCommands(
  workspaceId: string,
  view: WorkView,
  savingFacts: boolean,
) {
  const client = useQueryClient();
  const { id: workId, revision } = view.work;
  const [error, setError] = useState('');
  const batch = useWorkSourceBatch(workspaceId, view);
  const analysis = useAnalyzeWork(workspaceId, workId);
  const confirmation = useConfirmWork(workspaceId, workId);
  const generation = useGenerateWork(workspaceId, workId);
  const referenceDate = view.fillingContext?.referenceDate;
  const deletion = useDeleteWorkDocument(workspaceId, workId);
  const retry = useRetryWorkDocument(workspaceId, workId);
  const updatingRecognition = useUpdatingWorkRecognition(workspaceId, workId);

  const pending =
    analysis.isPending ||
    confirmation.isPending ||
    savingFacts ||
    generation.isPending ||
    updatingRecognition ||
    retry.isPending ||
    deletion.isPending;
  const busy = pending || batch.uploading;
  const availability = view.availability;
  const unconfirmedAnalysis = isUnsettledWorkCommand(analysis.error)
    ? analysis.variables
    : undefined;
  const unconfirmedGeneration = isUnsettledWorkCommand(generation.error)
    ? generation.variables
    : undefined;
  const disabled = {
    analyze:
      busy || Boolean(unconfirmedAnalysis) || !availability.analyze.available,
    generate:
      busy || (!unconfirmedGeneration && !availability.generate.available),
    confirm: busy || !availability.confirm.available,
    upload: busy || !availability.upload.available,
    remove: busy || !availability.remove.available,
    attach: busy || !availability.attach.available,
    updateRecognition: busy || !availability.updateRecognition.available,
  };
  const reasons = Object.values(availability).flatMap((item) =>
    item.available ? [] : [workCommandReasons[item.reason]],
  );

  function fail(failure: unknown) {
    failWithPolicy(failure, isUnsettledOutcome);
  }

  function failWithPolicy(
    failure: unknown,
    unsettled: (error: unknown) => boolean,
  ) {
    if (isUnauthorized(failure)) return;
    setError(describeWorkCommandError(failure));
    if (
      unsettled(failure) ||
      (failure instanceof ApiError &&
        Object.hasOwn(workCommandReasons, failure.code))
    )
      void invalidateWork(client, workspaceId, workId);
  }

  function analyzeDocuments(
    command: NonNullable<typeof analysis.variables>,
    onSuccess: (runId: string) => void,
  ) {
    if (!command.documentIds.length || analysis.isPending) return;
    setError('');
    analysis.mutate(command, {
      onSuccess: ({ runId }) => {
        if (command.fromUpload) batch.markFillAccepted(command.documentIds);
        onSuccess(runId);
      },
      onError: (failure) => {
        failWithPolicy(failure, isUnsettledWorkCommand);
      },
    });
  }
  function analyzeUploaded(documentIds: string[], onSuccess: () => void) {
    analyzeDocuments({ documentIds, fromUpload: true }, onSuccess);
  }

  return {
    error,
    reasons: [...new Set(reasons)].filter((reason) => reason !== error),
    disabled,
    pending,
    uploadMatchDialog: batch.matchDialog,
    editingBlocked: busy || view.cleanupPending,
    removing: deletion.isPending,
    retryingId: retry.isPending ? retry.variables : undefined,
    analyze: (onSuccess: () => void) => {
      if (!disabled.analyze)
        analyzeDocuments(
          {
            documentIds: view.documents.map(({ id }) => id),
            fromUpload: false,
            ...(sourceReviewLabel(view.sourceChanges) && {
              intent: 'include-new',
            }),
          },
          onSuccess,
        );
    },
    retryAnalysis: unconfirmedAnalysis
      ? (onSuccess: (runId: string) => void) => {
          if (!busy) analyzeDocuments(unconfirmedAnalysis, onSuccess);
        }
      : undefined,
    sourceBatch: {
      uploads: batch.uploads,
      fill: batch.fill,
      fillDisabled: Boolean(unconfirmedAnalysis),
      select: batch.select,
      clear: batch.clear,
      submit: async (fill: boolean, onSuccess: () => void) => {
        if (busy || (fill && unconfirmedAnalysis)) return;
        setError('');
        const uploaded = await batch.submit(fill);
        if (!uploaded?.every(({ state }) => state === 'done')) return;
        if (fill) analyzeUploaded(acceptedUploadIds(uploaded), onSuccess);
      },
      fillAccepted: (onSuccess: () => void) => {
        if (!busy && !unconfirmedAnalysis)
          analyzeUploaded(acceptedUploadIds(batch.uploads), onSuccess);
      },
    },
    generationPending: generation.isPending,
    generationRetryRevision: unconfirmedGeneration?.revision,
    generationError: generation.error
      ? describeWorkCommandError(generation.error)
      : '',
    generate: (onSuccess: () => void) => {
      if (disabled.generate) return;
      setError('');
      generation.mutate(
        unconfirmedGeneration ?? {
          revision,
          ...(referenceDate && { referenceDate }),
        },
        {
          onSuccess,
          onError: (failure) => {
            if (
              failure instanceof ApiError &&
              failure.code === 'FILLING_DATE_CHANGED'
            ) {
              return;
            }
            failWithPolicy(failure, isUnsettledWorkCommand);
          },
        },
      );
    },
    confirm: () => {
      if (disabled.confirm) return;
      setError('');
      confirmation.mutate({ revision }, { onError: fail });
    },
    remove: async (documentId: string, revision: number) => {
      if (disabled.remove) return;
      setError('');
      try {
        await deletion.mutateAsync({ documentId, revision });
      } catch (failure) {
        fail(failure);
      }
    },
    retry: (documentId: string) => {
      setError('');
      retry.mutate(documentId, { onError: fail });
    },
  };
}
