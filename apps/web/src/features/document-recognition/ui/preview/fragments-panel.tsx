import { useState } from 'react';

import type { DocumentFragment } from '@anyko/contracts/documents';
import { Button, Notice } from '@anyko/ui';

const kindNames: Record<DocumentFragment['kind'], string> = {
  text: 'Текст',
  table: 'Таблица',
  image: 'Изображение',
  gap: 'Пропуск',
};
const reasons: Record<NonNullable<DocumentFragment['reason']>, string> = {
  'text-unread': 'В этой области нет доступного распознанного текста.',
  'table-unread': 'Строки таблицы не удалось прочитать.',
  'image-unavailable': 'Вложение недоступно для предпросмотра.',
  'structure-unavailable': 'Эту часть документа не удалось разобрать.',
};
const origins: Record<DocumentFragment['origin'], string> = {
  native: 'Встроенное содержимое',
  ocr: 'Локальное распознавание',
  unverified: 'Локальный разбор, происхождение не подтверждено',
  unread: 'Содержимое недоступно',
};

function location(position: DocumentFragment['position']) {
  switch (position.type) {
    case 'pdf':
      return `Страница ${String(position.page)}`;
    case 'raster':
      return `Кадр ${String(position.frame)}`;
    case 'docx':
      return `Блок ${String(position.block)}`;
    case 'source':
      return 'Документ';
  }
}

function title(fragment: DocumentFragment) {
  const kind = fragment.continuationOf
    ? 'Продолжение таблицы'
    : kindNames[fragment.kind];
  return `${location(fragment.position)} · ${kind}`;
}

export function FragmentsPanel({
  fragments,
  active,
  truncated,
  onSelect,
}: {
  fragments: readonly DocumentFragment[];
  active: DocumentFragment | undefined;
  truncated: boolean;
  onSelect: (id: string) => void;
}) {
  const [visibleCount, setVisibleCount] = useState(30);
  const firstTable = active?.continuationOf
    ? fragments.find(({ id }) => id === active.continuationOf)
    : undefined;
  return (
    <div className="space-y-4">
      {truncated && (
        <Notice tone="warning" title="Показаны не все фрагменты">
          Остальные места можно сверить по оригиналу.
        </Notice>
      )}
      {active && (
        <div className="bg-surface space-y-3 rounded-xl p-4">
          <div>
            <h3 className="font-semibold">{title(active)}</h3>
            <p className="text-muted text-sm">{origins[active.origin]}</p>
          </div>
          {active.text && (
            <blockquote className="border-brand/50 border-l-2 pl-3 text-sm leading-6 wrap-anywhere whitespace-pre-wrap">
              {active.text}
            </blockquote>
          )}
          {active.reason && <p className="text-sm">{reasons[active.reason]}</p>}
          {active.partial && (
            <p className="text-sm">Фрагмент прочитан частично.</p>
          )}
          {active.rows && <FragmentTable rows={active.rows} />}
          {firstTable && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                onSelect(firstTable.id);
              }}
            >
              К началу таблицы
            </Button>
          )}
        </div>
      )}
      <ul className="divide-line divide-y" aria-label="Фрагменты документа">
        {fragments.slice(0, visibleCount).map((fragment) => (
          <li key={fragment.id}>
            <button
              type="button"
              aria-current={active?.id === fragment.id}
              className="hover:bg-surface aria-current:bg-surface flex w-full flex-wrap gap-x-3 rounded-md px-2.5 py-2 text-left text-sm"
              onClick={() => {
                onSelect(fragment.id);
              }}
            >
              <span className="shrink-0 font-medium">{title(fragment)}</span>
              {fragment.text && (
                <span className="text-muted min-w-0 flex-1 truncate">
                  {fragment.text}
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
      {fragments.length > visibleCount && (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            setVisibleCount(visibleCount + 30);
          }}
        >
          Показать ещё
        </Button>
      )}
    </div>
  );
}

function FragmentTable({
  rows,
}: {
  rows: NonNullable<DocumentFragment['rows']>;
}) {
  return (
    <div className="overflow-auto">
      <table className="w-full border-collapse text-sm">
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {row.map((cell, index) => {
                const Tag = cell.header ? 'th' : 'td';
                return (
                  <Tag
                    key={index}
                    colSpan={cell.colspan}
                    rowSpan={cell.rowspan}
                    className="border-line border px-2 py-1 text-left whitespace-pre-wrap"
                  >
                    {cell.text}
                  </Tag>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
