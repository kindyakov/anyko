'use client';
import { useQuery } from '@tanstack/react-query';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { type RefObject, useEffect, useState } from 'react';

import { getDocumentSource } from '@anyko/contracts/documents';
import { getWorkDocumentSource } from '@anyko/contracts/works';
import { Button, buttonStyles, Modal, SegmentedControl } from '@anyko/ui';

import {
  type DocumentOwner,
  documentResultQueryOptions,
  documentSourceQueryOptions,
} from '@/features/document-recognition/api/queries';
import { endpointUrl } from '@/lib/api/call';
import { useWorkspaceId } from '@/lib/api/workspace';

import { documentKind, DocumentOriginal } from './document-original';
import { DocumentReading } from './preview/document-reading';
import { findFragment, type SourceSelection } from './preview/find-fragment';
import { type ScrollSource, synchronizeScrolling } from './preview/scroll-sync';
import { ScrollSyncSwitch } from './preview/scroll-sync-switch';

type Mode = 'split' | 'text' | 'source' | 'markdown';

// Документ работы открывается через её адрес; документ распознавания — собственными endpoint.
export type ViewedDocument = {
  id: string;
  filename: string;
  owner: DocumentOwner;
  page?: number;
  selection?: SourceSelection;
};
export type { SourceSelection } from './preview/find-fragment';

function originalUrl(workspaceId: string, document: ViewedDocument) {
  const documentId = document.id;
  if (document.owner.kind === 'work') {
    const workId = document.owner.workId;
    return endpointUrl(getWorkDocumentSource, {
      params: { workspaceId, workId, documentId },
    });
  }
  return endpointUrl(getDocumentSource, {
    params: { workspaceId, documentId },
  });
}

