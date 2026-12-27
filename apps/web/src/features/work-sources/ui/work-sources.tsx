'use client';
import { Eye, FolderOpen, Sparkles, Trash2 } from 'lucide-react';
import { useState } from 'react';

import { workSourceLimit, type WorkView } from '@anyko/contracts/works';
import {
  Button,
  FileIcon,
  HoverMist,
  RelativeTime,
  stagger,
  StatusPill,
  type Tone,
  Tooltip,
} from '@anyko/ui';
import { DropZone } from '@anyko/ui/brand';

import {
  DocumentRetryButton,
  recognitionFailureText,
} from '@/features/document-recognition';
import { sourceReviewLabel } from '@/features/works';
import { useWorkspaceId } from '@/lib/api/workspace';

import { ConfirmSourceRemoval } from './confirm-source-removal';
import { DocumentPicker } from './document-picker';
import { OcrRevisionAction } from './ocr-revision-action';
import { SourceCoverage } from './source-coverage';
import { UploadBatch, type UploadBatchActions } from './upload-batch';

type Document = WorkView['documents'][number];

const accept = '.pdf,.docx,.jpg,.jpeg,.png,.webp,.tif,.tiff,.avif,.heif,.heic';
const labels: Record<Document['status'], [string, Tone]> = {
  queued: ['Ожидает обработки', 'neutral'],
  running: ['Распознаётся', 'progress'],
  succeeded: ['Прочитан', 'success'],
  failed: ['Не удалось прочитать', 'danger'],
};

