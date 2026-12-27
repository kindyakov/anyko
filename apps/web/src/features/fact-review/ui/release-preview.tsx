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
  error,
}: {
  view: WorkView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onGenerate: () => void;
  disabled: boolean;
  hasDraft: boolean;
  pending: boolean;
  error: string;
}) {
  const { fillingContext, package: pack } = view;
  if (!fillingContext || !open) return null;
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
      description={`Сохранённая редакция ${String(view.work.revision)}`}
      dismissible={!pending}
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        {error && (
          <Notice tone="warning" role="alert">
            {error}
          </Notice>
        )}
        {hasDraft && (
          <p className="text-muted text-sm">
            Сохраните изменения в работе перед выпуском новой редакции.
          </p>
        )}
        <Button
          className="ml-auto"
          loading={pending}
          disabled={disabled || hasDraft}
          onClick={onGenerate}
        >
          <PackageCheck size={17} aria-hidden />
          Сформировать документы
        </Button>
      </div>
      <PackagePreview
        pack={pack}
        values={values}
        context={fillingContext}
        needsReview={view.facts.needsReview}
        readOnly
        disabled
        onChange={() => undefined}
      />
    </Modal>
  );
}