export function DocumentViewer({
  document,
  recognitionFailure,
  retryDisabled,
  finalFocus,
  onRetry,
  onClose,
}: {
  document: ViewedDocument | undefined;
  recognitionFailure?: string | undefined;
  retryDisabled: boolean;
  finalFocus?: RefObject<HTMLElement | null> | undefined;
  onRetry: (documentId: string) => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<Mode>('split');
  const [copied, setCopied] = useState(false);
  const [syncEnabled, setSyncEnabled] = useState(true);
  const [scrollSource, setScrollSource] = useState<ScrollSource | null>(null);
  const [recognizedPane, setRecognizedPane] = useState<HTMLElement | null>(
    null,
  );
  const [picked, setPicked] = useState<{ key: string; id: string }>();
  const workspaceId = useWorkspaceId();
  const kind = document && documentKind(document.filename);
  const downloadOriginal =
    kind === 'docx' || kind === 'heif' || kind === 'tiff';
  const result = useQuery({
    ...documentResultQueryOptions(
      workspaceId,
      document?.id ?? '',
      document?.owner ?? { kind: 'recognition' },
    ),
    enabled: !!document,
    staleTime: 0,
    gcTime: 0,
  });
  const recognized = result.isError ? undefined : result.data;
  const catalog = recognized?.fragmentCatalog;
  const key = document
    ? [
        document.id,
        recognized?.revision ?? document.owner.revision,
        document.page,
        document.selection?.fragmentId,
        document.selection?.imagePath,
        document.selection?.quote,
      ].join(':')
    : '';
  const fragment =
    catalog &&
    (picked?.key === key
      ? catalog.fragments.find(({ id }) => id === picked.id)
      : findFragment(catalog.fragments, document?.selection, document?.page));
  const orderedBlocks =
    fragment?.position.type === 'docx' &&
    !catalog?.fragments.some(
      ({ reason, position }) =>
        reason === 'structure-unavailable' &&
        position.type === 'docx' &&
        position.block <=
          (fragment.position.type === 'docx' ? fragment.position.block : 0),
    );
  const page =
    fragment?.position.type === 'pdf' ? fragment.position.page : document?.page;
  const sourceUrl = document ? originalUrl(workspaceId, document) : '';
  const source = sourceUrl + (page ? '#page=' + String(page) : '');
  const canSync =
    !fragment && mode === 'split' && (kind === 'docx' || kind === 'pdf');
  useEffect(() => {
    if (
      !canSync ||
      !syncEnabled ||
      !scrollSource ||
      !recognized ||
      !recognizedPane
    )
      return;
    const content = recognizedPane.firstElementChild;
    if (!(content instanceof HTMLElement)) return;
    return synchronizeScrolling(scrollSource, {
      viewport: recognizedPane,
      content,
    });
  }, [canSync, syncEnabled, scrollSource, recognized, recognizedPane]);

  return (
    <Modal
      open={!!document}
      finalFocus={finalFocus}
      onOpenChange={(open) => {
        if (!open) {
          setPicked(undefined);
          setMode('split');
          onClose();
        }
      }}
      size="wide"
      title={document?.filename ?? ''}
      description="Автоматически распознанный текст. Сверяйте важные сведения с оригиналом."
      closeLabel="Закрыть просмотр"
    >
      {document && (
        <>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <SegmentedControl
              label="Режим просмотра"
              size="sm"
              value={mode}
              onValueChange={setMode}
              items={[
                { value: 'split', label: 'Рядом с оригиналом' },
                { value: 'text', label: 'Текст' },
                { value: 'source', label: 'Оригинал' },
                { value: 'markdown', label: 'Markdown' },
              ]}
            />
            <div className="flex flex-wrap items-center gap-2">
              {canSync && (
                <ScrollSyncSwitch
                  checked={syncEnabled}
                  onCheckedChange={setSyncEnabled}
                  disabled={!scrollSource || !recognized}
                />
              )}
              {mode === 'markdown' && recognized && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(recognized.markdown)
                      .then(() => {
                        setCopied(true);
                        setTimeout(() => {
                          setCopied(false);
                        }, 1500);
                      });
                  }}
                >
                  {copied ? <Check size={15} /> : <Copy size={15} />}
                  {copied ? 'Скопировано' : 'Копировать'}
                </Button>
              )}
              <a
                className={buttonStyles({ variant: 'secondary', size: 'sm' })}
                href={source}
                target={downloadOriginal ? undefined : '_blank'}
                download={downloadOriginal || undefined}
                rel="noreferrer"
              >
                <ExternalLink size={15} />
                {downloadOriginal
                  ? 'Скачать оригинал'
                  : 'Оригинал в новой вкладке'}
              </a>
            </div>
          </div>
          <div
            className={`grid min-h-0 flex-1 gap-4 ${mode === 'split' ? 'grid-rows-2 lg:grid-cols-2 lg:grid-rows-1' : ''}`}
          >
            {(mode === 'split' || mode === 'source') && (
              <section
                aria-label="Оригинал"
                className="min-h-0 min-w-0 overflow-auto overscroll-contain rounded-2xl border border-white/[0.07] bg-[#050507]"
              >
                <DocumentOriginal
                  key={sourceUrl}
                  filename={document.filename}
                  source={source}
                  resultImages={recognized?.images}
                  imageUrl={(index) => recognized?.images[index]?.url ?? ''}
                  page={page ?? 1}
                  fragment={fragment}
                  orderedBlocks={orderedBlocks}
                  split={mode === 'split'}
                  onScrollSource={setScrollSource}
                  sourceQuery={documentSourceQueryOptions(
                    workspaceId,
                    document.id,
                    document.owner,
                  )}
                />
              </section>
            )}
            {mode !== 'source' && (
              <section
                ref={setRecognizedPane}
                aria-label="Распознанный текст"
                className="min-h-0 min-w-0 overflow-auto overscroll-contain rounded-2xl bg-[#1b1b20] p-3 sm:p-6"
              >
                <DocumentReading
                  key={key}
                  result={result}
                  failure={recognitionFailure}
                  retryDisabled={retryDisabled}
                  onRetry={() => {
                    onClose();
                    onRetry(document.id);
                  }}
                  exact={!!document.selection?.fragmentId}
                  markdown={mode === 'markdown'}
                  fragment={fragment}
                  onSelect={(id) => {
                    setPicked({ key, id });
                    setMode('split');
                  }}
                />
              </section>
            )}
          </div>
        </>
      )}
    </Modal>
  );
}
