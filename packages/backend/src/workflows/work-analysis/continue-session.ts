import { hasSubmittedAttachments } from '@anyko/document-values/attachments';
import { LlmError } from '@anyko/llm';

import {
  type AgentSessionContext,
  type DocumentAgents,
  type FieldDefinition,
} from '../../modules/agents';
import {
  candidatesForContext,
  projectRunFacts,
  type WorkFacts,
} from '../../modules/facts';
import type { WorkAttempt } from '../../modules/processing';
import type { WorkSummary } from '../../modules/works';
import { isAppError } from '../../platform/errors';
import type { AgentPolicy } from '../../profiles/agent-policy';
import { missingFieldReasonLabels } from '../../profiles/analysis-discrepancy';
import type { AnalysisPlan } from '../../profiles/analysis-plan';
import type { FactPolicy, FactSourceText } from '../../profiles/fact-policy';
import type { FieldKey } from '../../profiles/field-values';
import type { WorkDependencies } from '../work-dependencies';
import { logWorkFailure } from '../work-execution/failure';
import { addUsage, callModel } from '../work-execution/model-call';
import { analysisContextRevision } from '../work-execution/run-state';
import { guardWorkRevision, workLockKey } from '../work-guards';

import { attachmentAnalysis } from './attachment-analysis';
import {
  type ChecklistAnalysisSource,
  validateChecklistSuggestions,
} from './checklist-suggestions';
import { analysisCheckpointOutputSchema } from './checkpoint';
import { passportSourceIds } from './identity-sources';
import { locateEvidence } from './locate-evidence';
import { runFilledFieldReview } from './review-filled-fields';
import { runStepwiseAnalysis } from './stepwise-analysis';

export interface ContinuationSource extends ChecklistAnalysisSource {
  filename: string;
  digest: string;
}

