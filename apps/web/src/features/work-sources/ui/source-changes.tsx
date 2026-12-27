import type { WorkView } from '@anyko/contracts/works';

export function SourceChanges({
  changes,
}: {
  changes: NonNullable<WorkView['sourceChanges']>;
}) {
  return (
    <div className="text-muted mb-4 space-y-1 text-sm" role="status">
      {changes.added.length > 0 && (
        <p>
          Обработано {changes.processed}, ещё {changes.added.length} не учтены
        </p>
      )}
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
