import { isDeepStrictEqual } from 'node:util';

import type {
  DocumentAgents,
  ObservedMaterialFinding,
} from '../../modules/agents';
import {
  excludedObligationRows,
  withObligationRows,
  type WorkFacts,
} from '../../modules/facts';
import type { AgentWait, WorkAttempt } from '../../modules/processing';
import { WorkError, type WorkSummary } from '../../modules/works';
import type { Tx } from '../../platform/transactions';
import type { AgentDraftTarget } from '../../profiles/agent-draft-target';
import { modelFields } from '../../profiles/agent-policy';
import { callModel } from '../work-analysis/model-call';
import type { WorkDependencies } from '../work-dependencies';
import {
  analysisContextRevision,
  isAgentResumeCurrent,
} from '../work-execution/run-state';
import { saveChecklistFindingsAfterRun } from '../work-execution/save-checklist-findings';
import type { WorkPackage } from '../work-package';

import {
  type DraftModelAnswer,
  type DraftOperationsCheckpoint,
  readDraftOperationsCheckpoint,
} from './checkpoint';
import { trackDraftEvidence } from './evidence';
import { createDraftExecution } from './operations';
import { createDraftSourceCoverage } from './source-coverage';

type ModelInput = Parameters<DocumentAgents['chat']>[0];
type DraftInput = Pick<
  ModelInput,
  | 'sourceReader'
  | 'messages'
  | 'userText'
  | 'listSourceImages'
  | 'readSource'
  | 'previousContext'
> & {
  documents: { id: string; filename: string; revision: number }[];
};

