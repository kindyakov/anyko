import {
  attachmentCategory,
  attachmentCopyKind,
  hasSubmittedAttachments,
  packageAttachment,
} from '@anyko/document-values/attachments';

import {
  type DraftRevisionOrigin,
  obligationEditsSchema,
  usesDraftHistory,
} from '../../modules/facts';
import type { DocumentPackage } from '../../modules/templates';
import { WorkError, type WorkSourceRow } from '../../modules/works';
import { AppError, fieldErrors } from '../../platform/errors';
import type { WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';
import type { Tx } from '../../platform/transactions';
import {
  type FieldDefinition,
  type FieldKey,
  type FieldValue,
  type FieldValues,
  packageValuesSchema,
} from '../../profiles/fields';
import { changeWork } from '../change-work';
import { workCommandPolicy } from '../work-command-guards';
import type { WorkDependencies } from '../work-dependencies';
import type { WorkPackage } from '../work-package';

import { type DraftReviewAccess, requireDraftActor } from './draft-revisions';
import { editDuringAnalysis } from './edit-during-analysis';
import { validateObligationEvidence } from './obligation-evidence';

type EditDeps = Pick<
  WorkDependencies,
  'uow' | 'works' | 'facts' | 'processing' | 'locks' | 'resolvePackage'
>;
type EditRequest = { workId: WorkId; revision: number };
type FieldEdit = { field: FieldKey; value: FieldValue };
function revisionOrigin(
  scope: WorkspaceScope,
  input: EditRequest,
  packageVersion: string,
  authorKind: DraftRevisionOrigin['authorKind'] = 'lawyer',
) {
  return usesDraftHistory(packageVersion)
    ? {
        revisionOrigin: {
          previousRevision: input.revision,
          packageVersion,
          actorId: scope.userId,
          authorKind,
        },
      }
    : {};
}
type FieldChange = {
  field: FieldKey;
  before: FieldValue;
  after: FieldValue;
  revision: number;
};

function parseValues(
  values: unknown,
  fields: readonly FieldDefinition[],
  strictFields = false,
) {
  const parsed = packageValuesSchema(fields, { strictFields }).safeParse(
    values,
  );
  if (!parsed.success)
    throw new AppError('INVALID_WORK_INPUT', 'invalid', {
      fields: fieldErrors(parsed.error.issues, values, ['values']),
    });
  return parsed.data;
}

async function validateSubmittedAttachments(
  deps: EditDeps,
  tx: Tx,
  scope: WorkspaceScope,
  workId: WorkId,
  values: Partial<FieldValues>,
  pack: DocumentPackage,
) {
  const attachments = pack.attachments ?? [];
  const rows = values.submittedAttachments;
  if (!Array.isArray(rows) || !rows.length) return;
  const seen = new Set<string>();
  if (
    !hasSubmittedAttachments(pack.fields) ||
    rows.some(({ documentId, description, category, copyKind }) => {
      if (!documentId || seen.has(documentId)) return true;
      seen.add(documentId);
      const fixed = packageAttachment(documentId, attachments);
      return (
        !description?.trim() ||
        !attachmentCategory(category) ||
        !attachmentCopyKind(copyKind) ||
        (fixed !== undefined &&
          (fixed.description !== description ||
            fixed.category !== category ||
            (fixed.originalOnly && copyKind !== 'paperOriginal')))
      );
    })
  ) {
    throw new WorkError('INVALID_WORK_INPUT');
  }
  const documents = await deps.works
    .in(tx)
    .internal.documents(scope.workspaceId, workId);
  const active = new Set(
    documents.filter(({ deleted }) => !deleted).map(({ id }) => id),
  );
  if (
    [...seen].some(
      (id) => !active.has(id) && !packageAttachment(id, attachments),
    )
  )
    throw new WorkError('NOT_FOUND');
}

function saveWorkEdit(
  deps: EditDeps,
  scope: WorkspaceScope,
  input: EditRequest,
  apply: (tx: Tx, pack: WorkPackage) => Promise<void>,
  validate?: (documents: readonly WorkSourceRow[]) => Promise<void>,
) {
  return changeWork(
    deps,
    scope,
    {
      workId: input.workId,
      expectedRevision: input.revision,
      command: 'edit',
      advance: 'draft',
      event: 'facts.changed',
    },
    async ({ work, documents }) => {
      await validate?.(documents);
      const pack = deps.resolvePackage(work.packageVersion);
      return (tx) =>
        editDuringAnalysis(deps, tx, scope, input, work, () => apply(tx, pack));
    },
  );
}

export const editValues =
  (deps: EditDeps & Pick<WorkDependencies, 'documents'>) =>
  async (
    scope: WorkspaceScope,
    input: EditRequest & { values: unknown; obligations?: unknown },
  ) => {
    scope.require(workCommandPolicy.edit.right);
    const parsed = obligationEditsSchema
      .optional()
      .safeParse(input.obligations);
    if (!parsed.success)
      throw new AppError('INVALID_WORK_INPUT', 'invalid', {
        fields: fieldErrors(parsed.error.issues, input.obligations, [
          'obligations',
        ]),
      });
    const edits = parsed.data;
    const quotes = new Map<string, string>();
    await saveWorkEdit(
      deps,
      scope,
      input,
      async (tx, { description, factPolicy }) => {
        const { fields, version } = description;
        const values = parseValues(
          input.values,
          fields,
          factPolicy?.strictDraftFields?.(version),
        );
        await validateSubmittedAttachments(
          deps,
          tx,
          scope,
          input.workId,
          values,
          description,
        );
        await deps.facts.in(tx).commands.edit(scope, {
          workId: input.workId,
          values,
          fields,
          ...revisionOrigin(scope, input, version),
          ...(edits && {
            obligations: { edits, revision: input.revision + 1, quotes },
          }),
        });
      },
      edits &&
        ((sources) =>
          validateObligationEvidence(
            deps.documents,
            sources,
            scope,
            edits,
            quotes,
          )),
    );
  };

async function saveFieldEdit(
  deps: EditDeps,
  scope: WorkspaceScope,
  input: EditRequest,
  resolve: (tx: Tx, pack: DocumentPackage) => FieldEdit | Promise<FieldEdit>,
  afterEdit?: (tx: Tx, change: FieldChange) => Promise<void>,
  authorKind?: DraftRevisionOrigin['authorKind'],
) {
  scope.require(workCommandPolicy.edit.right);
  const result: { change?: FieldChange } = {};
  await saveWorkEdit(deps, scope, input, async (tx, { description: pack }) => {
    const { fields } = pack;
    const { field, value } = await resolve(tx, pack);
    if (!fields.some(({ key }) => key === field))
      throw new WorkError('INVALID_WORK_INPUT');
    const values = parseValues({ [field]: value }, fields);
    await validateSubmittedAttachments(
      deps,
      tx,
      scope,
      input.workId,
      values,
      pack,
    );
    const { before, after } = await deps.facts.in(tx).commands.edit(scope, {
      workId: input.workId,
      values,
      fields,
      ...revisionOrigin(scope, input, pack.version, authorKind),
    });
    result.change = {
      field,
      before: before[field] ?? null,
      after: after[field] ?? null,
      revision: input.revision + 1,
    };
    await afterEdit?.(tx, result.change);
  });
  if (!result.change) throw new Error('FIELD_CHANGE_MISSING');
  return result.change;
}

export const editWorkField =
  (deps: EditDeps) =>
  (
    scope: WorkspaceScope,
    input: EditRequest & FieldEdit,
    options?: {
      afterEdit?: (tx: Tx, change: FieldChange) => Promise<void>;
      authorKind?: DraftRevisionOrigin['authorKind'];
    },
  ) =>
    saveFieldEdit(
      deps,
      scope,
      input,
      () => input,
      options?.afterEdit,
      options?.authorKind,
    );

export const restoreField =
  (
    deps: EditDeps &
      Pick<WorkDependencies, 'agents'> &
      Pick<DraftReviewAccess, 'actorScope'>,
  ) =>
  async (
    scope: WorkspaceScope,
    input: EditRequest & { runId: string; eventId: string },
  ) => {
    const { workId, runId, eventId } = input;
    await saveFieldEdit(deps, scope, input, async (tx, pack) => {
      if (usesDraftHistory(pack.version))
        await requireDraftActor(deps, scope, 'works.edit', tx);
      const change = await deps.agents.in(tx).internal.history.fieldChange({
        workspaceId: scope.workspaceId,
        workId,
        runId,
        eventId,
      });
      if (!change) throw new WorkError('NOT_FOUND');
      if (
        usesDraftHistory(pack.version) &&
        !(await deps.facts.in(tx).revisions.recorded(
          {
            workspaceId: scope.workspaceId,
            workId,
            packageVersion: pack.version,
          },
          change.revision,
        ))
      )
        throw new WorkError('NOT_FOUND');
      return { field: change.field, value: change.before };
    });
  };
