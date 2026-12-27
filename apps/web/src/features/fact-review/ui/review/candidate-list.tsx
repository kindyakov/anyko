import type {
  FieldKey,
  FieldValue,
  FieldValues,
} from '@anyko/contracts/catalog';
import type { WorkView } from '@anyko/contracts/works';
import { statementDefaultValue } from '@anyko/document-values/bankruptcy-projection';
import { canApplyCreditorRegistryCandidate } from '@anyko/document-values/obligations';
import { Button, StatusPill } from '@anyko/ui';

import {
  candidateFindingGroups,
  type Findings,
} from '@/features/fact-review/model/candidate-findings';
import { courtOptions } from '@/features/fact-review/model/court-options';
import { sameFieldValue } from '@/features/fact-review/model/field-value';
import {
  candidateSelection,
  invalidReviewValue,
  normalizedReviewValue,
  reviewCandidateValue,
  type ReviewField,
  reviewValuePresentation,
  sameReviewValue,
} from '@/features/fact-review/model/review';

import { DraftQuestions } from '../revisions/questions';

import { ReviewFieldActions } from './actions/review-field-actions';
import { CandidateOption, CandidateOptionsIntro } from './candidate-option';
import { CourtChoices } from './court-choices';
import { CurrentCandidateValue } from './current-candidate-value';
import { FieldCardHeader } from './field-card-header';
import { FindingSources } from './finding-sources';
import type { OpenSource } from './source-fragments';