export async function runWorkAgentDraft(
  deps: WorkDependencies,
  input: DraftInput & {
    attempt: WorkAttempt;
    pack: WorkPackage;
    work: WorkSummary;
    facts: WorkFacts;
    sessionId: string;
    sessionRevision: number;
    actorId: string;
    config: Awaited<
      ReturnType<WorkDependencies['connections']['internal']['connection']>
    >;
    signal: AbortSignal;
    editTarget?: AgentDraftTarget;
    unreadable?: readonly string[];
    assertCurrent(): Promise<void>;
    authorize(tx: Tx): Promise<unknown>;
    afterPublication?(
      tx: Tx,
      answer: DraftModelAnswer,
      outcomes: DraftOperationsCheckpoint['outcomes'],
    ): Promise<void>;
  },
) {
  const { attempt, config, pack, work } = input;
  const { run } = attempt;
  const stage =
    run.kind === 'chat' ? ('chat' as const) : ('reconciliation' as const);
  const policy = pack.analysis.policy;
  const manualFields = policy.chatManualFields?.(work.packageVersion);
  const fields = modelFields(pack.analysis.fields, policy.modelFields).filter(
    ({ key }) => !manualFields?.includes(key),
  );
  const rowAddresses = (facts: WorkFacts) => {
    const obligations = withObligationRows(
      facts,
      pack.description.fields,
    ).obligations;
    return Object.fromEntries(
      Object.entries(obligations ?? {}).map(([field, state]) => [
        field,
        state?.rows.map(({ id }) => id) ?? [],
      ]),
    );
  };
  const initialRows = rowAddresses(input.facts);
  const target = input.editTarget;
  if (target) {
    const field = fields.find(({ key }) => key === target.field);
    if (
      !field ||
      (target.rowId && !initialRows[field.key]?.includes(target.rowId)) ||
      (!target.rowId && field.kind !== 'text') ||
      (target.column && !field.columns.some(({ key }) => key === target.column))
    )
      throw new WorkError('INVALID_WORK_INPUT');
  }
  const stored = await readDraftOperationsCheckpoint(attempt);
  const resume = run.agentControl?.resume;
  const review = run.agentControl?.review;
  const basis = {
    sessionId: input.sessionId,
    sessionRevision: input.sessionRevision,
    settingsRevision: config.revision,
    sources: input.documents
      .map(({ id, revision }) => ({ id, revision }))
      .sort((left, right) => left.id.localeCompare(right.id)),
  };
  if (!isAgentResumeCurrent(run, work))
    throw new WorkError('REVISION_CONFLICT');
  const reviewChanged = Boolean(
    review && stored?.reviewVersion !== review.version,
  );
  const checkpointCurrent =
    stored &&
    !reviewChanged &&
    (stored.baseInputRevision === undefined || run.kind !== 'analysis'
      ? stored.baseRevision === work.revision
      : stored.baseRevision - stored.baseInputRevision ===
        analysisContextRevision(work)) &&
    stored.packageVersion === work.packageVersion &&
    isDeepStrictEqual(stored.basis, basis);
  if (
    stored &&
    !checkpointCurrent &&
    ((!resume && !reviewChanged) ||
      stored.packageVersion !== work.packageVersion)
  )
    throw new WorkError('REVISION_CONFLICT');
  const saved = checkpointCurrent
    ? {
        ...stored,
        baseRevision: work.revision,
        baseInputRevision: work.inputRevision,
      }
    : null;
  const waiting = run.agentControl?.wait;
  const orderRef = {
    workspaceId: run.workspaceId,
    workId: run.workId,
    runId: run.id,
  };
  const continuationAnswer = resume?.answerEventId
    ? await deps.agents.internal.history.lawyerAnswer(
        { ...orderRef, sessionId: input.sessionId },
        resume.answerEventId,
      )
    : null;
  if (resume?.answerEventId && !continuationAnswer)
    throw new WorkError('REVISION_CONFLICT');
  const clarifications = review
    ? ((
        await deps.agents.internal.history.clarifications(
          { workspaceId: run.workspaceId, workId: run.workId },
          [run.id],
          review.version,
        )
      ).get(run.id) ?? [])
    : [];
  const beforeReview =
    review?.previousRevision === undefined
      ? undefined
      : await deps.facts.revisions.valuesAt(
          {
            workspaceId: run.workspaceId,
            workId: run.workId,
            packageVersion: work.packageVersion,
          },
          review.previousRevision,
        );
  const reviewChanges = beforeReview
    ? pack.description.fields.flatMap(({ key }) => {
        const before = beforeReview[key] ?? null;
        const after = input.facts.values[key] ?? null;
        return isDeepStrictEqual(before, after)
          ? []
          : [{ field: key, before, after }];
      })
    : [];
  const previousProposals =
    reviewChanged && stored && isDeepStrictEqual(stored.basis, basis)
      ? [...new Set(stored.outcomes.flatMap(({ fields }) => fields ?? []))].map(
          (field) => ({ field, value: stored.work.values[field] ?? null }),
        )
      : [];
  const materialChanges = run.agentControl?.materialChanges;
  const interactionId = saved?.interactionId ?? deps.newId();
  const evidence = trackDraftEvidence(
    input.sourceReader,
    input.documents,
    saved?.visualReads,
  );
  const allowedSources = new Set(input.documents.map(({ id }) => id));
  const visible = (facts: WorkFacts) => ({
    ...facts,
    candidates: facts.candidates.filter(({ evidence }) =>
      evidence.every(({ documentId }) => allowedSources.has(documentId)),
    ),
  });
  const reports: ObservedMaterialFinding[] = [];
  const assertCurrent = async () => {
    await input.assertCurrent();
    const [links, session] = await Promise.all([
      deps.works.internal.documents(run.workspaceId, run.workId),
      deps.agents.internal.get(run.workspaceId, run.workId),
    ]);
    if (
      session?.id !== basis.sessionId ||
      session.revision !== basis.sessionRevision
    )
      throw new WorkError('REVISION_CONFLICT');
    if (
      input.documents.some(
        ({ id, revision }) =>
          !links.some(
            (link) =>
              link.id === id && !link.deleted && link.ocrRevision === revision,
          ),
      )
    )
      throw new WorkError('REVISION_CONFLICT');
  };
  const sourceCoverage =
    input.sourceReader && run.kind === 'analysis'
      ? await createDraftSourceCoverage(deps, { ...input, assertCurrent })
      : undefined;
  const execution = createDraftExecution(
    deps,
    {
      ...input,
      fields,
      assertCurrent,
      readableFields: pack.description.fields,
      rules: pack.authoring?.evidence ?? [],
      userText: run.kind === 'chat' ? input.userText : undefined,
      verifyEvidence: (ref, requisite) =>
        evidence.verifyEvidence(ref, requisite),
      visualReads: evidence.visualReads,
    },
    saved ?? {
      version: 1,
      baseRevision: work.revision,
      ...(review && { reviewVersion: review.version }),
      baseInputRevision: work.inputRevision,
      packageVersion: work.packageVersion,
      basis,
      interactionId,
      work: input.facts,
      response: null,
      operations: [],
      outcomes: [],
    },
  );
  if (saved) {
    await assertCurrent();
    await execution.applyPending();
  }
  const history = deps.agents.internal.history.record({
    workspaceId: run.workspaceId,
    workId: run.workId,
    runId: run.id,
    sessionId: input.sessionId,
  });
  const interaction = { interactionId, stage };
  const recovered = saved && !saved.response ? execution.recovered() : [];
  const draftFacts = saved ? await execution.currentFacts() : input.facts;
  const rows = saved ? rowAddresses(draftFacts) : initialRows;
  const response: DraftModelAnswer & { wait?: AgentWait } =
    saved?.response ??
    (await callModel({
      logger: deps.logger,
      callId: interactionId,
      runId: run.id,
      correlationId: run.correlationId,
      stage,
      provider: config.connection.id,
      model: config.extractionModel,
      execute: () =>
        deps.agents.model.chat({
          ...input,
          assertCurrent,
          facts: visible(draftFacts),
          ...(evidence.reader && { sourceReader: evidence.reader }),
          trace: { correlationId: run.correlationId, jobId: run.id, stage },
          observe: history.observe({
            ...interaction,
            provider: config.connection.id,
            model: config.extractionModel,
          }),
          traceTool: (event) => history.tool({ ...interaction, ...event }),
          modelId: config.extractionModel,
          connection: config.connection,
          fields: [...pack.description.fields],
          policy: pack.analysis.policy,
          mode: 'edit',
          draftOperations: {
            mode: run.kind === 'chat' ? 'edit' : 'fill',
            ...(sourceCoverage && { sourceCoverage }),
            ...(review && {
              review: {
                messages: clarifications,
                changes: reviewChanges,
                ...(previousProposals.length && { previousProposals }),
              },
            }),
            ...(materialChanges && {
              materialChanges,
              readExcludedObligations: async (
                field: 'debts' | 'businessDebts',
              ) =>
                excludedObligationRows(
                  await execution.currentFacts(),
                  field,
                ).flatMap(({ documentIds, ...row }) =>
                  documentIds.every((documentId) =>
                    allowedSources.has(documentId),
                  )
                    ? [row]
                    : [],
                ),
            }),
            ...(input.editTarget && { target: input.editTarget }),
            ...(pack.materialChecklist && {
              materialTypes: pack.materialChecklist.types,
              foundMaterial: (report) => {
                reports.push(report);
              },
            }),
            rows,
            ...(waiting &&
              continuationAnswer && {
                continuation: { ...waiting, answer: continuationAnswer },
              }),
            ...(recovered.length > 0 && { recovered }),
            ...(input.unreadable?.length && {
              unreadable: input.unreadable,
            }),
            accept: (calls) => execution.accept(calls),
            outcome: execution.outcome,
          },
          currentFacts: async () => visible(await execution.currentFacts()),
          appliedFields: [],
          ...(manualFields?.length && { manualFields }),
          writeField: () => Promise.resolve({ errorCode: 'FORBIDDEN' }),
        }),
    }));
  if (response.wait) {
    await execution.pause(response.wait, response.usage);
    return;
  }
  await execution.publish(response);
  if (reports.length)
    saveChecklistFindingsAfterRun(deps, run, async () => {
      const links = await deps.works.internal.documents(
        run.workspaceId,
        run.workId,
      );
      return reports.flatMap((finding) => {
        const source = input.documents.find(
          ({ id }) => id === finding.documentId,
        );
        const link = links.find(
          (item) =>
            item.id === finding.documentId &&
            !item.deleted &&
            item.ocrRevision === source?.revision,
        );
        return source && link
          ? [
              {
                ...finding,
                ocrRevision: source.revision,
                uploadGroupId: link.uploadGroupId ?? null,
              },
            ]
          : [];
      });
    });
}
