'use client';
import { PackageCheck } from 'lucide-react';

import type { WorkView } from '@anyko/contracts/works';
import {
  hasSubmittedAttachments,
  submittedAttachmentRows,
} from '@anyko/document-values/attachments';
import { Button, Modal, Notice } from '@anyko/ui';

import { PackagePreview } from './package-preview';

export function ReleasePreview({
  view,
  open,
  onOpenChange,
  onGenerate,
  disabled,
  hasDraft,
  pending,
  retryRevision,
  error,
}: {
  view: WorkView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onGenerate: () => void;
  disabled: boolean;
  hasDraft: boolean;
  pending: boolean;
  retryRevision: number | undefined;
  error: string;
}) {
  const { fillingContext, package: pack } = view;
  if (!fillingContext || !open) return null;
  const retrying = retryRevision !== undefined;
  const revision = retryRevision ?? view.work.revision;
  const values = { ...view.facts.values };
  if (hasSubmittedAttachments(pack.fields))
    values.submittedAttachments = submittedAttachmentRows(
      values.submittedAttachments,
      new Set(view.documents.map(({ id }) => id)),
      pack.attachments,
    );
  return (
    <Modal
      size="wide"
      open={open}
      onOpenChange={onOpenChange}
      title="Предпросмотр комплекта"
      description={`Сохранённая редакция ${String(revision)}`}
      dismissible={!pending}
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        {error && (
          <Notice tone="warning" role="alert">
            {error}
          </Notice>
        )}
        {hasDraft && !retrying && (
          <p className="text-muted text-sm">
            Сохраните изменения в работе перед выпуском новой редакции.
          </p>
        )}
        <Button
          className="ml-auto"
          loading={pending}
          disabled={disabled || (hasDraft && !retrying)}
          onClick={onGenerate}
        >
          <PackageCheck size={17} aria-hidden />
          {retrying
            ? 'Повторить отправку команды выпуска'
            : 'Сформировать документы'}
        </Button>
      </div>
      {!retrying && (
        <PackagePreview
          pack={pack}
          values={values}
          context={fillingContext}
          needsReview={view.facts.needsReview}
          readOnly
          disabled
          onChange={() => undefined}
        />
      )}
    </Modal>
  );
}
