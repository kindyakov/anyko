import { LlmError } from '@anyko/llm';

import type { WorkspaceActorScope } from '../../modules/access';
import type { WorkAttempt } from '../../modules/processing';
import { WorkError } from '../../modules/works';
import { isAppError } from '../../platform/errors';
import { callModel } from '../work-analysis/model-call';
import type { WorkDependencies } from '../work-dependencies';
import { logWorkFailure } from '../work-execution/failure';
import { createRunState } from '../work-execution/run-state';
import { workLockKey } from '../work-guards';

import { createChatProgressWriter } from './progress';
import { createChatSources } from './sources';
import { prepareChatWriter, requireChatActor } from './write-actions';

export function createWorkChatRun(
  deps: WorkDependencies,
  actorScope: WorkspaceActorScope,
) {
  return async function runChat(attempt: WorkAttempt, signal: AbortSignal) {
    const { run } = attempt;
    const { workspaceId, workId, id: runId, settingsRevision } = run;
    const ref = { workspaceId, workId, runId };
    const scope = { workspaceId, workId };
    const { current } = createRunState(deps, attempt);
    const readConnection = () =>
      deps.connections.internal.connection(workspaceId, settingsRevision);
    const assertRunCurrent = async () => {
      signal.throwIfAborted();
      const work = await current();
      await readConnection();
      return work.revision;
    };
    const work = await current();
    const {
      description: { fields },
      analysis: { policy },
    } = deps.resolvePackage(work.packageVersion);
    const config = await readConnection();
    const session = await deps.agents.internal.get(workspaceId, workId);
    const chat = await deps.agents.internal.chat.get(ref);
    if (!session || !chat || session.id !== chat.sessionId)
      throw new WorkError('NOT_FOUND');
    const requireActor = requireChatActor(
      actorScope,
      workspaceId,
      chat.userId,
      chat.mode,
    );
    await requireActor();
    const assertCurrent = async () => {
      await assertRunCurrent();
      await requireActor();
    };
    const [facts, messages, links] = await Promise.all([
      deps.facts.queries.forAnalysis(scope, fields),
      deps.agents.internal.chat.context({ ...scope, sessionId: session.id }),
      deps.works.internal.documents(workspaceId, workId),
    ]);
    const documents = links.flatMap(
      ({ id, filename, ocrRevision, deleted }) => {
        if (deleted || !run.documentIds.includes(id)) return [];
        const revision = run.sourceRevisions
          ? run.sourceRevisions.find(({ documentId }) => documentId === id)
              ?.revision
          : ocrRevision;
        return revision == null ? [] : [{ id, filename, revision }];
      },
    );
    const allowedSources = new Set(documents.map(({ id }) => id));
    const visibleFacts =
      chat.mode === 'question'
        ? {
            ...facts,
            candidates: facts.candidates.filter(({ evidence }) =>
              evidence.every(({ documentId }) =>
                allowedSources.has(documentId),
              ),
            ),
          }
        : facts;
    const history = deps.agents.internal.history.record({
      ...ref,
      sessionId: session.id,
    });
    const sources = createChatSources(
      deps,
      workspaceId,
      workId,
      documents,
      async (input) => {
        try {
          await assertCurrent();
          const {
            documentId,
            imagePath,
            image,
            question,
            signal: visualSignal,
          } = input;
          const callId = deps.newId();
          const visual = await callModel({
            logger: deps.logger,
            callId,
            runId,
            correlationId: run.correlationId,
            stage: 'vision',
            provider: config.connection.id,
            model: config.visionModel,
            execute: () =>
              deps.agents.model.describe({
                trace: {
                  correlationId: run.correlationId,
                  jobId: runId,
                  stage: 'ocr',
                  documentId,
                },
                observe: history.observe({
                  interactionId: callId,
                  stage: 'vision',
                  documentId,
                  imagePath,
                  provider: config.connection.id,
                  model: config.visionModel,
                }),
                assertCurrent,
                connection: config.connection,
                modelId: config.visionModel,
                disableReasoning: config.visionDisableReasoning,
                threadId: callId,
                resource: `${workspaceId}:${workId}`,
                bytes: image.bytes,
                mediaType: image.contentType,
                question,
                signal: visualSignal,
              }),
          });
          await assertCurrent();
          return visual.description;
        } catch (error) {
          input.signal.throwIfAborted();
          await assertCurrent();
          if (!(error instanceof LlmError)) throw error;
          return null;
        }
      },
    );
    const interaction = { interactionId: deps.newId(), stage: 'chat' as const };
    const observe = history.observe({
      ...interaction,
      provider: config.connection.id,
      model: config.extractionModel,
    });
    const manualFields = policy.chatManualFields?.(work.packageVersion);
    const writer =
      chat.mode === 'edit'
        ? await prepareChatWriter(deps, {
            attempt,
            requireActor,
            initialRevision: work.revision,
            sessionId: session.id,
            interactionId: interaction.interactionId,
            fields: fields.filter(({ key }) => !manualFields?.includes(key)),
            assertCurrent: assertRunCurrent,
          })
        : undefined;
    const progress =
      deps.chatProgress &&
      createChatProgressWriter({
        scope,
        feed: deps.chatProgress,
        runId,
        attempt: run.attempts,
        signal,
        checkpoint: (draft) =>
          attempt.write(async (tx) => {
            await requireActor(tx);
            const changed = await deps.agents
              .in(tx)
              .internal.chat.checkpoint(ref, draft);
            if (changed)
              await deps.works
                .in(tx)
                .internal.event(workspaceId, workId, 'chat.checkpoint');
          }, signal),
      });
    const result = await callModel({
      logger: deps.logger,
      callId: interaction.interactionId,
      runId,
      correlationId: run.correlationId,
      stage: 'chat',
      provider: config.connection.id,
      model: config.extractionModel,
      execute: () =>
        deps.agents.model.chat({
          trace: {
            correlationId: run.correlationId,
            jobId: runId,
            stage: 'chat',
          },
          observe,
          traceTool: (event) => history.tool({ ...interaction, ...event }),
          modelId: config.extractionModel,
          connection: config.connection,
          fields,
          policy,
          facts: visibleFacts,
          mode: chat.mode,
          ...(writer
            ? {
                currentFacts: () =>
                  deps.facts.queries.forAnalysis(scope, fields),
              }
            : {
                sourceReader: sources.reader,
              }),
          previousContext: session.context,
          documents: documents.map(({ id, filename }) => ({ id, filename })),
          messages,
          userText: chat.userText,
          signal,
          ...(progress && { onDelta: progress.push }),
          appliedFields: writer?.appliedFields ?? [],
          ...(manualFields?.length && { manualFields }),
          writeField:
            writer?.writeField ??
            (() => Promise.resolve({ errorCode: 'FORBIDDEN' })),
          assertCurrent,
          listSourceImages: sources.listSourceImages,
          readSource: sources.readSource,
        }),
    })
      .then(
        ({ answer, reasoning, citations }) => ({
          answer,
          ...(reasoning && { reasoning }),
          ...(citations?.length && { citations }),
        }),
        (error: unknown) => {
          if (signal.aborted) throw error;
          const code =
            error instanceof LlmError || isAppError(error)
              ? error.code
              : 'WORK_PROCESSING_FAILED';
          const failure = writer?.failure({ errorCode: code, cause: error });
          if (!failure) throw error;
          return { failure };
        },
      )
      .finally(async () => {
        await progress?.close();
      });
    const failure = 'failure' in result ? result.failure : writer?.failure();
    await deps.locks.run(
      workLockKey(workspaceId, workId),
      async (lockSignal) => {
        signal.throwIfAborted();
        if (failure) await current();
        else await assertCurrent();
        await attempt.write(
          async (tx, write) => {
            if (!failure && 'answer' in result) {
              await requireActor(tx);
              await deps.agents.in(tx).internal.chat.answer(ref, result);
            }
            await write.finish(failure?.outcome ?? { status: 'succeeded' });
            await deps.works
              .in(tx)
              .internal.event(
                workspaceId,
                workId,
                failure ? 'processing.failed' : 'processing.changed',
              );
          },
          AbortSignal.any([signal, lockSignal]),
        );
      },
      signal,
    );
    if (failure) {
      logWorkFailure(deps.logger, run, failure.cause, {
        code: failure.outcome.errorCode,
        message: 'Не удалось завершить изменение работы через чат.',
        operation: 'work.chat',
        state: failure.outcome.status,
      });
    }
  };
}
