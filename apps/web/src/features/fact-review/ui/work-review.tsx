'use client';
import { Wand2 } from 'lucide-react';
import { useRef, useState } from 'react';

import { type FieldKey } from '@anyko/contracts/catalog';
import { type WorkView } from '@anyko/contracts/works';
import { hasSubmittedAttachments } from '@anyko/document-values/attachments';
import { hasEmploymentFields } from '@anyko/document-values/employment';
import { Button, Disclosure, SegmentedControl } from '@anyko/ui';
import { EventHorizon } from '@anyko/ui/brand';

import {
  reviewFields,
  type ReviewFilter,
} from '@/features/fact-review/model/review';

import { asObligationField } from '../model/obligation-draft';

import type { FactsForm } from './facts-form';
import { ObligationEditor } from './obligations/editor';
import { PackagePreview } from './package-preview';
import { AttachmentReview } from './review/attachments/attachment-review';
import { CandidateList } from './review/candidate-list';
import { EditConflicts } from './review/edit-conflicts';
import { EmploymentReview } from './review/employment-review';
import type { OpenSource } from './review/source-fragments';
import { DraftRevisions } from './revisions/changes';
import { SessionContext } from './session-context';

export function WorkReview({
  view,
  facts,
  busy,
  onOpen,
}: {
  view: WorkView;
  facts: FactsForm;
  busy: boolean;
  onOpen: OpenSource;
}) {
  const { values } = facts;
  const [filter, setFilter] = useState<ReviewFilter>('attention');
  const [panel, setPanel] = useState<'facts' | 'drafts' | 'revisions'>('facts');
  const hasDraftHistory = Boolean(view.draftHistory ?? view.facts.questions);
  const reviewBar = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState<{ key: FieldKey; nonce: number }>();
  const {
    attention,
    visible,
    quick: availableQuick,
    total,
    complete,
  } = reviewFields(view, values, filter);
  const quick = availableQuick.filter(
    ({ field }) => !facts.obligationFields.some((key) => key === field.key),
  );
  // Каждый переход получает новый nonce: повторный переход к тому же полю снова его подсвечивает.
  const jump = (key: FieldKey) => {
    setFocus((previous) => ({ key, nonce: (previous?.nonce ?? 0) + 1 }));
    setPanel('drafts');
  };
  return (
    <div className="grid min-w-0 grid-cols-1 gap-5">
      <div
        ref={reviewBar}
        className="glass sticky top-3 z-20 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-white/10 p-2 shadow-[0_18px_40px_-24px_#000]"
      >
        <SegmentedControl
          label="Раздел проверки"
          value={panel}
          onValueChange={(next) => {
            setFocus(undefined);
            setPanel(next);
          }}
          items={[
            { value: 'facts', label: 'Сведения из файлов' },
            { value: 'drafts', label: 'Черновики документов' },
            ...(hasDraftHistory
              ? [{ value: 'revisions' as const, label: 'История редакций' }]
              : []),
          ]}
        />
        {panel === 'facts' && total > 0 && (
          <SegmentedControl
            label="Какие сведения показать"
            size="sm"
            value={filter}
            onValueChange={setFilter}
            items={[
              {
                value: 'attention',
                label: `Требуют внимания · ${String(attention.length)}`,
              },
              { value: 'all', label: `Все поля · ${String(total)}` },
            ]}
          />
        )}
        <div className="ml-auto flex flex-wrap items-center gap-3">
          {total > 0 && (
            <div className="flex items-center gap-2.5 px-1">
              <div
                role="progressbar"
                aria-label="Заполнено полей комплекта"
                aria-valuenow={complete}
                aria-valuemax={total}
                aria-valuetext={`${String(complete)} из ${String(total)}`}
                className="h-1.5 w-20 overflow-hidden rounded-full bg-white/10 sm:w-28"
              >
                <div
                  className="h-full rounded-full bg-linear-to-r from-[#db143c] to-[#ff8da4] motion-safe:transition-[width] motion-safe:duration-300"
                  style={{ width: `${String((complete / total) * 100)}%` }}
                />
              </div>
              <p className="text-muted text-xs whitespace-nowrap tabular-nums">
                <span className="text-ink font-semibold">{complete}</span> из{' '}
                {total} заполнено
              </p>
            </div>
          )}
          {hasSubmittedAttachments(view.package.fields) && (
            <AttachmentReview
              attachments={view.package.attachments}
              documents={view.documents}
              candidates={view.facts.candidates}
              value={values.submittedAttachments}
              disabled={busy}
              onChange={(value) => {
                facts.change({ submittedAttachments: value });
              }}
              onOpen={onOpen}
            />
          )}
        </div>
      </div>
      <EditConflicts view={view} facts={facts} busy={busy} />
      <section
        aria-labelledby="facts-title"
        hidden={panel !== 'facts'}
        className="w-full max-w-5xl justify-self-center"
      >
        <div className="mb-4">
          <h2
            id="facts-title"
            className="font-heading text-xl font-bold tracking-tight"
          >
            Найденные сведения
          </h2>
          <p className="text-muted mt-1 text-sm">
            Проверьте, что подставится в документы. Фрагменты из файлов помогут
            сверить значения.
          </p>
        </div>
        {hasEmploymentFields(view.package.fields) && (
          <EmploymentReview
            values={values}
            needsReview={view.facts.needsReview}
          />
        )}
        {quick.length > 1 && (
          <div className="animate-rise mb-5 flex flex-col gap-4 rounded-2xl border border-[#ff3b62]/25 bg-[#db143c]/[0.06] p-4 backdrop-blur-[18px] sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm leading-6">
              <span className="font-medium">
                Полей с одним вариантом: {quick.length}
              </span>
              <span className="text-muted block text-xs">
                Заполнятся только пустые поля, для которых найдено одно
                значение.
              </span>
            </p>
            <Button
              disabled={busy}
              onClick={() => {
                facts.change(
                  Object.fromEntries(
                    quick.map(({ field, candidates }) => [
                      field.key,
                      candidates[0]?.value ?? null,
                    ]),
                  ),
                );
              }}
            >
              <Wand2 size={16} />
              Заполнить поля ({quick.length})
            </Button>
          </div>
        )}
        {!view.facts.candidates.length &&
        !attention.length &&
        filter === 'attention' ? (
          <div className="glass flex flex-col items-center rounded-3xl border border-dashed border-white/10 px-6 py-12 text-center">
            <EventHorizon state="calm" className="size-36" />
            <p className="mt-6 font-medium">Сведений пока нет</p>
            <p className="text-muted mt-2 max-w-md text-sm leading-6">
              Найденные значения с цитатами появятся здесь после извлечения.
              Поля также можно заполнить в черновиках документов.
            </p>
          </div>
        ) : !visible.length ? (
          <div className="glass rounded-2xl border border-white/10 px-6 py-8 text-center text-sm">
            <p role="status" className="font-medium">
              Поля для проверки не отмечены
            </p>
            <Button
              variant="secondary"
              size="sm"
              className="mt-3"
              onClick={() => {
                setFilter('all');
              }}
            >
              Посмотреть все поля
            </Button>
          </div>
        ) : (
          <CandidateList
            visible={visible}
            values={values}
            view={view}
            managedCollections={facts.obligationFields}
            onApply={(patch) => {
              facts.change(patch);
            }}
            busy={busy}
            unsaved={facts.hasEdits}
            jump={jump}
            onOpen={onOpen}
          />
        )}
        {view.session?.context && (
          <Disclosure
            className="mt-5 rounded-2xl border border-white/10 px-4"
            title="Сводка Anyko по файлам"
          >
            <SessionContext
              session={view.session}
              revision={view.work.revision}
              inputRevision={view.work.inputRevision}
              sourceIds={view.documents.map(({ id }) => id)}
              fields={view.package.fields}
            />
          </Disclosure>
        )}
      </section>
      {panel === 'revisions' && hasDraftHistory && (
        <DraftRevisions
          view={view}
          busy={busy || facts.hasEdits}
          onOpen={onOpen}
        />
      )}
      {panel === 'drafts' && (
        <section
          aria-labelledby="paper-title"
          className={facts.hasEdits ? 'pb-32' : undefined}
        >
          <h2
            id="paper-title"
            className="font-heading mb-1 text-xl font-bold tracking-tight"
          >
            Черновики документов
          </h2>
          <p className="text-muted mb-4 text-sm">
            Поля общие для всего комплекта: исправление в одном документе
            появится во всех.
          </p>
          <PackagePreview
            pack={view.package}
            values={values}
            needsReview={view.facts.needsReview}
            disabled={busy}
            focus={focus}
            managedCollections={facts.obligationFields}
            customEditor={(field) => {
              const key = asObligationField(field.key);
              return key && facts.obligationFields.includes(key) ? (
                <ObligationEditor
                  key={key}
                  view={view}
                  facts={facts}
                  field={field}
                  fieldKey={key}
                  disabled={busy}
                  onOpen={onOpen}
                />
              ) : null;
            }}
            onBack={() => {
              setFocus(undefined);
              setPanel('facts');
              requestAnimationFrame(() => {
                reviewBar.current?.scrollIntoView({ block: 'start' });
                reviewBar.current
                  ?.querySelector<HTMLElement>('[aria-pressed=true]')
                  ?.focus({ preventScroll: true });
              });
            }}
            onChange={(key, value) => {
              facts.change({ [key]: value });
            }}
          />
        </section>
      )}
    </div>
  );
}
