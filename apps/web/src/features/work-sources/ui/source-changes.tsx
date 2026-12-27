import type { WorkView } from '@anyko/contracts/works';

export function SourceChanges({
  changes,
}: {
  changes: NonNullable<WorkView['sourceChanges']>;
}) {
  const summary: string[] = [];
  if (changes.processed > 0)
    summary.push(`Обработано ${String(changes.processed)}`);
  if (changes.delivered !== undefined) {
    const label = summary.length ? 'передано' : 'Передано';
    summary.push(`${label} агенту ${String(changes.delivered)}`);
  }
  if (changes.added.length > 0) {
    const label = summary.length ? 'ещё' : 'Ещё';
    summary.push(`${label} ${String(changes.added.length)} не учтены`);
  }
  return (
    <div className="text-muted mb-4 space-y-1 text-sm" role="status">
      {summary.length > 0 && <p>{summary.join(', ')}</p>}
      {changes.incomplete !== undefined && (
        <p>Охват неполный у файлов: {changes.incomplete}.</p>
      )}
      {changes.recognitionUpdated.length > 0 && (
        <p>
          Обновлено распознавание у файлов: {changes.recognitionUpdated.length}.
          Проверьте основания.
        </p>
      )}
    </div>
  );
}
