import { isDeepStrictEqual } from 'node:util';

import type { FactsStore } from '..';
import type { FactPolicy } from '../../../profiles/fact-policy';
import type { FieldDefinition } from '../../../profiles/fields';
import { withObligationRows } from '../domain/obligation-draft';
import { obligationFieldEvidence } from '../domain/obligation-evidence';
import {
  emptyFacts,
  markSelectedCandidates,
  packageFacts,
} from '../domain/values';
import type { DraftHistoryRef, DraftRevisionOrigin } from '../revisions';
import type { WorkFacts } from '../schemas';

export function draftRevisionStore(store: FactsStore) {
  if (!store.revisions) throw new Error('DRAFT_REVISION_STORE_UNAVAILABLE');
  return store.revisions;
}

export function atPublishedObligationRevision(
  before: WorkFacts,
  after: WorkFacts,
  revision: number,
): WorkFacts {
  if (!after.obligations) return after;
  const obligations = { ...after.obligations };
  for (const field of ['debts', 'businessDebts'] as const) {
    const collection = obligations[field];
    if (!collection) continue;
    const savedLength = before.obligations?.[field]?.history.length ?? 0;
    obligations[field] = {
      ...collection,
      history: collection.history.map((entry, index) =>
        index < savedLength ? entry : { ...entry, revision },
      ),
    };
  }
  return { ...after, obligations };
}

export async function saveDraftRevision(
  store: Pick<FactsStore, 'save' | 'revisions'>,
  ref: Omit<DraftHistoryRef, 'packageVersion'>,
  before: WorkFacts,
  after: WorkFacts,
  origin?: DraftRevisionOrigin,
) {
  await store.save(ref.workspaceId, ref.workId, after);
  if (
    origin &&
    (origin.restoredFrom !== undefined ||
      origin.previousPackageVersion !== undefined ||
      !isDeepStrictEqual(before, after))
  ) {
    if (!store.revisions) throw new Error('DRAFT_REVISION_STORE_UNAVAILABLE');
    await store.revisions.record(
      { ...ref, packageVersion: origin.packageVersion },
      origin,
      before,
      after,
    );
  }
}

function decisions(facts: WorkFacts, field: string) {
  const obligation =
    field === 'debts' || field === 'businessDebts'
      ? facts.obligations?.[field]
      : undefined;
  return {
    manual: facts.manual.includes(field),
    confirmed: facts.confirmed.includes(field),
    needsReview: facts.needsReview?.includes(field) ?? false,
    obligation,
    openQuestions:
      facts.questions?.filter(
        ({ field: key, resolved }) => key === field && !resolved,
      ) ?? [],
  };
}

function changesBetween(
  before: WorkFacts,
  after: WorkFacts,
  fields: readonly FieldDefinition[],
  policy: FactPolicy | undefined,
) {
  const sources = (facts: WorkFacts) =>
    markSelectedCandidates(facts, fields, policy).filter(
      ({ selected }) => selected,
    );
  const oldSources = sources(before);
  const newSources = sources(after);
  return fields.flatMap(({ key: field }) => {
    const oldValue = before.values[field] ?? null;
    const newValue = after.values[field] ?? null;
    const beforeEvidence = [
      ...oldSources
        .filter((candidate) => candidate.field === field)
        .flatMap(({ evidence }) => evidence),
      ...obligationFieldEvidence(before, field),
    ];
    const afterEvidence = [
      ...newSources
        .filter((candidate) => candidate.field === field)
        .flatMap(({ evidence }) => evidence),
      ...obligationFieldEvidence(after, field),
    ];
    const previous = decisions(before, field);
    const current = decisions(after, field);
    if (
      isDeepStrictEqual(oldValue, newValue) &&
      isDeepStrictEqual(beforeEvidence, afterEvidence) &&
      isDeepStrictEqual(previous, current)
    )
      return [];
    return [
      {
        field,
        before: oldValue,
        after: newValue,
        beforeEvidence,
        afterEvidence,
        beforeQuestions: previous.openQuestions.length,
        afterQuestions: current.openQuestions.length,
      },
    ];
  });
}

export async function readDraftHistory(
  store: FactsStore,
  ref: DraftHistoryRef,
  fields: readonly FieldDefinition[],
  policy: FactPolicy | undefined,
  page: number,
  pageSize: number,
  versionFields: (version: string) => readonly FieldDefinition[],
) {
  const revisions = draftRevisionStore(store);
  const { workspaceId, workId } = ref;
  const [comparison, pageOfRevisions, raw] = await Promise.all([
    revisions.comparison(ref),
    revisions.list({ workspaceId, workId }, page, pageSize),
    store.get(ref.workspaceId, ref.workId),
  ]);
  const view = (facts: WorkFacts) =>
    withObligationRows(packageFacts(facts, fields), fields);
  const current = view(raw);
  return {
    baselineRevision: comparison?.revision ?? null,
    changes: changesBetween(
      view(comparison?.facts ?? emptyFacts(fields)),
      current,
      fields,
      policy,
    ),
    total: pageOfRevisions.total,
    items: pageOfRevisions.items.map((revision) => {
      const earlier = versionFields(
        revision.previousPackageVersion ?? revision.packageVersion,
      );
      const later = versionFields(revision.packageVersion);
      const revisionFields = [
        ...new Map(
          [...earlier, ...later].map((field) => [field.key, field]),
        ).values(),
      ];
      return {
        revision: revision.revision,
        previousRevision: revision.previousRevision,
        createdAt: revision.createdAt,
        actorId: revision.actorId,
        authorKind: revision.authorKind,
        restoredFrom: revision.restoredFrom ?? null,
        packageVersion: revision.packageVersion,
        previousPackageVersion: revision.previousPackageVersion ?? null,
        changes: changesBetween(
          withObligationRows(packageFacts(revision.before, earlier), earlier),
          withObligationRows(packageFacts(revision.after, later), later),
          revisionFields,
          policy,
        ),
      };
    }),
  };
}