export function CandidateList({
  visible,
  values,
  view,
  busy,
  unsaved = false,
  managedCollections = [],
  jump,
  onApply,
  onOpen,
}: {
  visible: ReviewField[];
  values: FieldValues;
  view: WorkView;
  busy: boolean;
  unsaved?: boolean;
  managedCollections?: readonly FieldKey[];
  jump: (key: FieldKey) => void;
  onApply: (patch: Partial<FieldValues>) => void;
  onOpen: OpenSource;
}) {
  return (
    <ul className="grid gap-3">
      {visible.map(
        ({ field, candidates, conflict, evidenceLost, attention }) => {
          const managed = managedCollections.includes(field.key);
          const questions =
            view.facts.questions?.filter(
              (question) => question.field === field.key,
            ) ?? [];
          const saved = view.facts.values[field.key];
          const current = values[field.key];
          const defaultText = view.package.documents.some(
            ({ filling }) =>
              filling?.functionId === 'bfl-v1' &&
              filling.layout === 'statement',
          )
            ? statementDefaultValue(values, field.key)
            : undefined;
          const changed = !sameFieldValue(current, saved);
          const comparable = normalizedReviewValue(field, current);
          const isSelected = candidateSelection(
            comparable,
            normalizedReviewValue(field, saved),
          );
          const groups = candidateFindingGroups(
            field,
            candidates,
            comparable,
            isSelected,
          );
          const choicesFor = (group: Findings & { value: FieldValue }) =>
            courtOptions(
              values,
              view.facts.candidates,
              field.key,
              group.value,
              group.courtSources.values(),
            );
          const { matching = [], options = [] } = Object.groupBy(
            groups,
            (group) =>
              !invalidReviewValue(field, group.value) &&
              sameReviewValue(comparable, group.value) &&
              !choicesFor(group).length
                ? 'matching'
                : 'options',
          );

          const apply = (
            option: (typeof options)[number],
            target: HTMLElement,
          ) => {
            target
              .closest('article')
              ?.querySelector('h3')
              ?.focus({ preventScroll: true });
            onApply({
              [field.key]: reviewCandidateValue(
                field.key,
                current,
                option.value,
                option.creditorSources.size > 0,
              ),
            });
          };

          return (
            <li key={field.key}>
              <article
                aria-labelledby={`review-field-${field.key}`}
                className={`glass relative overflow-hidden rounded-2xl border p-4 sm:p-5 ${attention ? 'border-amber-400/15' : 'border-white/[0.07]'}`}
              >
                {attention && (
                  <span
                    aria-hidden
                    className="absolute inset-y-0 left-0 w-1 bg-amber-400/70"
                  />
                )}
                <FieldCardHeader
                  id={`review-field-${field.key}`}
                  label={field.label}
                  filled={
                    !!defaultText ||
                    (current != null &&
                      !(typeof current === 'string' && !current.trim()))
                  }
                  conflict={conflict}
                  evidenceLost={evidenceLost}
                  onJump={() => {
                    jump(field.key);
                  }}
                />
                <CurrentCandidateValue
                  {...reviewValuePresentation(
                    field.key,
                    values,
                    view.facts.needsReview,
                  )}
                  defaultText={defaultText}
                  changed={changed}
                  evidenceLost={evidenceLost}
                  busy={busy}
                  emptyHint={
                    options.length
                      ? 'Пусто — проверьте варианты ниже'
                      : 'Пусто — в файлах значение не найдено'
                  }
                  onConfirmDefault={(text) => {
                    onApply({ [field.key]: text });
                  }}
                >
                  {matching.map((findings, index) => (
                    <div
                      key={index}
                      className="mt-3 border-t border-white/[0.08] pt-3"
                    >
                      <FindingSources
                        findings={findings}
                        documents={view.documents}
                        onOpen={onOpen}
                      />
                    </div>
                  ))}
                </CurrentCandidateValue>
                {questions.length > 0 && (
                  <DraftQuestions
                    questions={questions}
                    view={view}
                    busy={busy || unsaved}
                    allowApply={!managed && field.kind === 'text'}
                    onOpen={onOpen}
                  />
                )}
                <ReviewFieldActions
                  fieldKey={field.key}
                  values={values}
                  view={view}
                  busy={busy}
                  onApply={onApply}
                />
                {options.length > 0 && (
                  <section
                    className="mt-5 space-y-2.5"
                    aria-label="Варианты модели"
                  >
                    <CandidateOptionsIntro
                      count={options.length}
                      hasMatch={matching.length > 0}
                    />
                    {options.map((option, index) => (
                      <CandidateOption
                        number={options.length > 1 ? index + 1 : undefined}
                        key={index}
                        value={option.value}
                        findings={option}
                        documents={view.documents}
                        onOpen={onOpen}
                        action={
                          option.courtSources.size ? (
                            <CourtChoices
                              field={field.key}
                              choices={choicesFor(option)}
                              busy={busy}
                              primary={current == null && options.length === 1}
                              onApply={onApply}
                            />
                          ) : invalidReviewValue(field, option.value) ? (
                            <StatusPill tone="warning">
                              {field.valueType === 'date'
                                ? 'Непроверенная дата'
                                : 'Непроверенная сумма'}
                            </StatusPill>
                          ) : option.included ? (
                            <StatusPill tone="success">
                              Совпадает полностью или частично
                            </StatusPill>
                          ) : (
                            <Button
                              size="sm"
                              variant={
                                current == null && options.length === 1
                                  ? 'primary'
                                  : 'secondary'
                              }
                              disabled={
                                busy ||
                                (!managed &&
                                  option.creditorSources.size > 0 &&
                                  !canApplyCreditorRegistryCandidate(
                                    current,
                                    option.value,
                                  ))
                              }
                              onClick={(event) => {
                                if (managed) jump(field.key);
                                else apply(option, event.currentTarget);
                              }}
                            >
                              {managed
                                ? 'Перейти к таблице'
                                : 'Подставить это значение'}
                            </Button>
                          )
                        }
                      />
                    ))}
                  </section>
                )}
                {evidenceLost && (
                  <p className="mt-3 text-xs text-zinc-500">
                    Часть исходных фрагментов больше недоступна. Сверьте
                    значение с актуальными файлами.
                  </p>
                )}
              </article>
            </li>
          );
        },
      )}
    </ul>
  );
}
