import { canonicalMoneyAmount } from '@anyko/document-values/money';
import {
  containsCreditorRegistryCandidate,
  isBankObligation,
  sameObligation,
} from '@anyko/document-values/obligations';
import { comparableText } from '@anyko/document-values/text-value';

import type { FactSourceText } from '../../../profiles/agent-policy';
import type { FactPolicy, SourceChecks } from '../../../profiles/fact-policy';
import type {
  FieldDefinition,
  FieldRow,
  FieldValue,
  FieldValues,
} from '../../../profiles/fields';
import {
  canonicalScalar,
  isRubles,
  typedEvidence,
} from '../../../profiles/value-types';
import { factsSchema, type WorkFacts } from '../schemas';

export function packageFacts(
  current: WorkFacts,
  fields: readonly FieldDefinition[],
): WorkFacts {
  const keys = new Set(fields.map(({ key }) => key));
  return {
    ...current,
    values: Object.fromEntries(
      fields.map(({ key }) => [key, current.values[key] ?? null]),
    ),
    manual: current.manual.filter((key) => keys.has(key)),
    confirmed: current.confirmed.filter((key) => keys.has(key)),
    ...(current.needsReview && {
      needsReview: current.needsReview.filter((key) => keys.has(key)),
    }),
    candidates: current.candidates.filter(({ field }) => keys.has(field)),
    ...(current.questions && {
      questions: current.questions.filter(({ field }) => keys.has(field)),
    }),
  };
}

export function emptyFacts(fields: readonly FieldDefinition[]): WorkFacts {
  return {
    version: 1,
    values: Object.fromEntries(fields.map(({ key }) => [key, null])),
    manual: [],
    confirmed: [],
    candidates: [],
  };
}

export function mergeCandidates(
  current: WorkFacts,
  candidates: WorkFacts['candidates'],
  confirmed: boolean,
  preserveExisting = false,
  excludedFields?: ReadonlySet<Candidate['field']>,
  passportIds?: ReadonlySet<string>,
  sourceChecks?: SourceChecks,
  sourceTexts?: readonly FactSourceText[],
  fields: readonly FieldDefinition[] = [],
  policy: FactPolicy = {},
): WorkFacts {
  const values = { ...current.values };
  const confirmedFields = new Set(current.confirmed);
  const obligations = policy.obligations;
  for (const definition of fields) {
    const { key } = definition;
    if (excludedFields?.has(key)) continue;
    const saved = values[key] ?? null;
    const isConfirmed = confirmed || confirmedFields.has(key);
    if (
      (isConfirmed && (!preserveExisting || saved !== null)) ||
      current.needsReview?.includes(key) ||
      current.manual.includes(key)
    )
      continue;
    const proposals = candidates.filter((candidate) => candidate.field === key);
    const found = proposals.filter(({ origin }) => origin !== 'inference');
    if (obligations?.uses(key, [saved, ...found.map(({ value }) => value)])) {
      const { value: proposed, missingCurrentBalance } = obligations.reconcile(
        saved,
        found,
        sourceChecks,
        sourceTexts,
      );
      if (preserveExisting && Array.isArray(saved) && !missingCurrentBalance) {
        values[key] = [
          ...saved.map((old) =>
            Array.isArray(proposed)
              ? (proposed.find(
                  (row) =>
                    sameObligation(old, row) &&
                    (sourceChecks?.hasNewerBalance(old) ||
                      obligations.supersedes(row, old) ||
                      obligations.fillsType(row, old)),
                ) ?? old)
              : old,
          ),
          ...(Array.isArray(proposed)
            ? proposed.filter(
                (row) => !saved.some((old) => sameObligation(old, row)),
              )
            : []),
        ];
      } else {
        values[key] = proposed;
      }
      continue;
    }
    if (!found.length && proposals.length) continue;
    const supported = found
      .map((candidate) => ({
        value: automaticValue(policy, candidate, {
          sources: sourceTexts,
          definition,
        }),
        evidence: candidate.evidence,
      }))
      .filter(({ value }) => value !== null);
    const proposed =
      key === policy.employmentIncomeField && ambiguousIncome(supported)
        ? null
        : reconcile(
            policy,
            definition,
            supported.map(({ value }) => value),
          );
    const passport = preferredPassportValue(
      definition,
      proposed,
      found,
      passportIds,
      policy,
    );
    if (preserveExisting && saved !== null) {
      if (Array.isArray(saved) && Array.isArray(proposed))
        values[key] = reconcile(policy, definition, [saved, proposed]) ?? saved;
      if (
        passport !== undefined &&
        includesFactValue(policy, definition, saved, passport)
      )
        values[key] = passport;
      continue;
    }
    values[key] = passport ?? proposed;
    if (preserveExisting && proposed !== null) confirmedFields.delete(key);
  }
  return factsSchema.parse({
    ...current,
    values,
    candidates,
    confirmed: [...confirmedFields],
  });
}

