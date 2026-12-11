'use client';

import {
  closestCenter,
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { Paperclip } from 'lucide-react';
import { useState } from 'react';

import type { FieldRow, FieldValue } from '@anyko/contracts/catalog';
import type { WorkView } from '@anyko/contracts/works';
import {
  type PackageAttachment,
  packageAttachments,
  submittedAttachmentRows,
} from '@anyko/document-values/attachments';
import { Button, Modal, Select } from '@anyko/ui';

import { attachmentSuggestions } from '@/features/fact-review/model/attachment-suggestions';

import { copyKinds, DocumentAttachment } from './attachment-document';

type Document = WorkView['documents'][number];
const generatedCopyKinds = [
  { value: '', label: 'Не подавать' },
  { value: 'paperOriginal', label: 'Оригинал' },
];
const sectionTitle =
  'text-muted mb-2 text-xs font-semibold tracking-wide uppercase';

export function AttachmentReview({
  attachments = packageAttachments,
  documents,
  checklist,
  candidates,
  value,
  disabled,
  onChange,
  onOpen,
}: {
  attachments?: readonly PackageAttachment[] | undefined;
  documents: WorkView['documents'];
  checklist?: WorkView['checklist'];
  candidates: WorkView['facts']['candidates'];
  value: FieldValue | undefined;
  disabled: boolean;
  onChange: (value: FieldValue) => void;
  onOpen: (document: Document, page?: number) => void;
}) {
  const [open, setOpen] = useState(false);
  // Выбор варианта живёт вне окна: после просмотра файла окно открывается с тем же выбором.
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const selected = submittedAttachmentRows(
    value,
    new Set(documents.map(({ id }) => id)),
    attachments,
  );
  const suggestions = attachmentSuggestions(candidates);
  const [fileOrder, setFileOrder] = useState<string[]>();
  const byId = new Map(documents.map((document) => [document.id, document]));
  const fileIds = [
    ...new Set([
      ...(fileOrder ??
        selected.flatMap(({ documentId }) => (documentId ? [documentId] : []))),
      ...byId.keys(),
    ]),
  ].filter((id) => byId.has(id));
  const orderedDocuments = fileIds.flatMap((id) => {
    const document = byId.get(id);
    return document ? [document] : [];
  });
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );
  const orderFiles = (rows: FieldRow[], ids: string[]) => {
    const byDocumentId = new Map(rows.map((row) => [row.documentId, row]));
    const ordered = ids.flatMap((id) => {
      const row = byDocumentId.get(id);
      return row ? [row] : [];
    });
    let position = 0;
    return rows.map((row) =>
      row.documentId && byId.has(row.documentId)
        ? (ordered[position++] ?? row)
        : row,
    );
  };
  const moveFile = (from: number, to: number) => {
    if (from < 0 || to < 0 || to >= fileIds.length || from === to) return;
    const next = arrayMove(fileIds, from, to);
    setFileOrder(next);
    if (selected.length > 0) onChange(orderFiles(selected, next));
  };
  const save = (documentId: string, row: FieldRow | null) => {
    const existing = selected.some((item) => item.documentId === documentId);
    if (!existing && !row) return;
    const next = existing
      ? selected.flatMap((item) =>
          item.documentId === documentId ? (row ? [row] : []) : [item],
        )
      : [...selected, ...(row ? [row] : [])];
    onChange(fileOrder ? orderFiles(next, fileIds) : next);
  };
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        aria-haspopup="dialog"
        onClick={() => {
          setOpen(true);
        }}
      >
        <Paperclip size={16} aria-hidden />
        Приложения
        {selected.length > 0 && (
          <span
            className="text-muted text-xs tabular-nums"
            aria-label={`Выбрано позиций: ${String(selected.length)}`}
          >
            {selected.length}
          </span>
        )}
      </Button>
      <Modal
        open={open}
        onOpenChange={setOpen}
        title="Подаваемые приложения"
        description="В заявление попадут позиции, для которых выбран вид экземпляра."
        size="sheet"
      >
        <fieldset disabled={disabled} className="grid min-w-0 gap-6">
          <legend className="sr-only">Вид и реквизиты приложений</legend>
          <section>
            <h3 className={sectionTitle}>Пункты комплекта</h3>
            <ul className="grid gap-2">
              {attachments.map(
                ({ documentId, description, category, originalOnly }) => (
                  <li
                    key={documentId}
                    className="flex flex-col gap-2 rounded-xl border border-white/[0.07] bg-white/[0.02] p-3 sm:flex-row sm:items-center"
                  >
                    <span className="min-w-0 flex-1 text-sm leading-5">
                      {description}
                    </span>
                    <div className="sm:w-44 sm:shrink-0 [&>*]:w-full">
                      <Select
                        disabled={disabled}
                        items={originalOnly ? generatedCopyKinds : copyKinds}
                        label={`Вид подаваемого экземпляра для ${description}`}
                        value={
                          selected.find((row) => row.documentId === documentId)
                            ?.copyKind ?? ''
                        }
                        onValueChange={(copyKind) => {
                          save(
                            documentId,
                            copyKind
                              ? { documentId, description, category, copyKind }
                              : null,
                          );
                        }}
                      />
                    </div>
                  </li>
                ),
              )}
            </ul>
          </section>
          <section>
            <h3 className={sectionTitle}>Файлы работы</h3>
            {documents.length === 0 ? (
              <p className="text-muted text-sm">
                Добавьте файл к работе, чтобы выбрать его для подачи.
              </p>
            ) : (
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                accessibility={{
                  screenReaderInstructions: {
                    draggable:
                      'Используйте стрелки вверх и вниз, чтобы переместить файл.',
                  },
                }}
                onDragEnd={({ active, over }) => {
                  if (over)
                    moveFile(
                      fileIds.indexOf(String(active.id)),
                      fileIds.indexOf(String(over.id)),
                    );
                }}
              >
                <SortableContext
                  items={fileIds}
                  strategy={verticalListSortingStrategy}
                >
                  <ul className="grid gap-2">
                    {orderedDocuments.map((document, position) => (
                      <DocumentAttachment
                        key={document.id}
                        document={document}
                        checklist={checklist?.find((item) =>
                          item.sources.some(
                            ({ documentId }) => documentId === document.id,
                          ),
                        )}
                        sortable={fileIds.length > 1}
                        onMove={(direction) => {
                          moveFile(position, position + direction);
                        }}
                        options={[
                          ...(suggestions.get(document.id)?.entries() ?? []),
                        ]}
                        row={selected.find(
                          ({ documentId }) => documentId === document.id,
                        )}
                        disabled={disabled}
                        choice={chosen[document.id]}
                        onChoose={(key) => {
                          setChosen((current) => ({
                            ...current,
                            [document.id]: key,
                          }));
                        }}
                        onSave={(row) => {
                          save(document.id, row);
                        }}
                        onOpen={(page) => {
                          setOpen(false);
                          onOpen(document, page);
                        }}
                      />
                    ))}
                  </ul>
                </SortableContext>
              </DndContext>
            )}
          </section>
        </fieldset>
      </Modal>
    </>
  );
}
