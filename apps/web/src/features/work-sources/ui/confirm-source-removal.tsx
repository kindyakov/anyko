import { Trash2 } from 'lucide-react';

import { Button, Confirm, Notice } from '@anyko/ui';

import { useRemovalImpact } from '../api/removal-impact';

const label = 'Убрать из работы';

export function ConfirmSourceRemoval({
  workspaceId,
  workId,
  documentId,
  filename,
  revision,
  pending,
  onConfirm,
  onCancel,
}: {
  workspaceId: string;
  workId: string;
  documentId: string;
  filename: string;
  revision: number;
  pending: boolean;
  onConfirm: (revision: number) => void;
  onCancel: () => void;
}) {
  const impact = useRemovalImpact(workspaceId, workId, documentId, revision);
  const canConfirm = impact.isSuccess && !impact.isFetching && !pending;
  const confirm = () => {
    if (canConfirm) onConfirm(impact.data.revision);
  };
  return (
    <Confirm
      open
      title={`Убрать «${filename}» из работы?`}
      confirmLabel={label}
      pending={pending}
      onConfirm={confirm}
      onCancel={onCancel}
      confirmAction={
        <Button
          variant="danger"
          loading={pending}
          disabled={!canConfirm}
          onClick={confirm}
        >
          <Trash2 size={16} />
          {label}
        </Button>
      }
      details={
        <div className="text-muted mt-4 grid gap-3 text-sm leading-6">
          {impact.isPending && (
            <p role="status">Проверяем последствия отвязки…</p>
          )}
          {impact.isError && (
            <Notice
              tone="danger"
              role="alert"
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    void impact.refetch();
                  }}
                >
                  Повторить
                </Button>
              }
            >
              Не удалось проверить последствия отвязки.
            </Notice>
          )}
          {impact.data && (
            <>
              {impact.data.preservesDraft ? (
                <>
                  {impact.data.affectedFields.length > 0 && (
                    <div>
                      <p>
                        В черновике и истории скроются сведения без оставшегося
                        основания.
                      </p>
                      <ul className="mt-1 list-disc pl-5">
                        {impact.data.affectedFields.map((field) => (
                          <li key={field}>{field}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <p>
                    Независимые ручные правки и сведения с оставшимися
                    основаниями сохранятся.
                  </p>
                </>
              ) : (
                <p>
                  Если файл использовался, прежние сведения работы очистятся.
                </p>
              )}
              <p>
                Ранее выпущенные файлы и переписка этой работы станут
                недоступны. Текущая сборка остановится.
              </p>
            </>
          )}
        </div>
      }
    >
      Оригинал и распознавание сохранятся в каталоге и останутся доступными в
      других работах.
    </Confirm>
  );
}
