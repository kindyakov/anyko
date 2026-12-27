import { hasSubmittedAttachments } from '@anyko/document-values/attachments';
import { LlmError } from '@anyko/llm';
import { diagnoseFailure } from '@anyko/logger';

import {
  type AgentSessionContext,
  type DocumentAgents,
  type FieldDefinition,
  type MaterialType,
} from '../../modules/agents';
import {
  candidatesForContext,
  projectRunFacts,
  selectPackageCandidates,
  usesDraftHistory,
  type WorkFacts,
} from '../../modules/facts';
import { stepOutputSchema, type WorkAttempt } from '../../modules/processing';
import type { WorkSummary } from '../../modules/works';
import { isAppError } from '../../platform/errors';
import type { AgentPolicy, FactSourceText } from '../../profiles/agent-policy';
import { missingFieldReasonLabels } from '../../profiles/analysis-discrepancy';
import type { AnalysisPlan } from '../../profiles/analysis-plan';
import type { FactPolicy } from '../../profiles/fact-policy';
import type { FieldKey } from '../../profiles/fields';
import type { WorkDependencies } from '../work-dependencies';
import { logWorkFailure } from '../work-execution/failure';
import { analysisContextRevision } from '../work-execution/run-state';
import { guardWorkRevision, workLockKey } from '../work-guards';

import { attachmentAnalysis } from './attachment-analysis';
import { passportSourceIds } from './identity-sources';
import { locateEvidence } from './locate-evidence';
import { bindMaterialFindings, type FindingSource } from './material-findings';
import { addUsage, callModel } from './model-call';
import { runFilledFieldReview } from './review-filled-fields';
import { digest } from './revision';
import { runStepwiseAnalysis } from './stepwise-analysis';

export interface ContinuationSource extends FindingSource {
  text: string;
  visuals: { path: string; description: string }[];
  filename: string;
  digest: string;
  materialRaster?: boolean;
}

