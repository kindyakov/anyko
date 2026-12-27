import type { WorkView } from '@anyko/contracts/works';

const plural = new Intl.PluralRules('ru');

export function SourceChanges({
  changes,
}: {
  changes: NonNullable<WorkView['sourceChanges']>;
}) {
  const summary: string[] = [];
  if (changes.processed > 0) {
    const count = changes.processed;
    summary.push(
      plural.select(count) === 'one'
        ? `Обработан ${String(count)} файл`
        : `Обработано ${String(count)}`,
    );
  }
  if (changes.delivered !== undefined) {
    const count = changes.delivered;
    const label = summary.length ? 'передан' : 'Передан';
    summary.push(
      plural.select(count) === 'one'
        ? `${label} агенту ${String(count)} файл`
        : `${label}о агенту ${String(count)}`,
    );
  }
  if (changes.added.length > 0) {
    const label = summary.length ? 'ещё' : 'Ещё';
    const count = changes.added.length;
    const rest = plural.select(count) === 'one' ? 'файл не учтён' : 'не учтены';
    summary.push(`${label} ${String(count)} ${rest}`);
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
