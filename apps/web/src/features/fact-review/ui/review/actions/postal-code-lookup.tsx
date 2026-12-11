import { Button } from '@anyko/ui';

import { usePostalCodeLookup } from '@/features/fact-review/api/use-postal-code-lookup';
import { useCan } from '@/lib/api/workspace';

const messages = {
  notFound: 'Однозначный индекс не найден. Введите его вручную.',
  unavailable: 'Почта России не ответила. Введите индекс вручную.',
  unconfigured: 'Поиск по Почте России не подключён. Введите индекс вручную.',
  missingAddress: 'Сохраните адрес, чтобы найти индекс.',
  addressChanged: 'Сведения изменились. Повторите поиск по актуальному адресу.',
};

export function PostalCodeLookup({
  workId,
  revision,
  disabled,
  hasUnsavedAddress,
  onFound,
}: {
  workId: string;
  revision: number;
  disabled: boolean;
  hasUnsavedAddress: boolean;
  onFound: (postalCode: string) => void;
}) {
  const canEdit = useCan('works.edit');
  const lookup = usePostalCodeLookup(workId, revision);
  const result = lookup.data;
  if (!canEdit) return null;
  return (
    <div className="mt-3 space-y-2">
      <Button
        size="sm"
        variant="secondary"
        loading={lookup.isPending}
        disabled={disabled || hasUnsavedAddress || lookup.isPending}
        onClick={() => {
          lookup.mutate(undefined, {
            onSuccess: (value) => {
              if (value.status === 'found') onFound(value.postalCode);
            },
          });
        }}
      >
        Найти индекс по адресу
      </Button>
      {hasUnsavedAddress && (
        <p className="text-muted text-sm">
          Сохраните адрес, чтобы найти индекс.
        </p>
      )}
      {result && result.status !== 'found' && (
        <p role="status" className="text-muted text-sm">
          {messages[result.status]}
        </p>
      )}
      {lookup.isError && (
        <p role="status" className="text-muted text-sm">
          Поиск индекса недоступен. Введите его вручную.
        </p>
      )}
    </div>
  );
}