/** One entry point for continuing a logical work session; transport never owns its context. */
export function createWorkContinuation(deps: WorkDependencies) {
  return async (input: {
    attempt: WorkAttempt;
    deadline: number;
    settingsRevision: number | null;
    analysisRevision: string;
    policy: AgentPolicy;
    factPolicy?: FactPolicy | undefined;
    readConnection(): ReturnType<
      WorkDependencies['connections']['internal']['connection']
    >;
    pilotPlan?: AnalysisPlan;
    materialTypes?: readonly MaterialType[];
    fields: FieldDefinition[];
    packageFields: readonly FieldDefinition[];
    excludedFields?: ReadonlySet<FieldKey> | undefined;
    candidates: WorkFacts['candidates'];
    sources: ContinuationSource[];
    unreadableSources?: { filename: string; errorCode: string }[];
    sourceTexts: readonly FactSourceText[];
    localSourceTexts: readonly (FactSourceText & { revision: number })[];
    failures: number;
    completed: number;
    signal: AbortSignal;
    current(): Promise<WorkSummary>;
  }) => {
    const { attempt: workAttempt, settingsRevision } = input;
    const { run } = workAttempt;
    const sourceTexts = async (
      works: Pick<WorkDependencies['works']['internal'], 'documents'>,
    ) => {
      if (!input.localSourceTexts.length) return input.sourceTexts;
      const links = await works.documents(run.workspaceId, run.workId);
      return [
        ...input.sourceTexts,
        ...input.localSourceTexts.filter(({ documentId, revision }) =>
          links.some(
            ({ id, deleted, ocrRevision }) =>
              id === documentId && !deleted && ocrRevision === revision,
          ),
        ),
      ];
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      const snapshot = await deps.locks.run(
        workLockKey(run.workspaceId, run.workId),
        async (signal) => {
          const work = await input.current();
          const threadId = deps.newId();
          return workAttempt.write(async (tx) => {
            await guardWorkRevision(
              deps.works.in(tx).internal,
              run,
              work.revision,
              signal,
            );
            const facts = await deps.facts
              .in(tx)
              .queries.forAnalysis(run, input.packageFields);
            const session = await deps.agents
              .in(tx)
              .internal.ensure(run.workspaceId, run.workId);
            await deps.processing
              .in(tx)
              .internal.thread(run.workspaceId, run.workId, threadId);
            const texts = await sourceTexts(deps.works.in(tx).internal);
            return { work, facts, session, threadId, sourceTexts: texts };
          }, signal);
        },
        input.signal,
      );
      const found = candidatesForContext(
        selectPackageCandidates(input.candidates, input.fields),
        selectPackageCandidates(snapshot.facts.candidates, input.fields),
        run.documentIds,
        input.sources.map(({ id }) => id),
      );
      const submitted = hasSubmittedAttachments(input.fields);
      const candidates = submitted ? attachmentAnalysis(found) : found;
      const passportIds = passportSourceIds(
        input.sources,
        input.factPolicy?.passportCitation,
      );
      const normalizeContext = (proposals: WorkFacts['candidates']) => {
        const located = locateEvidence(proposals, input.sources);
        return submitted ? attachmentAnalysis(located, candidates) : located;
      };
      const projectFacts = (contextCandidates: WorkFacts['candidates']) =>
        projectRunFacts(snapshot.facts, {
          candidates,
          contextCandidates,
          fields: input.fields,
          packageFields: input.packageFields,
          factPolicy: input.factPolicy,
          excludedFields: input.excludedFields,
          confirmed: snapshot.work.confirmedRevision === snapshot.work.revision,
          preserveExisting: true,
          passportIds,
          sourceTexts: snapshot.sourceTexts,
        });
      const assertCurrent = async () => {
        input.signal.throwIfAborted();
        await input.readConnection();
        if (
          analysisContextRevision(await input.current()) !==
          analysisContextRevision(snapshot.work)
        )
          throw new Error('CONTEXT_REVISION_CHANGED');
      };
      const readSource = async (
        documentId: string,
        imagePath: string | null,
      ) => {
        await assertCurrent();
        const source = input.sources.find((source) => source.id === documentId);
        const text =
          imagePath === null
            ? source?.text
            : source?.visuals.find((visual) => visual.path === imagePath)
                ?.description;
        if (text === undefined) throw new Error('SOURCE_NOT_ALLOWED');
        return text;
      };
      let output:
        | (Awaited<ReturnType<typeof deps.agents.model.reconcile>> & {
            pilot?: Awaited<ReturnType<typeof runStepwiseAnalysis>>;
          })
        | undefined;
      const historyRef = {
        workspaceId: run.workspaceId,
        workId: run.workId,
        runId: run.id,
        sessionId: snapshot.session.id,
      };
      const interaction = {
        interactionId: snapshot.threadId,
        stage: 'reconciliation' as const,
      };
      const history = deps.agents.internal.history.record(historyRef);
      let reconciliationError: string | undefined;
      let reconciliationCause: unknown;
      try {
        if (!input.sources.length) throw new Error('NO_READABLE_SOURCES');
        await workAttempt.step({
          stage: 'reconciliation',
          status: 'running',
        });
        await deps.works.internal.event(
          run.workspaceId,
          run.workId,
          'processing.changed',
        );
        const config = await input.readConnection();
        const modelInput: Parameters<DocumentAgents['reconcile']>[0] = {
          trace: {
            correlationId: run.correlationId,
            jobId: run.id,
            stage: 'reconciliation',
          },
          traceTool: (event) => history.tool({ ...interaction, ...event }),
          observe: history.observe({
            ...interaction,
            provider: config.connection.id,
            model: config.extractionModel,
          }),
          sessionId: snapshot.session.id,
          threadId: snapshot.threadId,
          resource: `${run.workspaceId}:${run.workId}`,
          modelId: config.extractionModel,
          connection: config.connection,
          fields: input.fields,
          policy: input.policy,
          workRevision: snapshot.work.revision,
          previousContext: snapshot.session.context,
          facts: snapshot.facts,
          candidates,
          ...(input.materialTypes?.length && {
            materialTypes: input.materialTypes,
          }),
          documents: input.sources.map(
            ({
              id,
              filename,
              digest,
              visuals,
              materialLocations,
              materialRaster,
            }) => ({
              id,
              filename,
              digest,
              images: visuals.map((v) => v.path),
              ...(materialLocations && { materialLocations }),
              ...(materialRaster && { materialRaster }),
            }),
          ),
          signal: input.signal,
          assertCurrent,
          readSource,
        };
        output = await callModel({
          logger: deps.logger,
          callId: snapshot.threadId,
          runId: run.id,
          correlationId: run.correlationId,
          stage: 'reconciliation',
          provider: config.connection.id,
          model: config.extractionModel,
          async execute() {
            if (!input.pilotPlan)
              return deps.agents.model.reconcile(modelInput);
            const model = deps.agents.model.runAnalysisStep;
            if (!model) throw new Error('STEPWISE_AGENT_UNAVAILABLE');
            const plan = input.pilotPlan;
            const pilot = await runStepwiseAnalysis({
              plan,
              factPolicy: input.factPolicy,
              attempt: workAttempt,
              fingerprint: digest([
                input.analysisRevision,
                settingsRevision,
                run.inputRevision,
                snapshot.session.revision,
                analysisContextRevision(snapshot.work),
                input.sources.map((source) => [
                  source.id,
                  source.ocrRevision,
                  source.digest,
                  source.visuals,
                ]),
              ]),
              model,
              projectFacts: (draft) =>
                projectFacts(normalizeContext(draft)).next,
              writeCheckpoint: (candidates, checkpoint) =>
                deps.locks.run(
                  workLockKey(run.workspaceId, run.workId),
                  async (signal) => {
                    await assertCurrent();
                    const work = await input.current();
                    if (
                      analysisContextRevision(work) !==
                      analysisContextRevision(snapshot.work)
                    )
                      throw new Error('CONTEXT_REVISION_CHANGED');
                    await workAttempt.write(async (tx, write) => {
                      await guardWorkRevision(
                        deps.works.in(tx).internal,
                        run,
                        work.revision,
                        signal,
                      );
                      await write.step({
                        stage: 'reconciliation',
                        status: 'running',
                        output: stepOutputSchema.parse({
                          version: 1,
                          sourceDigest: plan.revision,
                          visuals: [],
                          candidates,
                          analysisCheckpoint: checkpoint,
                        }),
                      });
                    }, signal);
                  },
                  input.signal,
                ),
              turn: {
                ...modelInput,
                enableReasoning: config.extractionEnableReasoning,
                previousSummary: snapshot.session.context?.summary ?? null,
                ...(usesDraftHistory(snapshot.work.packageVersion) && {
                  draftQuestions: true as const,
                }),
                ...(input.unreadableSources && {
                  unreadableSources: input.unreadableSources,
                }),
              },
            });
            return {
              summary: pilot.summary,
              candidates: pilot.candidates,
              usage: pilot.usage,
              materialFindings: pilot.materialFindings,
              pilot,
            };
          },
        });
        output.candidates = normalizeContext(output.candidates);
      } catch (error) {
        output = undefined;
        reconciliationCause = error;
        reconciliationError =
          error instanceof LlmError
            ? error.code
            : 'CONTEXT_RECONCILIATION_FAILED';
        if (isAppError(error) && error.code === 'CONNECTION_REVOKED')
          throw error;
        await input.readConnection();
        input.signal.throwIfAborted();
        await input.current();
      }
      const projected =
        input.policy.filledFieldReview && output?.pilot && !output.pilot.failure
          ? projectFacts(output.candidates)
          : undefined;
      const fieldReview =
        projected?.contextAccepted && input.pilotPlan
          ? await runFilledFieldReview({
              deps,
              run,
              plan: input.pilotPlan,
              instructions: input.policy.filledFieldReview,
              fields: input.fields,
              facts: projected.next,
              documents: input.sources.map(({ id, filename, visuals }) => ({
                id,
                filename,
                images: visuals.map(({ path }) => path),
              })),
              history,
              deadline: input.deadline,
              signal: input.signal,
              assertCurrent,
              readConnection: () => input.readConnection(),
              readSource,
            })
          : undefined;
      const supersededProposals = () =>
        (output?.candidates ?? []).map((candidate) => ({
          stage: 'reconciliation',
          candidate,
          status: 'superseded',
        }));
      const accepted = await deps.locks.run(
        workLockKey(run.workspaceId, run.workId),
        async (signal) => {
          const work = await input.current();
          const contextChanged =
            analysisContextRevision(work) !==
            analysisContextRevision(snapshot.work);
          if (contextChanged && attempt === 0) {
            await workAttempt.write(async (tx) => {
              const history = deps.agents.in(tx).internal.history;
              if (fieldReview)
                await history.outcome(historyRef, {
                  ...fieldReview.interaction,
                  status: 'superseded',
                  output: null,
                  errorCode: 'CONTEXT_REVISION_CHANGED',
                });
              await history.outcome(historyRef, {
                ...interaction,
                status: 'superseded',
                output: JSON.stringify({
                  proposalOutcomes: supersededProposals(),
                }),
                errorCode: 'CONTEXT_REVISION_CHANGED',
              });
            }, signal);
            return false;
          }
          const pilotFailure = contextChanged
            ? undefined
            : output?.pilot?.failure;
          let validOutput =
            contextChanged || (pilotFailure && !output?.pilot?.steps.length)
              ? undefined
              : output;
          await workAttempt.write(async (tx, attemptWrite) => {
            const facts = deps.facts.in(tx).commands;
            const works = deps.works.in(tx).internal;
            const sessions = deps.agents.in(tx).internal;
            await guardWorkRevision(works, run, work.revision, signal, 'draft');
            const pilot = usesDraftHistory(work.packageVersion);
            const acceptedFacts = await facts.acceptRunCandidates({
              workspaceId: run.workspaceId,
              workId: run.workId,
              ...(pilot && {
                revisionOrigin: {
                  previousRevision: work.revision,
                  packageVersion: work.packageVersion,
                  authorKind: 'agent' as const,
                  actorId: run.id,
                },
                review: {
                  runId: run.id,
                  discrepancies: validOutput?.pilot?.discrepancies ?? [],
                },
              }),
              fields: input.fields,
              packageFields: input.packageFields,
              factPolicy: input.factPolicy,
              excludedFields: input.excludedFields,
              confirmed: work.confirmedRevision === work.revision,
              preserveExisting: true,
              candidates,
              passportIds,
              sourceTexts: await sourceTexts(works),
              ...(validOutput && { contextCandidates: validOutput.candidates }),
            });
            if (!acceptedFacts.contextAccepted) validOutput = undefined;
            if (fieldReview)
              await sessions.history.outcome(historyRef, {
                ...fieldReview.interaction,
                status: !validOutput
                  ? 'superseded'
                  : fieldReview.errorCode
                    ? 'rejected'
                    : 'accepted',
                output: validOutput ? (fieldReview.output ?? null) : null,
                ...(validOutput &&
                  fieldReview.errorCode && {
                    errorCode: fieldReview.errorCode,
                  }),
              });
            await sessions.history.outcome(historyRef, {
              ...interaction,
              status: validOutput ? 'accepted' : 'rejected',
              output: JSON.stringify({
                summary: validOutput?.summary,
                ...(validOutput?.pilot?.reviewReasons && {
                  unfilledFields: validOutput.pilot.reviewReasons
                    .filter(({ field }) =>
                      acceptedFacts.missingFields.includes(field),
                    )
                    .map(({ field, reason }) => ({
                      field,
                      label:
                        input.fields.find(({ key }) => key === field)?.label ??
                        field,
                      reason: missingFieldReasonLabels[reason],
                    })),
                }),
                ...(validOutput?.pilot && {
                  steps: validOutput.pilot.steps,
                  discrepancies: validOutput.pilot.discrepancies,
                  ...(validOutput.pilot.reviewOutcome && {
                    reviewSummary: {
                      ...validOutput.pilot.reviewOutcome,
                      status: pilotFailure ? 'partial' : 'completed',
                    },
                  }),
                }),
                ...(pilotFailure && { failedStep: pilotFailure }),
                proposalOutcomes: [
                  ...acceptedFacts.proposalOutcomes,
                  ...(contextChanged ? supersededProposals() : []),
                ],
                missingFields: acceptedFacts.missingFields,
                discrepancyFields: acceptedFacts.discrepancyFields,
              }),
              ...(!validOutput && {
                errorCode:
                  pilotFailure?.errorCode ??
                  reconciliationError ??
                  'CONTEXT_PROPOSALS_NOT_ACCEPTED',
              }),
            });
            if (validOutput && settingsRevision !== null) {
              const context: AgentSessionContext = {
                version: 1,
                promptVersion: 'work-context-v2',
                workRevision: work.revision + 1,
                inputRevision: run.inputRevision,
                settingsRevision,
                summary: validOutput.summary,
                documents: input.sources.map(({ id, digest }) => ({
                  id,
                  digest,
                })),
                missingFields: acceptedFacts.missingFields,
                // Снимок сессии фиксирует расхождения на момент сохранения этой редакции.
                conflictFields: acceptedFacts.discrepancyFields,
              };
              await sessions.accept({
                workspaceId: run.workspaceId,
                workId: run.workId,
                sessionId: snapshot.session.id,
                expectedRevision: snapshot.session.revision,
                runId: run.id,
                threadId: snapshot.threadId,
                context,
                output: {
                  summary: validOutput.summary,
                  candidates: validOutput.candidates,
                },
              });
            }
            const reviewError =
              validOutput?.pilot?.failure?.errorCode ?? fieldReview?.errorCode;
            await attemptWrite.step({
              stage: 'reconciliation',
              status: validOutput && !reviewError ? 'succeeded' : 'failed',
              ...(!validOutput
                ? {
                    errorCode: contextChanged
                      ? 'CONTEXT_REVISION_CHANGED'
                      : (pilotFailure?.errorCode ??
                        reconciliationError ??
                        'CONTEXT_RECONCILIATION_FAILED'),
                  }
                : {
                    usage: fieldReview?.usage
                      ? addUsage(validOutput.usage, fieldReview.usage)
                      : validOutput.usage,
                    ...(reviewError && { errorCode: reviewError }),
                  }),
            });
            await attemptWrite.finish({
              status:
                input.completed === 0
                  ? 'failed'
                  : input.failures || !validOutput || reviewError
                    ? 'partial'
                    : 'succeeded',
            });
            await works.event(run.workspaceId, run.workId, 'facts.changed');
          }, signal);
          return { materialFindings: validOutput?.materialFindings };
        },
        input.signal,
      );
      if (accepted) {
        if (input.materialTypes?.length && accepted.materialFindings) {
          const materialTypes = input.materialTypes;
          void Promise.resolve()
            .then(async () => {
              const findings = bindMaterialFindings(
                accepted.materialFindings,
                input.sources,
                materialTypes,
              );
              if (findings.length)
                await deps.works.internal.saveChecklistFindings(
                  run.workspaceId,
                  run.workId,
                  findings,
                );
            })
            .catch((error: unknown) => {
              const failure = diagnoseFailure(error, {
                code: 'CHECKLIST_FINDINGS_WRITE_FAILED',
                message: 'Не удалось сохранить отметки чек-листа.',
                operation: 'work.checklist.saveFindings',
              });
              deps.logger.warn({
                event: 'work_checklist_findings_unavailable',
                correlationId: run.correlationId,
                jobId: run.id,
                errorCode: failure.code,
                failure,
              });
            });
        }
        if (fieldReview?.errorCode)
          logWorkFailure(deps.logger, run, fieldReview.cause, {
            code: fieldReview.errorCode,
            message: 'Не удалось проверить заполненные поля.',
            operation: 'work.analysis.filled-field-review',
            state: 'partial',
          });
        if (reconciliationError) {
          logWorkFailure(deps.logger, run, reconciliationCause, {
            code: reconciliationError,
            message: 'Не удалось сверить исходники и сведения работы.',
            operation: 'work.analysis.reconcile',
            state: input.completed === 0 ? 'failed' : 'partial',
          });
        }
        return;
      }
    }
  };
}
