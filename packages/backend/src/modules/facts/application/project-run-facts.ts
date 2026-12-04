import { ZodError } from 'zod';

import { bflFactPolicy } from '#backend/profiles/bfl/fact-policy';
import type { FieldKey } from '#backend/profiles/bfl/fields';
import type { FactPolicy, FactSourceText } from '#backend/profiles/fact-policy';

import { combineCandidates } from '../domain/candidates';
import { createFactRules } from '../domain/values';
import type { WorkFacts } from '../schemas';

export interface RunProposals {
  fields: readonly FieldKey[];
  factPolicy?: FactPolicy | undefined;
  excludedFields?: ReadonlySet<FieldKey> | undefined;
  confirmed: boolean;
  preserveExisting?: boolean;
  candidates: WorkFacts['candidates'];
  contextCandidates?: WorkFacts['candidates'];
  passportIds?: ReadonlySet<string>;
  sourceTexts?: readonly FactSourceText[];
}

export function projectRunFacts(
  existing: WorkFacts,
  {
    candidates,
    contextCandidates,
    fields,
    excludedFields,
    confirmed,
    preserveExisting,
    passportIds,
    sourceTexts,
    factPolicy = bflFactPolicy,
  }: RunProposals,
) {
  const allowedFields = new Set(
    fields.filter((field) => !excludedFields?.has(field)),
  );
  candidates = candidates.filter(({ field }) => allowedFields.has(field));
  contextCandidates = contextCandidates?.filter(({ field }) =>
    allowedFields.has(field),
  );
  let selected = preserveExisting
    ? existing.candidates
    : combineCandidates(factPolicy, candidates);
  let extractionAccepted = !preserveExisting;
  let contextAccepted = false;
  try {
    selected = combineCandidates(factPolicy, candidates, existing.candidates);
    extractionAccepted = true;
    if (contextCandidates !== undefined) {
      selected = combineCandidates(factPolicy, selected, contextCandidates);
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

  const sourceChecks = sourceTexts?.length
    ? factPolicy.debtSourceChecks(sourceTexts)
    : undefined;
  const next = createFactRules(factPolicy, allowedFields).mergeCandidates(
    existing,
    selected,
    confirmed,
    preserveExisting,
    excludedFields,
    passportIds,
    sourceChecks,
    sourceTexts,
  );
  if (!contextAccepted) {
    // Необязательная стадия не стирает известные значения без новых кандидатов.
    for (const field of allowedFields) {
      const saved = existing.values[field] ?? null;
      const stale =
        factPolicy.usesBankObligations(field, [saved]) &&
        Array.isArray(saved) &&
        saved.some((row) => sourceChecks?.hasNewerBalance(row));
      if (!stale && !selected.some((candidate) => candidate.field === field))
        next.values[field] = saved;
    }
  }
  return {
    next,
    extractionAccepted,
    contextAccepted,
    extraction: candidates,
    context: contextCandidates,
  };
}
