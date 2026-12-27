import type { WorkView } from '@anyko/contracts/works';

type Coverage = NonNullable<WorkView['sourceCoverage']>[number];
const labels: Record<Coverage['pages'][number]['status'], string> = {
  prepared: 'ожидает передачи',
  partially_delivered: 'передана частично',
  delivered: 'передана агенту',
  processed: 'результат сохранён',
  unreadable: 'не читается',
};
const format = new Intl.NumberFormat('ru');

export function SourceCoverage({ coverage }: { coverage: Coverage }) {
  const { pages, remainingTables, incompleteCatalog } = coverage;
  const completed = pages.filter(({ status }) => status === 'processed').length;
  return (
    <details className="text-muted w-full rounded-lg border border-white/10 px-3 py-2 text-xs">
      <summary className="text-ink cursor-pointer">
        Охват материалов · обработано {completed}
        {incompleteCatalog ? '' : ` из ${String(pages.length)}`}
      </summary>
      <ul
        className="mt-2 max-h-52 space-y-1 overflow-y-auto"
        aria-label="Подробности охвата"
      >
        {pages.map(({ label, status, hasUnreadableParts, originalRead }) => (
          <li key={label}>
            {label} · {labels[status]}
            {hasUnreadableParts ? ' · есть нечитаемые фрагменты' : ''}
            {originalRead ? ' · просмотрен фрагмент оригинала' : ''}
          </li>
        ))}
        {remainingTables.map(
          ({ fragmentId, position, remainingCharacters, incomplete }) => (
            <li key={fragmentId}>
              {position} · таблица
              {remainingCharacters > 0 &&
                `, ${format.format(remainingCharacters)} знаков не передано`}
              {incomplete && ' · часть не распознана'}
            </li>
          ),
        )}
        {incompleteCatalog && (
          <li>Распознавание вернуло неполный каталог фрагментов</li>
        )}
      </ul>
    </details>
  );
}
