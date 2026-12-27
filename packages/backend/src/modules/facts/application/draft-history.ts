import { isDeepStrictEqual } from 'node:util';

import type { FactsStore } from '..';
import type { FactPolicy } from '../../../profiles/fact-policy';
import type { FieldDefinition } from '../../../profiles/fields';
import { withObligationRows } from '../domain/obligation-draft';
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
    (origin.restoredFrom !== undefined || !isDeepStrictEqual(before, after))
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
    const beforeEvidence = oldSources
      .filter((candidate) => candidate.field === field)
      .flatMap(({ evidence }) => evidence);
    const afterEvidence = newSources
      .filter((candidate) => candidate.field === field)
      .flatMap(({ evidence }) => evidence);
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
) {
  const revisions = draftRevisionStore(store);
  const [comparison, pageOfRevisions, raw] = await Promise.all([
    revisions.comparison(ref),
    revisions.list(ref, page, pageSize),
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
    items: pageOfRevisions.items.map((revision) => ({
      revision: revision.revision,
      previousRevision: revision.previousRevision,
      createdAt: revision.createdAt,
      actorId: revision.actorId,
      authorKind: revision.authorKind,
      restoredFrom: revision.restoredFrom ?? null,
      changes: changesBetween(
        view(revision.before),
        view(revision.after),
        fields,
        policy,
      ),
    })),
  };
}
