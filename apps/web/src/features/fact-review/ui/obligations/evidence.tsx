import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import type { DocumentFragment } from '@anyko/contracts/documents';
import type { BalanceEvidence, WorkView } from '@anyko/contracts/works';
import { Button, Select } from '@anyko/ui';

import { documentResultQueryOptions } from '@/features/document-recognition';
import { useWorkspaceId } from '@/lib/api/workspace';

import type { OpenSource } from '../review/source-fragments';

function fragmentLabel(fragment: DocumentFragment) {
  const { position } = fragment;
  const place =
    position.type === 'docx'
      ? `Блок ${String(position.block)}`
      : position.type === 'pdf'
        ? `Страница ${String(position.page)}`
        : position.type === 'raster'
          ? `Кадр ${String(position.frame)}`
          : 'Оригинал';
  const content =
    fragment.text ??
    fragment.rows
      ?.slice(0, 3)
      .map((row) => row.map(({ text }) => text).join(' · '))
      .join(' / ');
  return content ? `${place} · ${content.slice(0, 230)}` : place;
}

export function evidenceLabel(
  view: WorkView,
  evidence: BalanceEvidence | null,
) {
  const source = view.documents.find(({ id }) => id === evidence?.documentId);
  return evidence
    ? `${source?.filename ?? 'Материал работы'} · редакция ${String(evidence.revision)} · ${evidence.fragmentId}`
    : 'Решение юриста';
}

export function ObligationEvidence({
  view,
  value,
  amountEvidence,
  disabled,
  label,
  onOpen,
  onChange,
}: {
  view: WorkView;
  value: BalanceEvidence | null;
  amountEvidence: readonly BalanceEvidence[] | undefined;
  disabled: boolean;
  label: string;
  onOpen: OpenSource;
  onChange: (value: BalanceEvidence | null) => void;
}) {
  const [picked, setPicked] = useState<string>();
  const documentId = picked ?? value?.documentId ?? '';
  const workspaceId = useWorkspaceId();
  const proofs = new Map(
    (value ? [value] : (amountEvidence ?? [])).map((proof) => [
      `${proof.documentId}:${String(proof.revision)}:${proof.fragmentId}`,
      proof,
    ]),
  );
  const sources = view.documents.filter(({ readyRevision }) => readyRevision);
  const document = sources.find(({ id }) => id === documentId);
  const revision = document?.readyRevision ?? undefined;
  const query = useQuery({
    ...documentResultQueryOptions(workspaceId, documentId, {
      kind: 'work',
      workId: view.work.id,
      revision,
    }),
    enabled: Boolean(document && revision),
  });
  const selected =
    value?.documentId === documentId && value.revision === revision
      ? value.fragmentId
      : '';
  const fragments =
    query.data?.fragmentCatalog?.fragments.filter(
      ({ kind }) => kind !== 'gap',
    ) ?? [];
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <div className="grid gap-1">
        <span className="text-muted text-xs">Документ для расчёта</span>
        <Select
          label={`${label}, документ для расчёта`}
          items={[
            { value: '', label: 'Решение юриста' },
            ...sources.map(({ id, filename }) => ({
              value: id,
              label: filename,
            })),
          ]}
          value={documentId}
          disabled={disabled}
          onValueChange={(id) => {
            setPicked(id);
            if (!id) onChange(null);
          }}
        />
      </div>
      {document && (
        <div className="grid gap-1">
          <span className="text-muted text-xs">Фрагмент документа</span>
          <Select
            label={`${label}, фрагмент документа`}
            items={[
              { value: '', label: 'Выберите фрагмент' },
              ...fragments.map((fragment) => ({
                value: fragment.id,
                label: fragmentLabel(fragment),
              })),
            ]}
            value={selected}
            disabled={disabled || !fragments.length}
            onValueChange={(fragmentId) => {
              if (revision && fragmentId)
                onChange({ documentId, revision, fragmentId });
            }}
          />
          {query.isError && (
            <p className="text-muted text-xs">
              Фрагменты не удалось загрузить.
            </p>
          )}
          {query.isSuccess && !fragments.length && (
            <p className="text-muted text-xs">
              У этой версии нет доступных фрагментов.
            </p>
          )}
        </div>
      )}
      {[...proofs].map(([key, proof]) => {
        const source = view.documents.find(({ id }) => id === proof.documentId);
        return (
          <div
            key={key}
            className="flex flex-wrap items-center gap-x-2 gap-y-1 sm:col-span-2"
          >
            <p className="text-muted text-xs">
              Основание расчёта · {evidenceLabel(view, proof)}
            </p>
            {source && (
              <Button
                variant="ghost"
                size="xs"
                className="text-rose-200"
                onClick={() => {
                  onOpen(source, undefined, {
                    revision: proof.revision,
                    fragmentId: proof.fragmentId,
                  });
                }}
              >
                Открыть основание расчёта
              </Button>
            )}
          </div>
        );
      })}
    </div>
  );
}
