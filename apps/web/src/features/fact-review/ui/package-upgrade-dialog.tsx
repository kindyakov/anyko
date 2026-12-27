'use client';

import { useState } from 'react';

import type { WorkView } from '@anyko/contracts/works';
import { Button, Modal, Notice } from '@anyko/ui';

import { ApiError, describeApiError, sharedCodeTexts } from '@/lib/api/errors';
import { useCan } from '@/lib/api/workspace';

import { usePackageUpgrade } from '../api/package-upgrade';

import { PackageComparisonDetails } from './package-comparison-details';

export function PackageUpgradeDialog({
  view,
  hasEdits,
  onClose,
}: {
  view: WorkView;
  hasEdits: boolean;
  onClose: () => void;
}) {
  const options = view.packageUpgrades ?? [];
  const [selection, setSelection] = useState('');
  const targetVersion = selection || options[0]?.version || '';
  const { comparison, upgrade, refresh } = usePackageUpgrade(
    view.work.id,
    targetVersion,
  );
  const canEdit = useCan('works.edit');
  const data = comparison.data;
  const outdated =
    (data && data.revision !== view.work.revision) ||
    (upgrade.error instanceof ApiError &&
      upgrade.error.code === 'REVISION_CONFLICT');
  const error = upgrade.error ?? comparison.error;
  const blocked = hasEdits || !view.availability.confirm.available;

  return (
    <Modal
      size="wide"
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Сравнение версий пакета"
      description={`${view.work.packageVersion} → ${targetVersion}`}
      dismissible={!upgrade.isPending}
    >
      {options.length > 1 && (
        <label className="mb-3 block text-sm">
          Версия пакета
          <select
            className="bg-panel ml-2 rounded-lg border border-white/10 p-2"
            value={targetVersion}
            onChange={(event) => {
              upgrade.reset();
              setSelection(event.target.value);
            }}
          >
            {options.map(({ version, title }) => (
              <option key={version} value={version}>
                {title} · {version}
              </option>
            ))}
          </select>
        </label>
      )}
      {error || outdated ? (
        <Notice tone="warning" role="alert">
          {outdated
            ? 'Сравнение устарело. Откройте актуальные различия и подтвердите переход.'
            : describeApiError(error, {
                codes: {
                  ...sharedCodeTexts,
                  WORK_BUSY: 'Дождитесь завершения текущего задания.',
                  CLEANUP_PENDING: 'Дождитесь завершения очистки исходников.',
                  INVALID_WORK_INPUT:
                    'Выбранная версия больше недоступна для перехода.',
                },
              })}
        </Notice>
      ) : null}
      {hasEdits && (
        <p className="text-muted text-sm">
          Сохраните или отмените правки в работе перед переходом.
        </p>
      )}
      <div className="mb-4 flex flex-wrap justify-end gap-2">
        <Button
          variant="secondary"
          disabled={upgrade.isPending}
          onClick={onClose}
        >
          Отмена
        </Button>
        {outdated || comparison.isError ? (
          <Button
            loading={comparison.isFetching}
            onClick={() => {
              void refresh();
            }}
          >
            Сравнить заново
          </Button>
        ) : data && canEdit ? (
          <Button
            loading={upgrade.isPending}
            disabled={blocked || comparison.isFetching}
            onClick={() => {
              upgrade.mutate(data, { onSuccess: onClose });
            }}
          >
            Перейти на выбранную версию
          </Button>
        ) : null}
      </div>
      {data && !outdated ? (
        <PackageComparisonDetails key={data.comparison} comparison={data} />
      ) : comparison.isFetching ? (
        <p role="status">Сравниваем версии…</p>
      ) : null}
    </Modal>
  );
}