function preferredPassportValue(
  definition: FieldDefinition,
  proposed: FieldValue,
  candidates: WorkFacts['candidates'],
  passportIds: ReadonlySet<string> | undefined,
  policy: FactPolicy,
) {
  if (
    !passportIds?.size ||
    typeof proposed !== 'string' ||
    definition.key === policy.previousNamesField ||
    definition.valueType === 'date' ||
    definition.valueType === 'money'
  )
    return undefined;
  for (const candidate of candidates) {
    if (
      candidate.origin === 'context' ||
      !candidate.evidence.some(({ documentId }) => passportIds.has(documentId))
    )
      continue;
    const value = automaticValue(policy, candidate, { definition });
    if (
      typeof value === 'string' &&
      includesFactValue(policy, definition, proposed, value)
    )
      return value;
  }
  return undefined;
}

/** Расхождения определяются по сохранённым сведениям и сведённым кандидатам. */
export function findFactDiscrepancies(
  current: WorkFacts,
  fields: readonly FieldDefinition[],
  policy: FactPolicy = {},
) {
  const obligations = policy.obligations;
  return fields
    .filter((definition) => {
      const { key } = definition;
      const candidates = current.candidates.filter(
        (c) =>
          c.field === key && reconcile(policy, definition, [c.value]) !== null,
      );
      if (!candidates.length) return false;
      const saved = current.values[key] ?? null;
      const documentCandidates = candidates.filter(
        ({ creditorSource }) => !creditorSource,
      );
      if (
        !current.confirmed.includes(key) &&
        candidates.some(
          (candidate) =>
            candidate.creditorSource &&
            !containsCreditorRegistryCandidate(saved, candidate.value),
        )
      )
        return true;
      if (!documentCandidates.length) return false;
      if (
        obligations?.uses(key, [saved, ...candidates.map(({ value }) => value)])
      ) {
        if (
          !current.confirmed.includes(key) &&
          obligations.hasUnknownType(saved)
        )
          return true;
        return documentCandidates.some(
          (candidate) =>
            !matchesObligationCandidate(saved, candidate, policy, obligations),
        );
      }
      const original = reconcileCandidates(
        policy,
        definition,
        documentCandidates,
      );
      if (original === null && key !== policy.citizenshipField) return true;

      const manual = current.manual.includes(key);
      if (manual && saved === null) return true;
      if (saved === null) return false;

      const comparableSaved = comparableFactValue(
        policy,
        key,
        reconcile(policy, definition, [saved]),
      );
      if (
        comparableFactValue(policy, key, original) === comparableSaved ||
        candidates.some(
          ({ value }) =>
            comparableFactValue(
              policy,
              key,
              reconcile(policy, definition, [value]),
            ) === comparableSaved,
        )
      )
        return false;
      const automatic = reconcileCandidates(
        policy,
        definition,
        documentCandidates,
        (candidate) => automaticValue(policy, candidate, { definition }),
      );
      return comparableFactValue(policy, key, automatic) !== comparableSaved;
    })
    .map(({ key }) => key);
}

export function markSelectedCandidates(
  { values, candidates, needsReview }: WorkFacts,
  fields: readonly FieldDefinition[],
  policy: FactPolicy = {},
) {
  const obligations = policy.obligations;
  const definitions = new Map(fields.map((field) => [field.key, field]));
  return candidates.map((candidate) => {
    const { field, value } = candidate;
    const definition = definitions.get(field);
    if (!definition) return { ...candidate, selected: false };
    const saved = reconcile(policy, definition, [values[field] ?? null]);
    const selected =
      saved !== null &&
      !needsReview?.includes(field) &&
      (candidate.creditorSource
        ? containsCreditorRegistryCandidate(saved, value)
        : obligations?.uses(field, [saved, value])
          ? matchesObligationCandidate(saved, candidate, policy, obligations)
          : includesFactValue(policy, definition, saved, value) ||
            (candidate.origin !== 'inference' &&
              (field === policy.citizenshipField ||
                reconcile(policy, definition, [saved, value]) !== null) &&
              includesFactValue(
                policy,
                definition,
                saved,
                automaticValue(policy, candidate, { definition }),
              )));
    return { ...candidate, selected };
  });
}