/** One entry point for continuing a logical work session; transport never owns its context. */
export function createWorkContinuation(deps: WorkDependencies) {
  return async (input: {
    attempt: WorkAttempt;
    settingsRevision: number | null;
    readConnection(): ReturnType<
      WorkDependencies['connections']['internal']['connection']
    >;
    pilotPlan?: AnalysisPlan;
    agentPolicy: AgentPolicy;
    factPolicy: FactPolicy;
    fields: FieldDefinition[];
    excludedFields?: ReadonlySet<FieldKey> | undefined;
    candidates: WorkFacts['candidates'];
    sources: ContinuationSource[];
    checklistSources: ContinuationSource[];
    unreadableSources?: { filename: string; errorCode: string }[];
    sourceTexts: readonly FactSourceText[];
    failures: number;
    completed: number;
    deadline: number;
    signal: AbortSignal;
    current(): Promise<WorkSummary>;
  }) => {
    const { attempt: workAttempt, settingsRevision } = input;
    const { run } = workAttempt;
    for (let attempt = 0; attempt < 2; attempt++) {
      const snapshot = await deps.locks.run(
        workLockKey(run.workspaceId, run.workId),
        async (signal) => {
          const work = await input.current();
          const threadId = deps.newId();
          const requirements = await deps.templateRequirements(
            work.packageVersion,
          );
          return workAttempt.write(async (tx) => {
            await guardWorkRevision(
              deps.works.in(tx).internal,
              run,
              work.revision,
              signal,
            );
            const facts = await deps.facts.in(tx).queries.forAnalysis(run);
            const session = await deps.agents
              .in(tx)
              .internal.ensure(run.workspaceId, run.workId);
            await deps.agents
              .in(tx)
              .internal.threads.register(run.workspaceId, run.workId, threadId);
            return { work, facts, session, threadId, requirements };
          }, signal);
        },
        input.signal,
      );
      const found = candidatesForContext(
        input.candidates,
        snapshot.facts.candidates,
        run.documentIds,
        input.sources.map(({ id }) => id),
        input.factPolicy,
      );
      const submitted = hasSubmittedAttachments(input.fields);
      const candidates = submitted ? attachmentAnalysis(found) : found;
      const passportIds = passportSourceIds(
        input.sources,
        input.factPolicy.passportCitation,
      );
      const normalizeContext = (proposals: WorkFacts['candidates']) => {
        const located = locateEvidence(proposals, input.sources);
        return submitted ? attachmentAnalysis(located, candidates) : located;
      };
      const projectFacts = (contextCandidates: WorkFacts['candidates']) =>
        projectRunFacts(snapshot.facts, {
          factPolicy: input.factPolicy,
          candidates,
          contextCandidates,
          fields: input.fields.map(({ key }) => key),
          excludedFields: input.excludedFields,
          confirmed: snapshot.work.confirmedRevision === snapshot.work.revision,
          preserveExisting: run.automaticUpload === true,
          passportIds,
          sourceTexts: input.sourceTexts,
        });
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
        sources: readonly ContinuationSource[],
        documentId: string,
        imagePath: string | null,
      ) => {
        await assertCurrent();
        const source = sources.find((s) => s.id === documentId);
        if (!source) throw new Error('SOURCE_NOT_ALLOWED');
        const text =
          imagePath === null
            ? source.text
            : source.visuals.find((v) => v.path === imagePath)?.description;
        if (text === undefined) throw new Error('SOURCE_NOT_ALLOWED');
        return text;
      };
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
          agentPolicy: input.agentPolicy,
          factPolicy: input.factPolicy,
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
          workRevision: snapshot.work.revision,
          previousContext: snapshot.session.context,
          facts: snapshot.facts,
          candidates,
          documents: input.sources.map(({ id, filename, digest, visuals }) => ({
            id,
            filename,
            digest,
            images: visuals.map((v) => v.path),
          })),
          signal: input.signal,
          assertCurrent,
          readSource: (id, path) => readSource(input.sources, id, path),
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
              attempt: workAttempt,
              fingerprint: JSON.stringify([
                input.pilotPlan.revision,
                settingsRevision,
                run.inputRevision,
                snapshot.session.revision,
                analysisContextRevision(snapshot.work),
                input.sources.map(({ id, ocrRevision, digest }) => [
                  id,
                  ocrRevision,
                  digest,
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
                        output: analysisCheckpointOutputSchema.parse({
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
                ...(input.unreadableSources && {
                  unreadableSources: input.unreadableSources,
                }),
              },
            });
            return {
              summary: pilot.summary,
              candidates: pilot.candidates,
              usage: pilot.usage,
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
      let checklist:
        Awaited<ReturnType<DocumentAgents['checkChecklist']>> | undefined;
      let checklistError: string | undefined;
      let checklistCause: unknown;
      if (snapshot.requirements.length && input.checklistSources.length) {
        try {
          await assertCurrent();
          const config = await input.readConnection();
          const checklistId = deps.newId();
          checklist = await callModel({
            logger: deps.logger,
            callId: checklistId,
            runId: run.id,
            correlationId: run.correlationId,
            stage: 'checklist',
            provider: config.connection.id,
            model: config.extractionModel,
            execute: () =>
              deps.agents.model.checkChecklist({
                agentPolicy: input.agentPolicy,
                trace: {
                  correlationId: run.correlationId,
                  jobId: run.id,
                  stage: 'checklist',
                },
                connection: config.connection,
                modelId: config.extractionModel,
                enableReasoning: config.extractionEnableReasoning,
                requirements: snapshot.requirements,
                documents: input.checklistSources.map(
                  ({ id, filename, text, visuals }) => ({
                    id,
                    filename,
                    text,
                    images: visuals.map(({ path }) => path),
                  }),
                ),
                signal: input.signal,
                assertCurrent,
                readSource: (id, path) =>
                  readSource(input.checklistSources, id, path),
              }),
          });
        } catch (error) {
          input.signal.throwIfAborted();
          await input.readConnection();
          await input.current();
          checklistError = 'CHECKLIST_ANALYSIS_FAILED';
          checklistCause = error;
        }
      }
      const projected =
        input.pilotPlan && output?.pilot && !output.pilot.failure
          ? projectFacts(output.candidates)
          : undefined;
      const fieldReview =
        projected?.contextAccepted && input.pilotPlan
          ? await runFilledFieldReview({
              deps,
              run,
              plan: input.pilotPlan,
              instructions: input.agentPolicy.filledFieldReview,
              fields: input.fields,
              facts: projected.next,
              factPolicy: input.factPolicy,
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
              readSource: (id, path) => readSource(input.sources, id, path),
            })
          : undefined;
      const fieldReviewError = fieldReview?.errorCode;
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
          return workAttempt.write(async (tx, attemptWrite) => {
            const facts = deps.facts.in(tx).commands;
            const works = deps.works.in(tx).internal;
            const sessions = deps.agents.in(tx).internal;
            await guardWorkRevision(works, run, work.revision, signal, 'draft');
            const acceptedFacts = await facts.acceptRunCandidates({
              factPolicy: input.factPolicy,
              workspaceId: run.workspaceId,
              workId: run.workId,
              fields: input.fields.map(({ key }) => key),
              excludedFields: input.excludedFields,
              confirmed: work.confirmedRevision === work.revision,
              preserveExisting: run.automaticUpload === true,
              candidates,
              passportIds,
              sourceTexts: input.sourceTexts,
              ...(validOutput && { contextCandidates: validOutput.candidates }),
            });
            if (!acceptedFacts.contextAccepted) validOutput = undefined;
            if (fieldReview) {
              await sessions.history.outcome(historyRef, {
                ...fieldReview.interaction,
                status: !validOutput
                  ? 'superseded'
                  : fieldReviewError
                    ? 'rejected'
                    : 'accepted',
                output: validOutput ? (fieldReview.output ?? null) : null,
                ...(validOutput &&
                  fieldReviewError && { errorCode: fieldReviewError }),
              });
            }
            let checklistApplied = false;
            if (checklist && !contextChanged) {
              const { suggestions } = checklist;
              const checkedIds = new Set(checklist.checkedDocumentIds);
              const documents = await works.documents(
                run.workspaceId,
                run.workId,
              );
              const sources = input.checklistSources.filter(
                (source) =>
                  checkedIds.has(source.id) &&
                  documents.some(
                    (row) =>
                      !row.deleted &&
                      row.id === source.id &&
                      row.ocrRevision === source.ocrRevision,
                  ),
              );
              const { links, rejectedDocumentIds } =
                validateChecklistSuggestions(
                  snapshot.requirements,
                  sources,
                  suggestions,
                );
              if (
                sources.length !== input.checklistSources.length ||
                rejectedDocumentIds.size
              ) {
                checklistError = 'CHECKLIST_ANALYSIS_INCOMPLETE';
              }
              const checkedSources = sources.filter(
                ({ id }) => !rejectedDocumentIds.has(id),
              );
              if (
                checkedSources.length &&
                (!suggestions.length || links.length)
              ) {
                await works.replaceChecklistSuggestions(
                  run.workspaceId,
                  run.workId,
                  checkedSources.map(({ id }) => id),
                  links.filter(
                    ({ documentId }) => !rejectedDocumentIds.has(documentId),
                  ),
                );
                checklistApplied = true;
              }
            }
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
              validOutput?.pilot?.failure?.errorCode ??
              checklistError ??
              fieldReviewError;
            await attemptWrite.step({
              stage: 'reconciliation',
              status:
                validOutput &&
                !validOutput.pilot?.failure &&
                !checklistError &&
                !fieldReviewError
                  ? 'succeeded'
                  : 'failed',
              ...(!validOutput
                ? {
                    ...(checklist && { usage: checklist.usage }),
                    errorCode: contextChanged
                      ? 'CONTEXT_REVISION_CHANGED'
                      : (pilotFailure?.errorCode ??
                        reconciliationError ??
                        'CONTEXT_RECONCILIATION_FAILED'),
                  }
                : {
                    usage: [checklist?.usage, fieldReview?.usage]
                      .filter((usage) => usage !== undefined)
                      .reduce(addUsage, validOutput.usage),
                    ...(reviewError && { errorCode: reviewError }),
                  }),
            });
            const status =
              input.completed === 0 && !checklistApplied
                ? 'failed'
                : input.failures ||
                    !validOutput ||
                    validOutput.pilot?.failure ||
                    checklistError ||
                    fieldReviewError
                  ? 'partial'
                  : 'succeeded';
            await attemptWrite.finish({ status });
            await works.event(run.workspaceId, run.workId, 'facts.changed');
            return status;
          }, signal);
        },
        input.signal,
      );
      if (accepted) {
        if (checklistError) {
          logWorkFailure(deps.logger, run, checklistCause, {
            code: checklistError,
            message: 'Не удалось полностью проверить комплектность исходников.',
            operation: 'work.analysis.checklist',
            state: accepted === 'failed' ? 'failed' : 'partial',
          });
        }
        if (fieldReviewError) {
          logWorkFailure(deps.logger, run, fieldReview.cause, {
            code: fieldReviewError,
            message: 'Не удалось проверить заполненные поля.',
            operation: 'work.analysis.review-filled-fields',
            state: accepted === 'failed' ? 'failed' : 'partial',
          });
        }
        if (reconciliationError) {
          logWorkFailure(deps.logger, run, reconciliationCause, {
            code: reconciliationError,
            message: 'Не удалось сверить исходники и сведения работы.',
            operation: 'work.analysis.reconcile',
            state: accepted === 'failed' ? 'failed' : 'partial',
          });
        }
        return;
      }
    }
  };
}
