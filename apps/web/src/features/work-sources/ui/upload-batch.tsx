'use client';
import { Button, Spinner } from '@anyko/ui';

import type { Upload } from '@/features/works';

const filePlural = new Intl.PluralRules('ru');

export interface UploadBatchActions {
  uploads: Upload[];
  fillDisabled: boolean;
  fill: boolean;
  select: (files: File[]) => Promise<number>;
  clear: () => void;
  submit: (fill: boolean, onSuccess: () => void) => Promise<void>;
  fillAccepted: (onSuccess: () => void) => void;
}

export function UploadBatch({
  batch,
  disabled,
  onAccepted,
}: {
  batch: UploadBatchActions;
  disabled: boolean;
  onAccepted: () => void;
}) {
  if (!batch.uploads.length) return null;
  const sending = batch.uploads.some(({ state }) => state === 'uploading');
  const selected = batch.uploads.some(({ state }) => state === 'selected');
  const failed = batch.uploads.some(({ state }) => state === 'failed');
  const accepted = batch.uploads.filter(({ state }) => state === 'done').length;
  const plural = filePlural.select(accepted);
  const completed = !selected && !failed && !sending;
  return (
    <div className="glass mb-4 rounded-xl border border-white/10 p-4">
      {completed ? (
        <p role="status">
          Принято {accepted}{' '}
          {plural === 'one' ? 'файл' : plural === 'few' ? 'файла' : 'файлов'}
        </p>
      ) : (
        <ul className="grid gap-2 text-sm" aria-label="Передача файлов">
          {batch.uploads.map((item) => (
            <li key={item.id} className="flex items-center gap-2 wrap-anywhere">
              {item.state === 'uploading' && <Spinner className="size-4" />}
              {item.state === 'failed'
                ? item.reason
                : item.state === 'done'
                  ? `${item.name} — принят`
                  : item.state === 'uploading'
                    ? `${item.name} — передаём`
                    : item.name}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        {selected && (
          <>
            <Button
              variant="secondary"
              disabled={disabled}
              onClick={() => void batch.submit(false, onAccepted)}
            >
              Только загрузить
            </Button>
            <Button
              disabled={disabled || batch.fillDisabled}
              onClick={() => void batch.submit(true, onAccepted)}
            >
              Загрузить и заполнить
            </Button>
          </>
        )}
        {failed && !sending && (
          <Button
            variant="secondary"
            disabled={disabled || (batch.fill && batch.fillDisabled)}
            onClick={() => void batch.submit(batch.fill, onAccepted)}
          >
            Повторить передачу
          </Button>
        )}
        {batch.fill && accepted > 0 && !sending && (
          <Button
            disabled={disabled || batch.fillDisabled}
            onClick={() => {
              batch.fillAccepted(onAccepted);
            }}
          >
            Заполнить по принятым
          </Button>
        )}
        {!sending && (
          <Button variant="ghost" disabled={disabled} onClick={batch.clear}>
            Закрыть список
          </Button>
        )}
      </div>
    </div>
  );
}