function matchesObligationCandidate(
  saved: FieldValue,
  candidate: Candidate,
  policy: FactPolicy,
  obligations: NonNullable<FactPolicy['obligations']>,
) {
  const supported = automaticValue(policy, candidate);
  // A less precise model label cannot hide a conflict with the quoted type.
  if (
    Array.isArray(supported) &&
    supported.some(({ type }) => obligations.knownType(type))
  )
    return obligations.contains(saved, supported);
  return (
    obligations.contains(saved, candidate.value) ||
    obligations.contains(saved, supported)
  );
}

function includesFactValue(
  policy: FactPolicy,
  definition: FieldDefinition,
  saved: FieldValue,
  proposed: FieldValue,
) {
  const { key } = definition;
  if (!Array.isArray(saved) || !Array.isArray(proposed))
    return (
      comparableFactValue(policy, key, saved) ===
      comparableFactValue(
        policy,
        key,
        reconcile(policy, definition, [proposed]),
      )
    );
  return (
    comparableFactValue(
      policy,
      key,
      reconcile(policy, definition, [saved, proposed]),
    ) === comparableFactValue(policy, key, saved)
  );
}

function reconcileCandidates(
  policy: FactPolicy,
  definition: FieldDefinition,
  candidates: WorkFacts['candidates'],
  valueOf: (candidate: WorkFacts['candidates'][number]) => FieldValue = (
    candidate,
  ) => candidate.value,
): FieldValue {
  return reconcile(
    policy,
    definition,
    candidates.map((candidate) => valueOf(candidate)),
  );
}

function comparableScalar(
  policy: FactPolicy,
  key: string,
  value: string,
): string {
  return comparableText(policy.comparableText?.(key, value) ?? value);
}

function comparableFactValue(
  policy: FactPolicy,
  key: string,
  value: FieldValue,
): string {
  if (typeof value === 'string')
    return stable(comparableScalar(policy, key, value));
  return Array.isArray(value)
    ? JSON.stringify(value.map((row) => stable([row])).sort())
    : stable(value);
}

export function editFacts(
  current: WorkFacts,
  values: Partial<FieldValues>,
  fields: readonly FieldDefinition[],
  policy: FactPolicy = {},
): WorkFacts {
  const manual = new Set(current.manual);
  const next = { ...current.values };
  for (const definition of fields) {
    const { key } = definition;
    if (!Object.hasOwn(values, key)) continue;
    const previous = current.values[key] ?? null;
    const value = values[key] ?? null;
    next[key] = value;
    if (
      typeof value === 'string' &&
      (definition.valueType === 'date' || definition.valueType === 'money')
    ) {
      const comparable = reconcile(policy, definition, [value]);
      if (comparable !== null)
        next[key] =
          comparable === reconcile(policy, definition, [previous])
            ? previous
            : comparable;
    }
    if (Array.isArray(value)) {
      const normalized = value.map((row) => comparableRow(definition, row));
      next[key] =
        Array.isArray(previous) &&
        stable(normalized) ===
          stable(previous.map((row) => comparableRow(definition, row)))
          ? previous
          : normalized;
    }
    if (stable(next[key] ?? null) !== stable(previous)) manual.add(key);
  }
  return factsSchema.parse({ ...current, values: next, manual: [...manual] });
}

export function confirmFacts(
  current: WorkFacts,
  fields: readonly FieldDefinition[],
): WorkFacts {
  return factsSchema.parse({
    ...current,
    confirmed: fields.map(({ key }) => key),
    ...(current.needsReview && { needsReview: [] }),
  });
}

