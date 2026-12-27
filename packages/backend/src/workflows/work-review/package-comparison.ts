import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import {
  hasSubmittedAttachments,
  submittedAttachmentRows,
} from '@anyko/document-values/attachments';

import { transferDraft, type WorkFacts } from '../../modules/facts';
import type { DocumentPackage } from '../../modules/templates';
import {
  WorkError,
  type WorkSourceRow,
  type WorkSummary,
} from '../../modules/works';
import type { Clock } from '../../platform/clock';
import type { WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';
import type { WorkDependencies } from '../work-dependencies';
import { readFillingDates } from '../work-generation/filling-dates';
import { requireCleanSources, requireWork, workLockKey } from '../work-guards';
import { packageUpgradeTargets, type WorkPackage } from '../work-package';

import { type DraftReviewAccess, requireDraftActor } from './draft-revisions';

export type PackageComparisonDeps = Pick<
  WorkDependencies,
  'resolvePackage' | 'works' | 'locks' | 'facts' | 'generation'
> &
  Pick<DraftReviewAccess, 'actorScope'> & {
    availablePackages: () => DocumentPackage[];
    clock: Clock;
  };

function paired<Item>(
  before: readonly Item[],
  after: readonly Item[],
  key: (item: Item) => string,
) {
  const earlier = new Map(before.map((item) => [key(item), item]));
  const later = new Map(after.map((item) => [key(item), item]));
  return [...new Set([...earlier.keys(), ...later.keys()])].map((id) => ({
    id,
    before: earlier.get(id),
    after: later.get(id),
  }));
}

function changeType(before: unknown, after: unknown) {
  if (before === undefined) return 'added' as const;
  if (after === undefined) return 'removed' as const;
  return 'changed' as const;
}

function formLabel(form: DocumentPackage['documents'][number] | undefined) {
  return form ? { version: form.version, title: form.title } : null;
}

function roleLabel(field: DocumentPackage['fields'][number] | undefined) {
  return field ? { label: field.label, role: field.role ?? null } : null;
}

function requirementDiff(from: WorkPackage, to: WorkPackage) {
  const requirements = (pack: WorkPackage) => [
    ...pack.description.documents.flatMap(({ id, version, title }) =>
      (pack.publication?.requirements[version] ?? []).map((rule) => ({
        key: `source:${id}:${rule.key}`,
        label: `${title} — ${rule.label} (${rule.applicability === 'usual' ? 'обычно нужен' : 'по ситуации'})`,
        rule,
        field: null,
      })),
    ),
    ...(pack.publication?.authoring?.evidence ?? []).map((rule) => ({
      key: `evidence:${rule.field}:${rule.columns?.join('.') ?? ''}`,
      label: `${pack.description.fields.find(({ key }) => key === rule.field)?.label ?? rule.field} — ${rule.source}${rule.repeatRead ? ' (нужна повторная сверка)' : ''}`,
      rule,
      field: rule.field,
    })),
  ];
  const changedEvidence = new Set<string>();
  const entries = paired(
    requirements(from),
    requirements(to),
    ({ key }) => key,
  ).flatMap(({ id, before, after }) => {
    if (isDeepStrictEqual(before?.rule, after?.rule)) return [];
    if (after?.field) changedEvidence.add(after.field);
    return [
      {
        key: id,
        change: changeType(before, after),
        before: before?.label ?? null,
        after: after?.label ?? null,
      },
    ];
  });
  return { entries, changedEvidence };
}

async function makeComparison(
  deps: PackageComparisonDeps,
  scope: WorkspaceScope,
  workId: WorkId,
  work: WorkSummary,
  from: WorkPackage,
  to: WorkPackage,
  current: WorkFacts,
  sources: readonly WorkSourceRow[],
) {
  const keep = new Set<string>();
  const roles = paired(
    from.description.fields,
    to.description.fields,
    ({ key }) => key,
  ).map(({ id, before, after }) => {
    const compatible = before && after && to.upgrade?.compatible(before, after);
    if (compatible) keep.add(id);
    return {
      key: id,
      transfer: compatible
        ? ('keep' as const)
        : before
          ? ('review' as const)
          : ('new' as const),
      before: roleLabel(before),
      after: roleLabel(after),
      hasDecision: current.values[id] != null || current.manual.includes(id),
    };
  });
  const { entries: requirements, changedEvidence } = requirementDiff(from, to);
  const next = transferDraft(
    current,
    to.description.fields,
    keep,
    changedEvidence,
  );
  const forms = paired(
    from.description.documents,
    to.description.documents,
    ({ id }) => id,
  );
  const dates = (pack: WorkPackage) =>
    readFillingDates(deps.generation.internal, deps.clock, {
      workspaceId: scope.workspaceId,
      workId,
      useDefaultDocumentDate: Boolean(pack.description.defaultDocumentDate),
      fixedDate: work.defaultDocumentDate,
    });
  const [beforeDates, afterDates] = await Promise.all([dates(from), dates(to)]);
  const sourceIds = new Set(
    sources.filter(({ deleted }) => !deleted).map(({ id }) => id),
  );
  const render = (
    pack: WorkPackage,
    facts: WorkFacts,
    context: Awaited<ReturnType<typeof dates>>,
  ) => {
    const values = { ...facts.values };
    if (hasSubmittedAttachments(pack.description.fields))
      values.submittedAttachments = submittedAttachmentRows(
        values.submittedAttachments,
        sourceIds,
        pack.description.attachments,
      );
    return {
      package: pack.description,
      values,
      context,
      needsReview: facts.needsReview ?? [],
    };
  };
  const beforeRender = render(from, current, beforeDates);
  const afterRender = render(to, next, afterDates);
  function filled(
    pack: WorkPackage,
    form: DocumentPackage['documents'][number] | undefined,
    facts: WorkFacts,
    context: Awaited<ReturnType<typeof dates>>,
  ) {
    return form
      ? {
          version: form.version,
          values: pack.templateData(facts.values, form, {
            ...context,
            needsReview: facts.needsReview,
          }),
        }
      : null;
  }
  const preview = {
    fromVersion: from.description.version,
    toVersion: to.description.version,
    revision: work.revision,
    forms: forms.flatMap(({ id, before, after }) =>
      isDeepStrictEqual(before, after)
        ? []
        : [
            {
              id,
              change: changeType(before, after),
              before: formLabel(before),
              after: formLabel(after),
            },
          ],
    ),
    roles,
    requirements,
    renderings: { before: beforeRender, after: afterRender },
    result: forms.map(({ id, before, after }) => ({
      id,
      title: after?.title ?? before?.title ?? id,
      before: filled(
        from,
        before,
        { ...current, values: beforeRender.values },
        beforeDates,
      ),
      after: filled(
        to,
        after,
        { ...next, values: afterRender.values },
        afterDates,
      ),
    })),
  };
  const comparison = createHash('sha256')
    .update(
      JSON.stringify([
        scope.workspaceId,
        workId,
        work.inputRevision,
        sources.map(({ id, ocrRevision }) => [id, ocrRevision]).sort(),
        preview,
        current,
        next,
        beforeDates,
        afterDates,
      ]),
    )
    .digest('hex');
  return { preview: { ...preview, comparison }, next };
}

export async function planPackageChange(
  deps: PackageComparisonDeps,
  scope: WorkspaceScope,
  workId: WorkId,
  work: WorkSummary,
  targetVersion: string,
  sources: readonly WorkSourceRow[],
) {
  const from = deps.resolvePackage(work.packageVersion);
  if (
    !packageUpgradeTargets(
      from.description,
      deps.availablePackages(),
      deps.resolvePackage,
    ).some(({ version }) => version === targetVersion)
  )
    throw new WorkError('INVALID_WORK_INPUT');
  const to = deps.resolvePackage(targetVersion);

  const current = await deps.facts.queries.get(
    scope,
    workId,
    from.description.fields,
  );
  return makeComparison(deps, scope, workId, work, from, to, current, sources);
}

export const comparePackage =
  (deps: PackageComparisonDeps) =>
  async (
    scope: WorkspaceScope,
    input: { workId: WorkId; targetVersion: string },
  ) => {
    const { workId, targetVersion } = input;
    await requireDraftActor(deps, scope, 'works.read');
    return deps.locks.run(workLockKey(scope.workspaceId, workId), async () => {
      const work = await requireWork(deps.works.queries, scope, workId);
      const sources = await requireCleanSources(
        deps.works.queries,
        scope,
        workId,
      );
      const { preview } = await planPackageChange(
        deps,
        scope,
        workId,
        work,
        targetVersion,
        sources,
      );
      await requireDraftActor(deps, scope, 'works.read');
      return preview;
    });
  };