export function WorkSources({
  view,
  disabled,
  retryDisabled,
  removing,
  batch,
  onAnalyze,
  onAnalysisAccepted,
  batchBusy,
  onDelete,
  onOpen,
  onRetry,
  retryingId,
}: {
  view: WorkView;
  disabled: {
    upload: boolean;
    analyze: boolean;
    remove: boolean;
    attach: boolean;
    updateRecognition: boolean;
  };
  retryDisabled: boolean;
  removing: boolean;
  batch: UploadBatchActions;
  onAnalyze: () => void;
  onAnalysisAccepted: () => void;
  batchBusy: boolean;
  onDelete: (document: Document, revision: number) => Promise<void>;
  onOpen: (document: Document, page?: number) => void;
  onRetry: (documentId: string) => void;
  retryingId: string | undefined;
}) {
  const workspaceId = useWorkspaceId();
  const [picking, setPicking] = useState(false);
  const [deleting, setDeleting] = useState<Document>();
  const uploading = batch.uploads.some((item) => item.state === 'uploading');
  const previous = view.runs.find(({ kind }) => kind === 'analysis');
  const hasNew = previous?.documentIds?.length
    ? view.documents.some(({ id }) => !previous.documentIds?.includes(id))
    : previous && previous.inputRevision !== view.work.inputRevision;
  const changes = view.sourceChanges;
  const review = sourceReviewLabel(changes);
  const free = workSourceLimit - view.documents.length;
  const dropZone = view.documents.length ? (
    <DropZone
      compact
      title="Перетащите ещё файлы клиента"
      hint={`PDF, DOCX или фото до 20 МБ · можно добавить ещё ${String(free)}`}
      inputLabel="Файлы клиента"
      accept={accept}
      busy={uploading}
      disabled={disabled.upload}
      onFiles={batch.select}
    />
  ) : (
    <DropZone
      title="Отправьте файлы клиента в Anyko"
      hint="Паспорт, СНИЛС, справки, выписки, договоры — PDF, DOCX или фото до 20 МБ, всего до 20 файлов."
      inputLabel="Файлы клиента"
      accept={accept}
      busy={uploading}
      disabled={disabled.upload}
      onFiles={batch.select}
    />
  );
  // Файлы, которые не прочитались, — первыми: с ними нужно что-то сделать.
  const documents = view.documents.toSorted(
    (a, b) => Number(b.status === 'failed') - Number(a.status === 'failed'),
  );
  return (
    <div className="grid grid-cols-1 gap-6">
      {!view.documents.length && dropZone}
      <section aria-labelledby="sources-title">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2
            id="sources-title"
            className="font-heading text-xl font-bold tracking-tight"
          >
            Файлы работы
            <span className="text-muted ml-2 text-base font-medium">
              {view.documents.length} из {workSourceLimit}
            </span>
          </h2>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              disabled={disabled.attach}
              onClick={() => {
                setPicking(true);
              }}
            >
              <FolderOpen size={16} aria-hidden />
              Добавить из каталога
            </Button>
            {view.documents.length > 0 && (
              <Button disabled={disabled.analyze} onClick={onAnalyze}>
                <Sparkles size={16} aria-hidden />
                {review ?? (!changes && hasNew ? 'Учесть новые' : 'Заполнить')}
              </Button>
            )}
          </div>
        </div>
        {review && changes && (
          <div className="text-muted mb-4 space-y-1 text-sm" role="status">
            {changes.added.length > 0 && (
              <p>
                Обработано {changes.processed}, ещё {changes.added.length} не
                учтены
              </p>
            )}
            {changes.recognitionUpdated.length > 0 && (
              <p>
                Обновлено распознавание у файлов:{' '}
                {changes.recognitionUpdated.length}. Проверьте основания.
              </p>
            )}
          </div>
        )}
        {view.documents.length > 0 && <div className="mb-4">{dropZone}</div>}
        <UploadBatch
          batch={batch}
          disabled={batchBusy}
          onAccepted={onAnalysisAccepted}
        />
        {!view.documents.length ? (
          <p className="glass text-muted rounded-2xl border border-dashed border-white/10 px-6 py-8 text-center text-sm">
            Пока пусто. Загруженные файлы появятся здесь.
          </p>
        ) : (
          <ul
            className="grid gap-3 lg:grid-cols-2"
            aria-label="Прикреплённые файлы"
          >
            {documents.map((doc, index) => {
              const [label, tone] = labels[doc.status];
              const coverage = view.sourceCoverage?.find(
                ({ documentId, revision }) =>
                  documentId === doc.id &&
                  (doc.processingRevision === undefined ||
                    doc.processingRevision === revision),
              );
              const unconsidered = changes?.added.includes(doc.id);
              const ocrChanged = changes?.recognitionUpdated.some(
                ({ documentId }) => documentId === doc.id,
              );
              const failure =
                doc.status === 'failed'
                  ? recognitionFailureText(doc.errorCode)
                  : undefined;
              return (
                <li
                  key={doc.id}
                  className={`animate-rise glass group/mist relative isolate flex flex-wrap items-center gap-4 overflow-hidden rounded-2xl border border-white/[0.07] p-4 transition-[border-color,box-shadow] duration-500 ease-out hover:border-[#ff3b62]/30 hover:shadow-[0_16px_50px_-24px_#db143c88] ${stagger(index)}`}
                >
                  <HoverMist />
                  <FileIcon filename={doc.filename} />
                  <div className="min-w-0 flex-1 basis-32">
                    <p className="text-sm font-medium wrap-anywhere">
                      {doc.filename}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <StatusPill tone={tone}>
                        {doc.status === 'succeeded' && view.sourceCoverage
                          ? 'Подготовлен'
                          : label}
                      </StatusPill>
                      {unconsidered && (
                        <StatusPill tone="warning">Ещё не учтён</StatusPill>
                      )}
                      {ocrChanged && (
                        <StatusPill tone="warning">
                          Проверить основания
                        </StatusPill>
                      )}
                      <span className="text-muted text-xs">
                        <RelativeTime value={doc.createdAt} />
                      </span>
                    </div>
                  </div>
                  <div className="ml-auto flex shrink-0 gap-1">
                    {doc.status === 'failed' && (
                      <DocumentRetryButton
                        loading={retryingId === doc.id}
                        disabled={retryDisabled}
                        onRetry={() => {
                          onRetry(doc.id);
                        }}
                      />
                    )}
                    <Tooltip content="Просмотреть">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Просмотреть ${doc.filename}`}
                        onClick={() => {
                          onOpen(doc);
                        }}
                      >
                        <Eye size={17} />
                      </Button>
                    </Tooltip>
                    <Tooltip content="Убрать из работы">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Убрать ${doc.filename} из работы`}
                        disabled={disabled.remove}
                        className="hover:bg-red-500/10 hover:text-red-300"
                        onClick={() => {
                          setDeleting(doc);
                        }}
                      >
                        <Trash2 size={16} />
                      </Button>
                    </Tooltip>
                  </div>
                  {coverage && <SourceCoverage coverage={coverage} />}
                  {failure && (
                    <p className="min-w-0 basis-full rounded-lg border border-red-400/15 bg-red-500/[0.06] px-3 py-2 text-xs leading-relaxed wrap-anywhere text-red-200">
                      {failure}
                    </p>
                  )}
                  {doc.status === 'succeeded' &&
                    doc.processingRevision != null && (
                      <OcrRevisionAction
                        workId={view.work.id}
                        documentId={doc.id}
                        filename={doc.filename}
                        current={doc.processingRevision}
                        latest={doc.readyRevision ?? doc.processingRevision}
                        disabled={disabled.updateRecognition}
                      />
                    )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      {picking && (
        <DocumentPicker
          workspaceId={workspaceId}
          workId={view.work.id}
          attached={view.documents}
          onClose={() => {
            setPicking(false);
          }}
        />
      )}
      {deleting && (
        <ConfirmSourceRemoval
          workspaceId={workspaceId}
          workId={view.work.id}
          documentId={deleting.id}
          filename={deleting.filename}
          revision={view.work.revision}
          pending={removing}
          onConfirm={(revision) => {
            void onDelete(deleting, revision).finally(() => {
              setDeleting(undefined);
            });
          }}
          onCancel={() => {
            setDeleting(undefined);
          }}
        />
      )}
    </div>
  );
}
