import { ZodError } from 'zod';

import type { FactSourceText } from '../../../profiles/agent-policy';
import type { FactPolicy } from '../../../profiles/fact-policy';
import type { FieldDefinition, FieldKey } from '../../../profiles/fields';
import {
  combineCandidates,
  selectPackageCandidates,
} from '../domain/candidates';
import {
  discrepanciesForDraft,
  mergeDraftQuestions,
  priorQuestionValue,
} from '../domain/draft-questions';
import {
  obligationCollectionValue,
  trackedObligationFields,
} from '../domain/obligation-draft';
import { followObligationDecisions } from '../domain/obligation-proposals';
import { mergeCandidates } from '../domain/values';
import type { AgentDraftReview } from '../questions';
import type { WorkFacts } from '../schemas';

export interface RunProposals {
  factPolicy?: FactPolicy | undefined;
  fields: readonly FieldDefinition[];
  packageFields: readonly FieldDefinition[];
  excludedFields?: ReadonlySet<FieldKey> | undefined;
  confirmed: boolean;
  preserveExisting?: boolean;
  candidates: WorkFacts['candidates'];
  contextCandidates?: WorkFacts['candidates'];
  passportIds?: ReadonlySet<string>;
  sourceTexts?: readonly FactSourceText[];
  review?: AgentDraftReview | undefined;
}

export function projectRunFacts(
  current: WorkFacts,
  {
    factPolicy,
    candidates,
    contextCandidates,
    fields,
    packageFields,
    excludedFields,
    confirmed,
    preserveExisting,
    passportIds,
    sourceTexts,
    review,
  }: RunProposals,
  newObligationId?: () => string,
) {
  const allowed = packageFields.filter(({ key }) => !excludedFields?.has(key));
  const obligationKeys = trackedObligationFields(allowed);
  let existing = current;
  for (const key of obligationKeys) {
    const value = obligationCollectionValue(existing, key);
    if (value !== (existing.values[key] ?? null))
      existing = { ...existing, values: { ...existing.values, [key]: value } };
  }
  candidates = selectPackageCandidates(candidates, allowed);
  if (contextCandidates)
    contextCandidates = selectPackageCandidates(contextCandidates, allowed);
  const keys = new Set(packageFields.map(({ key }) => key));
  const previous = existing.candidates.filter(({ field }) => keys.has(field));
  let selected = preserveExisting ? previous : combineCandidates(candidates);
  let extractionAccepted = !preserveExisting;
  let contextAccepted = false;
  try {
    selected = combineCandidates(candidates, previous);
    extractionAccepted = true;
    if (contextCandidates !== undefined) {
      selected = combineCandidates(selected, contextCandidates);
      contextAccepted = true;
    }
  } catch (error) {
    if (
      !(error instanceof ZodError) ||
      error.issues.length !== 1 ||
      error.issues[0]?.code !== 'too_big' ||
      error.issues[0].origin !== 'array' ||
      error.issues[0].path.length !== 0
    )
      throw error;
    // При выходе за бюджет остаётся последняя принятая группа кандидатов.
  }

  const questions =
    review &&
    newObligationId &&
    mergeDraftQuestions(
      current.questions,
      contextAccepted
        ? discrepanciesForDraft(
            review,
            allowed,
            newObligationId,
            priorQuestionValue(current, allowed, factPolicy),
          )
        : [],
    );
  const heldFields = new Set([
    ...(excludedFields ?? []),
    ...(questions ?? current.questions ?? []).flatMap(({ field, resolved }) =>
      resolved ? [] : [field],
    ),
  ]);
  const sourceChecks = sourceTexts?.length
    ? factPolicy?.sourceChecks?.(sourceTexts)
    : undefined;
  const next = mergeCandidates(
    existing,
    selected,
    confirmed,
    preserveExisting,
    heldFields,
    passportIds,
    sourceChecks,
    sourceTexts,
    packageFields,
    factPolicy,
  );
  if (!contextAccepted) {
    // Необязательная стадия не стирает известные значения без новых кандидатов.
    for (const { key: field } of fields) {
      const saved = existing.values[field] ?? null;
      const stale =
        factPolicy?.obligations?.uses(field, [saved]) &&
        Array.isArray(saved) &&
        saved.some((row) => sourceChecks?.hasNewerBalance(row));
      if (!stale && !selected.some((candidate) => candidate.field === field))
        next.values[field] = saved;
    }
  }
  for (const key of obligationKeys) {
    if (heldFields.has(key)) continue;
    followObligationDecisions(existing, next, key, {
      candidates: selected,
      definition: packageFields.find(({ key: field }) => field === key),
      policy: factPolicy,
      sources: sourceTexts,
      newObligationId,
    });
  }
  if (questions?.length) next.questions = questions;
  return {
    next,
    extractionAccepted,
    contextAccepted,
    extraction: candidates,
    context: contextCandidates,
  };
}
