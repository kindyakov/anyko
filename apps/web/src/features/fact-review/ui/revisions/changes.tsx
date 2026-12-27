import { useId, useState } from 'react';

import type { DraftRevisionHistory, WorkView } from '@anyko/contracts/works';
import { Button, Disclosure, Notice, RelativeTime } from '@anyko/ui';

import { useDraftAction, useDraftHistory } from '../../api/draft-revisions';
import { draftActionError } from '../../model/draft-revision-errors';
import { type OpenSource, SourceFragments } from '../review/source-fragments';
import { CandidateValue } from '../work-fields';

type Change = DraftRevisionHistory['changes'][number];

function ChangedFields({
  changes,
  view,
  onOpen,
}: {
  changes: readonly Change[];
  view: WorkView;
  onOpen: OpenSource;
}) {
  const labels = new Map(
    view.package.fields.map(({ key, label }) => [key, label]),
  );
  return (
    <ul className="divide-y divide-white/10">
      {changes.map(
        ({
          field,
          before,
          after,
          beforeEvidence,
          afterEvidence,
          beforeQuestions,
          afterQuestions,
        }) => (
          <li key={field} className="grid gap-2 py-3">
            <h4 className="font-semibold">{labels.get(field) ?? field}</h4>
            <div className="grid gap-3 text-sm sm:grid-cols-2">
              <div className="min-w-0 rounded-lg bg-black/15 p-3">
                <p className="text-muted mb-1 text-xs">Было</p>
                {before === null ? (
                  <p>Пропуск</p>
                ) : (
                  <CandidateValue value={before} />
                )}
                {beforeQuestions > 0 && (
                  <p className="text-muted text-xs">
                    Открытые вопросы · {beforeQuestions}
                  </p>
                )}
                {beforeEvidence.length > 0 && (
                  <SourceFragments
                    evidence={beforeEvidence}
                    documents={view.documents}
                    onOpen={onOpen}
                    title="Прежние источники"
                  />
                )}
              </div>
              <div className="min-w-0 rounded-lg bg-black/15 p-3">
                <p className="text-muted mb-1 text-xs">Стало</p>
                {after === null ? (
                  <p>Пропуск</p>
                ) : (
                  <CandidateValue value={after} />
                )}
                {afterQuestions > 0 && (
                  <p className="text-muted text-xs">
                    Открытые вопросы · {afterQuestions}
                  </p>
                )}
                {afterEvidence.length > 0 && (
                  <SourceFragments
                    evidence={afterEvidence}
                    documents={view.documents}
                    onOpen={onOpen}
                    title="Текущие источники"
                  />
                )}
              </div>
            </div>
          </li>
        ),
      )}
    </ul>
  );
}

export function DraftRevisions({
  view,
  busy,
  onOpen,
}: {
  view: WorkView;
  busy: boolean;
  onOpen: OpenSource;
}) {
  const comparisonTitle = useId();
  const [page, setPage] = useState(1);
  const [selection, setSelection] = useState<{
    target: number;
    expected: number;
  }>();
  const history = useDraftHistory(view, page);
  const action = useDraftAction(view.work);
  if (view.cleanupPending)
    return (
      <Notice tone="warning">
        История откроется после завершения очистки исходников.
      </Notice>
    );
  if (history.isError)
    return (
      <Notice tone="warning" role="alert">
        {draftActionError(history.error, 'history')}
      </Notice>
    );
  if (!history.data) return <p role="status">Загружаем историю редакций…</p>;

  const { baselineRevision, changes, items, total, pageSize } = history.data;
  const disabled =
    busy || action.isPending || !view.availability.confirm.available;
  const selected =
    selection?.expected === view.work.revision ? selection.target : null;
  const select = (target: number) => {
    action.reset();
    setSelection({ target, expected: view.work.revision });
  };
  return (
    <section
      aria-label="История редакций"
      className="w-full max-w-5xl space-y-5 justify-self-center"
    >
      <div
        role="group"
        aria-labelledby={comparisonTitle}
        className="glass rounded-2xl border border-white/10 p-4 sm:p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id={comparisonTitle} className="font-heading text-lg font-bold">
              Изменения черновика
            </h2>
            <p className="text-muted text-sm">
              {baselineRevision === null
                ? 'Точка сравнения ещё не принята'
                : `Точка сравнения · редакция ${String(baselineRevision)}`}
            </p>
          </div>
          <Button
            disabled={
              disabled ||
              baselineRevision === view.work.revision ||
              view.facts.questions === undefined
            }
            onClick={() => {
              action.mutate({ kind: 'accept' });
            }}
            size="sm"
          >
            Принять редакцию
          </Button>
        </div>
        {changes.length ? (
          <ChangedFields changes={changes} view={view} onOpen={onOpen} />
        ) : (
          <p className="text-muted mt-4 text-sm">Изменений нет</p>
        )}
      </div>
      {action.isError && (
        <Notice tone="warning" role="alert">
          {draftActionError(action.error)}
        </Notice>
      )}
      {selected !== null && (
        <Notice
          tone="warning"
          title={`Восстановить редакцию ${String(selected)}?`}
        >
          <p>Прежнее состояние черновика будет сохранено новой редакцией.</p>
          <div className="mt-2 flex gap-2">
            <Button
              size="sm"
              disabled={disabled}
              onClick={() => {
                action.mutate(
                  { kind: 'restore', targetRevision: selected },
                  {
                    onSuccess: () => {
                      setSelection(undefined);
                      setPage(1);
                    },
                  },
                );
              }}
            >
              Восстановить
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setSelection(undefined);
              }}
            >
              Отмена
            </Button>
          </div>
        </Notice>
      )}
      <div className="space-y-2">
        <h2 className="font-heading text-lg font-bold">Редакции</h2>
        {!total && (
          <p className="text-muted text-sm">Сохранённых изменений пока нет</p>
        )}
        {items.map(
          (
            {
              revision,
              previousRevision,
              packageVersion,
              previousPackageVersion,
              createdAt,
              author,
              restoredFrom,
              changes: entryChanges,
            },
            index,
          ) => (
            <Disclosure
              key={revision}
              title={`Редакция ${String(revision)} · ${author.name ?? 'Юрист'}`}
              className="glass rounded-xl border border-white/10 px-4"
            >
              <div className="pb-3">
                <p className="text-muted py-2 text-sm">
                  <RelativeTime value={createdAt} />
                  {packageVersion && ` · ${packageVersion}`}
                  {previousPackageVersion &&
                    ` · до изменения ${previousPackageVersion}`}
                </p>
                {restoredFrom !== null && (
                  <p className="text-sm">
                    Восстановлена редакция {restoredFrom}
                  </p>
                )}
                <ChangedFields
                  changes={entryChanges}
                  view={view}
                  onOpen={onOpen}
                />
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={
                    disabled ||
                    (revision >= view.work.revision &&
                      (page !== 1 || index !== 0))
                  }
                  onClick={() => {
                    select(
                      page === 1 && index === 0 ? previousRevision : revision,
                    );
                  }}
                >
                  {page === 1 && index === 0
                    ? 'Состояние до этой правки'
                    : 'Восстановить эту редакцию'}
                </Button>
              </div>
            </Disclosure>
          ),
        )}
        {(total > pageSize || page > 1) && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={page === 1}
              onClick={() => {
                setPage(page - 1);
              }}
            >
              Новее
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={page * pageSize >= total}
              onClick={() => {
                setPage(page + 1);
              }}
            >
              Старее
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