type Candidate = WorkFacts['candidates'][number];
function automaticValue(
  policy: FactPolicy,
  candidate: Candidate,
  context?: Parameters<NonNullable<FactPolicy['automaticValue']>>[1],
) {
  if (policy.automaticValue) return policy.automaticValue(candidate, context);
  const { evidence, value } = candidate;
  const definition = context?.definition;
  const supported = (cell: string, matches: ReturnType<typeof typedEvidence>) =>
    !matches ||
    evidence.some(
      ({ imagePath, quote }) => imagePath === null && matches(cell, quote),
    );
  if (typeof value === 'string' && !supported(value, typedEvidence(definition)))
    return null;
  if (
    Array.isArray(value) &&
    value.some((row) =>
      definition?.columns.some((column) => {
        const cell = row[column.key];
        return (
          typeof cell === 'string' && !supported(cell, typedEvidence(column))
        );
      }),
    )
  )
    return null;
  return value;
}
export type FactEvidence = Candidate['evidence'][number];

export function supportedFactParts(
  policy: FactPolicy,
  definition: FieldDefinition,
  saved: FieldValue,
  candidates: Candidate[],
  reviewed: boolean,
  reduced?: ReadonlySet<Candidate>,
) {
  const proposals = candidates
    .filter((candidate) => candidate.field === definition.key)
    .map((candidate) => {
      if (reduced?.has(candidate))
        return policy.valueWithRemainingEvidence
          ? policy.valueWithRemainingEvidence(candidate, definition)
          : candidate.value;
      return reviewed
        ? candidate.value
        : automaticValue(policy, candidate, { definition });
    });
  if (!Array.isArray(saved)) {
    const comparable = reconcile(policy, definition, [saved]);
    return new Set(
      comparable !== null &&
        proposals.some((value) =>
          includesFactValue(policy, definition, comparable, value),
        )
        ? ['value']
        : [],
    );
  }
  if (!saved.length)
    return new Set(
      proposals.some((value) => Array.isArray(value) && !value.length)
        ? ['absence']
        : [],
    );
  const rows = proposals.flatMap((value) =>
    Array.isArray(value)
      ? value.map((row) => comparableRow(definition, row))
      : [],
  );
  const identity = policy.identity?.(definition.key) ?? [];
  const rowKey = (row: FieldRow) => {
    const key = identity.map((column) => row[column]);
    return key.length && key.every((cell) => cell?.trim())
      ? JSON.stringify(key)
      : stable([
          Object.fromEntries(
            Object.entries(row).filter(([, cell]) => cell !== null),
          ),
        ]);
  };
  const supported = new Set<string>();
  for (const [index, original] of saved.entries()) {
    const row = comparableRow(definition, original);
    const key = rowKey(row);
    const matching = rows.filter((candidate) =>
      isBankObligation(row)
        ? sameObligation(row, candidate)
        : rowKey(candidate) === key,
    );
    for (const [column, cell] of Object.entries(row))
      if (
        cell !== null &&
        matching.some((candidate) => candidate[column] === cell)
      )
        supported.add(`${String(index)}:${column}`);
  }
  return supported;
}

export function refreshFactEvidence(
  current: WorkFacts,
  refresh: (evidence: FactEvidence) => FactEvidence | null,
  fields: readonly FieldDefinition[],
  policy: FactPolicy = {},
): WorkFacts {
  const definitions = new Map(fields.map((field) => [field.key, field]));
  const lost = new Set<Candidate['field']>();
  const reduced = new Set<Candidate>();
  const candidates = current.candidates.flatMap((candidate) => {
    const evidence = candidate.evidence.flatMap(
      (entry) => refresh(entry) ?? [],
    );
    const refreshed = { ...candidate, evidence };
    if (evidence.length < candidate.evidence.length) {
      lost.add(candidate.field);
      if (candidate.origin === 'inference') return [];
      reduced.add(refreshed);
    }
    return evidence.length ? [refreshed] : [];
  });
  const needsReview = new Set(current.needsReview);
  for (const field of lost) {
    const value = current.values[field];
    const definition = definitions.get(field);
    if (value == null || !definition) continue;
    const reviewed =
      current.manual.includes(field) || current.confirmed.includes(field);
    const before = supportedFactParts(
      policy,
      definition,
      value,
      current.candidates,
      reviewed,
    );
    const after = supportedFactParts(
      policy,
      definition,
      value,
      candidates,
      reviewed,
      reduced,
    );
    if ([...before].some((part) => !after.has(part))) needsReview.add(field);
  }
  return factsSchema.parse({
    ...current,
    candidates,
    ...(current.questions && {
      questions: current.questions.flatMap((question) => {
        const evidence = question.evidence.flatMap(
          (entry) => refresh(entry) ?? [],
        );
        if (evidence.length !== question.evidence.length) return [];
        const previousEvidence = question.previousEvidence.flatMap(
          (entry) => refresh(entry) ?? [],
        );
        return [
          {
            ...question,
            evidence,
            previous:
              previousEvidence.length < question.previousEvidence.length
                ? null
                : question.previous,
            previousEvidence,
          },
        ];
      }),
    }),
    confirmed: current.confirmed.filter((key) => !needsReview.has(key)),
    needsReview: [...needsReview],
  });
}

