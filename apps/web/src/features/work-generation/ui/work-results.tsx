'use client';
import { BadgeCheck, PackageCheck } from 'lucide-react';

import { type WorkView } from '@anyko/contracts/works';
import {
  Button,
  Disclosure,
  Notice,
  RelativeTime,
  StatusPill,
  type Tone,
} from '@anyko/ui';
import { EventHorizon } from '@anyko/ui/brand';

import { ConfirmFactsCard } from './confirm-facts-card';
import { GeneratedFiles } from './generated-files';

type Generation = WorkView['generations'][number];
const generationTones: Record<Generation['status'], Tone> = {
  queued: 'progress',
  succeeded: 'success',
  partial: 'warning',
  failed: 'danger',
};

function GenerationStatus({ generation }: { generation: Generation }) {
  const ready = generation.files.filter(
    ({ status }) => status === 'succeeded',
  ).length;
  return (
    <StatusPill tone={generationTones[generation.status]}>
      {generation.status === 'queued'
        ? 'Формируется'
        : generation.status === 'failed' && ready === 0
          ? 'Ошибка'
          : `Сформировано ${String(ready)} из ${String(generation.files.length)}`}
    </StatusPill>
  );
}

export function WorkResults({
  view,
  confirmDisabled,
  generateDisabled,
  retryGeneration = false,
  busy,
  hasDraft,
  onConfirm,
  onGenerate,
  onReview,
}: {
  view: WorkView;
  confirmDisabled: boolean;
  generateDisabled: boolean;
  retryGeneration?: boolean;
  busy: boolean;
  hasDraft: boolean;
  onConfirm: () => void;
  onGenerate: () => void;
  onReview: () => void;
}) {
  const questions = view.facts.questions?.length;
  const pilot = questions !== undefined;
  const needsReview = !!view.facts.needsReview?.length;
  const confirmed =
    !needsReview && view.work.confirmedRevision === view.work.revision;
  const generations = [...view.generations].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
  const [latest, ...older] = generations;
  const generating = view.runs.some(
    (run) =>
      run.kind === 'generation' &&
      (run.status === 'queued' || run.status === 'running'),
  );
  const fresh = latest?.revision === view.work.revision;
  return (
    <div className="grid grid-cols-1 gap-8">
      {hasDraft && (
        <Notice tone="warning" role="status" title="Есть несохранённые правки">
          {view.fillingContext
            ? 'Правки будут сохранены при открытии предпросмотра.'
            : 'Сохраните или отмените правки полей перед формированием документов.'}
        </Notice>
      )}
      {needsReview && (
        <Notice
          tone="warning"
          role="status"
          title="Часть сведений требует проверки"
        >
          Черновики можно сформировать и скачать. Перед подачей проверьте
          сохранённые значения по обновлённым источникам.
        </Notice>
      )}
      <ol className={pilot ? 'grid gap-4' : 'grid gap-4 lg:grid-cols-2'}>
        {!pilot && (
          <ConfirmFactsCard
            confirmed={confirmed}
            busy={busy && !generating}
            disabled={confirmDisabled || hasDraft}
            onReview={onReview}
            onConfirm={onConfirm}
          />
        )}
        <li className="glass relative overflow-hidden rounded-3xl border border-white/[0.08] p-6">
          <h2 className="font-heading mt-2 text-xl font-bold">
            Сформируйте комплект
          </h2>
          <p className="text-muted mt-2 text-sm leading-6">
            {view.fillingContext
              ? 'Проверьте заявление, опись и список кредиторов перед выпуском DOCX.'
              : confirmed
                ? 'Anyko заполнит шаблоны подтверждёнными сведениями и соберёт DOCX.'
                : 'Можно сформировать черновик, чтобы посмотреть документы до подтверждения.'}
          </p>
          <div className="mt-5">
            <Button
              variant={confirmed ? 'primary' : 'secondary'}
              loading={generating && generateDisabled}
              disabled={
                generateDisabled ||
                (!retryGeneration && !view.fillingContext && hasDraft)
              }
              onClick={onGenerate}
            >
              <PackageCheck size={17} />
              {retryGeneration
                ? 'Повторить отправку команды выпуска'
                : view.fillingContext
                  ? 'Предпросмотр комплекта'
                  : confirmed
                    ? 'Сформировать комплект'
                    : 'Сформировать черновик'}
            </Button>
          </div>
        </li>
      </ol>
      <section aria-labelledby="files-title">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2
            id="files-title"
            className="font-heading text-xl font-bold tracking-tight"
          >
            Готовые документы
          </h2>
          {questions === 0 ? (
            <p className="text-muted text-xs">Открытые вопросы · 0</p>
          ) : (
            questions !== undefined && (
              <Button variant="ghost" size="sm" onClick={onReview}>
                Открытые вопросы · {questions}
              </Button>
            )
          )}
        </div>
        {!latest ? (
          <div className="glass flex flex-col items-center rounded-3xl border border-dashed border-white/10 px-6 py-12 text-center">
            <EventHorizon
              state={generating ? 'active' : 'calm'}
              className="size-36"
            />
            <p className="mt-6 font-medium">
              {generating ? 'Формируем документы' : 'Документов пока нет'}
            </p>
            <p className="text-muted mt-2 max-w-sm text-sm leading-6">
              {generating
                ? 'Это займёт немного времени — файлы появятся здесь автоматически.'
                : 'Сформированные DOCX появятся здесь для скачивания.'}
            </p>
          </div>
        ) : (
          <div className="glass relative overflow-hidden rounded-3xl border border-white/[0.08] bg-[radial-gradient(100%_140%_at_100%_0%,#2a0a1277,transparent_55%)] p-5 sm:p-6">
            <div className="mb-5 flex flex-wrap items-center gap-3">
              <BadgeCheck
                size={22}
                className={
                  latest.confirmed ? 'text-emerald-300' : 'text-zinc-400'
                }
              />
              <p className="font-heading text-lg font-bold">
                {latest.confirmed ? 'Комплект документов' : 'Черновой комплект'}
              </p>
              <GenerationStatus generation={latest} />
              <span className="text-muted text-xs">
                версия сведений {latest.revision} ·{' '}
                <RelativeTime value={latest.createdAt} />
              </span>
            </div>
            {!fresh && (
              <div className="mb-5">
                <Notice tone="neutral">
                  Сведения или источники изменились после формирования.
                  Сформируйте комплект заново, чтобы документы совпадали с
                  текущей версией.
                </Notice>
              </div>
            )}
            <GeneratedFiles workId={view.work.id} generation={latest} large />
          </div>
        )}
        {older.length > 0 && (
          <Disclosure
            className="glass mt-4 rounded-2xl border border-white/[0.06] px-4"
            title={
              <span className="text-muted text-sm">
                Предыдущие версии · {older.length}
              </span>
            }
          >
            <ul aria-label="Предыдущие выпуски" className="grid gap-5">
              {older.map((generation) => (
                <li key={generation.id}>
                  <p className="text-muted mb-2 flex flex-wrap items-center gap-2 text-xs">
                    {generation.confirmed ? 'Документы' : 'Черновик'} · версия{' '}
                    {generation.revision} ·{' '}
                    <RelativeTime value={generation.createdAt} />
                    <GenerationStatus generation={generation} />
                  </p>
                  {generation.revision !== view.work.revision && (
                    <p className="text-muted mb-2 text-xs">
                      Сведения или источники изменились после формирования.
                    </p>
                  )}
                  <GeneratedFiles
                    workId={view.work.id}
                    generation={generation}
                  />
                </li>
              ))}
            </ul>
          </Disclosure>
        )}
      </section>
    </div>
  );
}
