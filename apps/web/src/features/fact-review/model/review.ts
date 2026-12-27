import type {
  FieldKey,
  FieldValue,
  FieldValues,
} from '@anyko/contracts/catalog';
import type { WorkView } from '@anyko/contracts/works';
import { hasSubmittedAttachments } from '@anyko/document-values/attachments';
import {
  familyStatementNeedsReview,
  statementDefaultValue,
} from '@anyko/document-values/bankruptcy-projection';
import { canonicalCalendarDate } from '@anyko/document-values/calendar-date';
import { assessEmployment } from '@anyko/document-values/employment';
import { canonicalMoneyAmount } from '@anyko/document-values/money';
import {
  applyCreditorRegistryCandidate,
  applyObligationCandidate,
  obligationFields,
} from '@anyko/document-values/obligations';
import { postalLookupAddress } from '@anyko/document-values/statement-layout';
import {
  comparableText,
  isRussianCitizenship,
} from '@anyko/document-values/text-value';

import { sameFieldValue } from './field-value';

export type ReviewFilter = 'all' | 'attention';
export type ReviewField = {
  field: WorkView['package']['fields'][number];
  candidates: WorkView['facts']['candidates'];
  conflict: boolean;
  evidenceLost: boolean;
  attention: boolean;
};

export function normalizedReviewValue<T extends FieldValue | undefined>(
  field: ReviewField['field'],
  value: T,
): FieldValue | T {
  if (typeof value !== 'string') return value;
  if (field.valueType === 'date') return canonicalCalendarDate(value) ?? value;
  if (field.valueType === 'money') return canonicalMoneyAmount(value) ?? value;
  return value;
}

export function invalidReviewValue(
  field: ReviewField['field'],
  value: FieldValue,
): boolean {
  return (
    typeof value === 'string' &&
    ((field.valueType === 'date' &&
      canonicalCalendarDate(value) === undefined) ||
      (field.valueType === 'money' &&
        canonicalMoneyAmount(value) === undefined))
  );
}

export function candidateSelection(
  value: FieldValue | undefined,
  saved: FieldValue | undefined,
) {
  const unchanged = sameFieldValue(value, saved);
  return (candidate: ReviewField['candidates'][number]) => {
    if (unchanged) return candidate.selected;
    if (
      obligationFields.some((field) => field === candidate.field) &&
      Array.isArray(value) &&
      Array.isArray(candidate.value) &&
      candidate.value.length
    )
      return candidate.value.every((row) =>
        value.some((current) => sameReviewValue([current], [row])),
      );
    return sameReviewValue(value, candidate.value);
  };
}

export function sameReviewValue(
  a: FieldValue | undefined,
  b: FieldValue | undefined,
): boolean {
  return typeof a === 'string' && typeof b === 'string'
    ? comparableText(a) === comparableText(b)
    : sameFieldValue(a, b);
}

export function reviewCandidateValue(
  key: FieldKey,
  current: FieldValue | undefined,
  value: FieldValue,
  registry: boolean,
) {
  if (!Array.isArray(value)) return value;
  if (registry) return applyCreditorRegistryCandidate(current, value) ?? null;
  return value.length && obligationFields.some((field) => field === key)
    ? applyObligationCandidate(current, value)
    : value;
}

export function reviewValuePresentation(
  key: FieldKey,
  values: FieldValues,
  needsReview: readonly FieldKey[] | undefined,
) {
  const value = values[key];
  if (key === 'employmentHistory') {
    const employment = assessEmployment(values, undefined, needsReview);
    return employment.status === 'active'
      ? { value: employment.employer, label: 'Работодатель в заявлении' }
      : { value, label: 'Кадровые записи для проверки' };
  }
  if (
    key === 'citizenship' &&
    typeof value === 'string' &&
    isRussianCitizenship(value)
  )
    return { value: 'гражданин Российской Федерации' };
  return { value };
}

export const familyConfirmations = [
  'Не состою в зарегистрированном браке.',
  'На иждивении несовершеннолетних детей не имею.',
] as const;

export function familyConfirmationLines(value: FieldValue | undefined) {
  if (value == null) return [];
  if (typeof value !== 'string') return null;
  const lines = value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.every((line) =>
    familyConfirmations.some((known) => known === line),
  )
    ? [...new Set(lines)]
    : null;
}

export function reviewFields(
  view: WorkView,
  values: FieldValues,
  filter: ReviewFilter,
) {
  const conflicts = new Set(view.facts.discrepancyFields);
  const evidenceLost = new Set(view.facts.needsReview);
  const questions = new Set(view.facts.questions?.map(({ field }) => field));
  const reviewable = hasSubmittedAttachments(view.package.fields)
    ? view.package.fields.filter(
        ({ key }) => key !== 'attachments' && key !== 'submittedAttachments',
      )
    : view.package.fields;
  const fields: ReviewField[] = reviewable.map((field) => {
    const candidates = view.facts.candidates.filter(
      ({ field: key }) => key === field.key,
    );
    const conflict = conflicts.has(field.key);
    const lost = evidenceLost.has(field.key);
    const current = values[field.key];
    return {
      field,
      candidates,
      conflict,
      evidenceLost: lost,
      attention:
        conflict ||
        lost ||
        questions.has(field.key) ||
        ((field.key === 'postalCode' || field.key === 'registrationAddress') &&
          !current &&
          !!postalLookupAddress(values)) ||
        (field.key === 'familyDetails' &&
          ((familyConfirmationLines(view.facts.values[field.key])?.length ??
            familyConfirmations.length) < familyConfirmations.length ||
            (typeof current === 'string' &&
              familyStatementNeedsReview(current)))) ||
        (view.package.documents.some(
          ({ filling }) =>
            filling?.functionId === 'bfl-v1' && filling.layout === 'statement',
        ) &&
          statementDefaultValue(values, field.key) !== undefined) ||
        (view.facts.values[field.key] == null && candidates.length > 0),
    };
  });
  const attention = fields.filter((item) => item.attention);
  const withFindings = fields.filter(
    (item) => !item.attention && item.candidates.length,
  );
  const withoutFindings = fields.filter(
    (item) => !item.attention && !item.candidates.length,
  );
  const visible =
    filter === 'attention'
      ? attention
      : [...attention, ...withFindings, ...withoutFindings];
  const quick = fields.filter(
    ({ field, candidates, conflict, evidenceLost }) =>
      !conflict &&
      !evidenceLost &&
      !questions.has(field.key) &&
      values[field.key] == null &&
      candidates.length > 0 &&
      candidates.every(
        ({ origin, value }) =>
          origin !== 'inference' &&
          !invalidReviewValue(field, value) &&
          sameReviewValue(
            normalizedReviewValue(field, value),
            normalizedReviewValue(field, candidates[0]?.value),
          ),
      ),
  );
  const total = reviewable.length;
  const complete = reviewable.filter(
    (field) => values[field.key] != null,
  ).length;
  return { attention, visible, quick, total, complete };
}

/** Краткая сводка проверки для шагов работы: заполнено, всего и сколько полей требуют внимания. */
export function reviewSummary(view: WorkView, values: FieldValues) {
  const { attention, total, complete } = reviewFields(view, values, 'all');
  return { attention: attention.length, total, complete };
}