export function sameFactValue(a: FieldValue, b: FieldValue) {
  return stable(a) === stable(b);
}

function stable(value: FieldValue): string {
  if (Array.isArray(value))
    return JSON.stringify(
      value.map((row) =>
        Object.fromEntries(
          Object.entries(row).sort(([a], [b]) => a.localeCompare(b)),
        ),
      ),
    );
  return JSON.stringify(value);
}
function comparableRow(definition: FieldDefinition, row: FieldRow): FieldRow {
  return Object.fromEntries(
    Object.entries(row).map(([column, value]) => [
      column,
      value !== null &&
      isRubles(definition.columns.find(({ key }) => key === column))
        ? (canonicalMoneyAmount(value) ?? value)
        : value,
    ]),
  );
}
function ambiguousIncome(
  values: { value: FieldValue; evidence: Candidate['evidence'] }[],
): boolean {
  const seen = new Map<string, Set<string>>();
  return values.some(
    ({ value, evidence }) =>
      Array.isArray(value) &&
      value.some((row) => {
        const payment = JSON.stringify([
          comparableText(row.employer ?? ''),
          row.month?.trim(),
          row.code?.trim() ?? '',
        ]);
        const line = row.sourceLine?.trim() ?? '';
        const documents = line
          ? evidence
              .filter(({ quote }) => quote.includes(line))
              .map(({ documentId }) => documentId)
          : [];
        const prior = seen.get(payment);
        const common = prior
          ? documents.filter((id) => prior.has(id))
          : documents;
        if (prior && !common.length) return true;
        seen.set(payment, new Set(common));
        return false;
      }),
  );
}

function reconcile(
  policy: FactPolicy,
  definition: FieldDefinition,
  found: FieldValue[],
): FieldValue {
  const { key } = definition;
  if (!found.length) return null;
  const isRows = (value: FieldValue): value is FieldRow[] =>
    Array.isArray(value);
  if (!found.every(isRows)) {
    const distinct = new Map<string, string>();
    for (const value of found) {
      if (typeof value !== 'string') continue;
      const canonical = canonicalScalar(definition, value);
      if (canonical === undefined) continue;
      const comparable = comparableScalar(policy, key, canonical);
      if (!distinct.has(comparable)) distinct.set(comparable, canonical);
    }
    return distinct.size === 1
      ? (distinct.values().next().value ?? null)
      : null;
  }
  const rows = new Map<string, FieldRow>();
  if (
    found.some((value) => value.length === 0) &&
    found.some((value) => value.length > 0)
  )
    return null;
  for (const table of found)
    for (const supplied of table) {
      const row = comparableRow(definition, supplied);
      const identity = policy.identity?.(key) ?? [];
      const id =
        key === policy.employmentIncomeField
          ? JSON.stringify([
              row.employer?.trim(),
              row.month?.trim(),
              row.code?.trim() ?? '',
              row.sourceLine?.trim() ?? '',
            ])
          : identity.length && identity.every((column) => row[column]?.trim())
            ? JSON.stringify(identity.map((column) => row[column]?.trim()))
            : stable([row]);
      const previous = rows.get(id);
      if (
        previous &&
        Object.keys(row).some(
          (column) =>
            previous[column] && row[column] && previous[column] !== row[column],
        )
      )
        return null;
      rows.set(id, {
        ...previous,
        ...Object.fromEntries(
          Object.entries(row).filter(([, value]) => value !== null),
        ),
      });
    }
  return [...rows.values()];
}
