import { LlmError } from '@anyko/llm';
import { diagnoseFailure } from '@anyko/logger';

import type { WorkspaceActorScope } from '../../modules/access';
import { visionPromptRevision } from '../../modules/agents';
import { DocumentError } from '../../modules/documents';
import {
  selectPackageCandidates,
  usesDraftHistory,
  type WorkFacts,
} from '../../modules/facts';
import { stepOutputSchema, type WorkAttempt } from '../../modules/processing';
import { isAppError } from '../../platform/errors';
import type { WorkDependencies } from '../work-dependencies';
import { logWorkFailure } from '../work-execution/failure';
import { createRunState } from '../work-execution/run-state';

import {
  type ContinuationSource,
  createWorkContinuation,
} from './continue-session';
import { runDraftFilling } from './draft-filling';
import { locateEvidence } from './locate-evidence';
import { addUsage, callModel } from './model-call';
import { digest, workAnalysisRevision } from './revision';

// Анализ работы: разбор документов, описание изображений, извлечение кандидатов и сверка сессии.
// Каждый шаг пишется в запуск; вызовы модели выполняются вне UnitOfWork.
export function createWorkAnalysis(
  deps: WorkDependencies,
  actorScope: WorkspaceActorScope,
) {
  const continueSession = createWorkContinuation(deps);
  return async (
    attempt: WorkAttempt,
    signal: AbortSignal,
    loadConnection: (
      revision: number | null,
    ) => ReturnType<WorkDependencies['connections']['internal']['connection']>,
    deadline: number,
  ) => {
    const { run } = attempt;
    const { current, step } = createRunState(deps, attempt);
    const work = await current();
    const pack = deps.resolvePackage(work.packageVersion);
    if (usesDraftHistory(work.packageVersion)) {
      await runDraftFilling(deps, {
        attempt,
        actorScope,
        work,
        pack,
        current,
        step,
        signal,
        loadConnection,
      });
      return;
    }
    const session = await attempt.write(
      (tx) => deps.agents.in(tx).internal.ensure(run.workspaceId, run.workId),
      signal,
    );
    const historyRef = {
      workspaceId: run.workspaceId,
      workId: run.workId,
      runId: run.id,
      sessionId: session.id,
    };
    const history = deps.agents.internal.history.record(historyRef);
    const parse = async (documentId: string) => {
      await step({ stage: 'parsing', documentId, status: 'running' });
      const { workspaceId, workId } = run;
      const revision = run.sourceRevisions
        ? run.sourceRevisions.find((source) => source.documentId === documentId)
            ?.revision
        : await legacySourceRevision(deps, workspaceId, workId, documentId);
      if (revision == null) throw new Error('PARSING_FAILED');
      await step({ stage: 'parsing', documentId, status: 'succeeded' });
      const analysis = await deps.documents.internal.queries.analysis({
        workspaceId,
        documentId,
        revision,
      });
      return { ...analysis, ocrRevision: revision };
    };
    const { revision } = await loadConnection(run.settingsRevision);
    const readConnection = () => loadConnection(revision);
    const assertCurrent = async () => {
      await current();
      await readConnection();
    };
    const { fields, excludedFields, policy, plan: pilotPlan } = pack.analysis;
    const analysisRevision = workAnalysisRevision(
      fields,
      pilotPlan,
      pack.profile,
      policy,
    );
    const candidates: WorkFacts['candidates'] = [];
    const sources: ContinuationSource[] = [];
    const sourceTexts: {
      documentId: string;
      text: string;
      revision?: number;
    }[] = [];
    const unreadable = new Map<string, string>();
    let failures = 0,
      completed = 0;
    for (const documentId of run.documentIds) {
      let stage: 'parsing' | 'vision' | 'extraction' = 'parsing';
      try {
        signal.throwIfAborted();
        await current();
        const source = await parse(documentId);
        sourceTexts.push({
          documentId,
          text: source.text,
          ...(source.ocrRevision && { revision: source.ocrRevision }),
        });
        // The persisted vision key is also read by chat and older workers.
        const visionDigest = source.images.length
          ? `vision-${String(visionPromptRevision)}:${source.sourceDigest}`
          : source.sourceDigest;
        stage = 'vision';
        let output = await attempt.cached(documentId, {
          stage,
          sourceDigest: visionDigest,
        });
        if (!output) {
          await step({ stage, documentId, status: 'running' });
          const visuals = [];
          let usage: {
            inputTokens: number | null;
            outputTokens: number | null;
          } = { inputTokens: 0, outputTokens: 0 };
          // Normalized originals are authoritative for photos/DOCX; avoid describing their OCR crops twice.
          const normalized = source.images.filter((image) =>
            image.path.includes('/anyko-'),
          );
          const nativeTables = new Set(
            source.tableImages
              ?.filter(({ origin }) => origin === 'native')
              .map(({ imagePath }) => imagePath),
          );
          const images = normalized.length ? normalized : source.images;
          for (const image of images.filter(
            ({ path }) => !nativeTables.has(path),
          )) {
            signal.throwIfAborted();
            await current();
            const stepConnection = await readConnection();
            const callId = deps.newId();
            const result = await callModel({
              logger: deps.logger,
              callId,
              runId: run.id,
              correlationId: run.correlationId,
              stage,
              provider: stepConnection.connection.id,
              model: stepConnection.visionModel,
              execute: () =>
                deps.agents.model.describe({
                  trace: {
                    correlationId: run.correlationId,
                    jobId: run.id,
                    stage: 'ocr',
                    documentId,
                  },
                  observe: history.observe({
                    interactionId: callId,
                    stage: 'vision',
                    documentId,
                    imagePath: image.path,
                    provider: stepConnection.connection.id,
                    model: stepConnection.visionModel,
                  }),
                  assertCurrent,
                  connection: stepConnection.connection,
                  modelId: stepConnection.visionModel,
                  disableReasoning: stepConnection.visionDisableReasoning,
                  resource: `${run.workspaceId}:${run.workId}`,
                  threadId: callId,
                  bytes: image.bytes,
                  mediaType: image.contentType,
                  signal,
                }),
            });
            usage = addUsage(usage, result.usage);
            visuals.push({
              path: image.path,
              description: result.description,
              imageIndex: source.images.findIndex(
                (item) => item.path === image.path,
              ),
            });
            await step({ stage, documentId, status: 'running', usage });
          }
          output = {
            version: 1,
            sourceDigest: visionDigest,
            visuals,
            candidates: [],
          };
          await step({
            stage,
            documentId,
            status: visuals.length ? 'succeeded' : 'skipped',
            output,
            ...(visuals.length ? { usage } : {}),
          });
        }
        stage = 'extraction';
        sourceTexts.push(
          ...output.visuals.map(({ description }) => ({
            documentId,
            text: description,
          })),
        );
        const attachment = (
          await deps.works.internal.documents(run.workspaceId, run.workId)
        ).find((document) => document.id === documentId);
        const prepared = {
          id: documentId,
          filename: attachment?.filename ?? documentId,
          uploadGroupId: attachment?.uploadGroupId ?? null,
          digest: source.sourceDigest,
          ocrRevision: source.ocrRevision,
          text: source.text,
          ...(source.pdfOcr && { pdfOcr: source.pdfOcr }),
          ...(pack.materialChecklist &&
            source.raster && { materialRaster: true }),
          ...(pack.materialChecklist &&
            source.fragmentCatalog && {
              materialLocations: source.fragmentCatalog.fragments
                .filter(({ kind }) => kind !== 'gap')
                .map(({ id, position, text, rows, imagePath }) => ({
                  id,
                  ...(position.type === 'pdf' && { page: position.page }),
                  ...(position.type === 'docx' && { block: position.block }),
                  excerpt: (text ?? rows?.[0]?.[0]?.text)?.trim().slice(0, 100),
                  imagePath,
                })),
            }),
          visuals: output.visuals,
        };
        if (pilotPlan) {
          sources.push(prepared);
          completed++;
          continue;
        }
        const extractionRevision = digest([analysisRevision, output.visuals]);
        let extracted = await attempt.cached(documentId, {
          stage,
          sourceDigest: source.sourceDigest,
          stageRevision: extractionRevision,
        });
        if (!extracted) {
          await step({ stage, documentId, status: 'running' });
          const found: WorkFacts['candidates'] = [];
          let usage: {
            inputTokens: number | null;
            outputTokens: number | null;
          } = { inputTokens: 0, outputTokens: 0 };
          for (
            let offset = 0;
            offset < Math.max(1, source.text.length);
            offset += 62000
          ) {
            signal.throwIfAborted();
            await current();
            const stepConnection = await readConnection();
            const threadId = deps.newId();
            await deps.processing.internal.thread(
              run.workspaceId,
              run.workId,
              threadId,
            );
            const result = await callModel({
              logger: deps.logger,
              callId: threadId,
              runId: run.id,
              correlationId: run.correlationId,
              stage,
              provider: stepConnection.connection.id,
              model: stepConnection.extractionModel,
              execute: () =>
                deps.agents.model.extract({
                  trace: {
                    correlationId: run.correlationId,
                    jobId: run.id,
                    stage: 'extraction',
                    documentId,
                  },
                  enableReasoning: stepConnection.extractionEnableReasoning,
                  onRejectedEvidence: (rejections) => {
                    for (const { field, count } of rejections)
                      deps.logger.warn({
                        event: 'extraction_candidates_rejected',
                        correlationId: run.correlationId,
                        jobId: run.id,
                        jobType: 'extraction',
                        requestId: threadId,
                        documentId,
                        errorCode: 'INVALID_EVIDENCE',
                        field,
                        rejectedCount: count,
                      });
                  },
                  observe: history.observe({
                    interactionId: threadId,
                    stage: 'extraction',
                    documentId,
                    provider: stepConnection.connection.id,
                    model: stepConnection.extractionModel,
                  }),
                  assertCurrent,
                  connection: stepConnection.connection,
                  modelId: stepConnection.extractionModel,
                  fields,
                  policy,
                  threadId,
                  resource: `${run.workspaceId}:${run.workId}`,
                  document: {
                    id: documentId,
                    text: source.text.slice(offset, offset + 64000),
                    visuals: offset === 0 ? output.visuals : [],
                  },
                  signal,
                }),
            });
            found.push(...selectPackageCandidates(result.candidates, fields));
            usage = addUsage(usage, result.usage);
            await step({ stage, documentId, status: 'running', usage });
          }
          extracted = stepOutputSchema.parse({
            version: 1,
            sourceDigest: source.sourceDigest,
            stageRevision: extractionRevision,
            visuals: output.visuals,
            candidates: found,
          });
          await step({
            stage,
            documentId,
            status: 'succeeded',
            output: extracted,
            usage,
          });
        }
        sources.push(prepared);
        candidates.push(
          ...locateEvidence(extracted.candidates, [
            { id: documentId, ...source },
          ]),
        );
        completed++;
      } catch (error) {
        if (isAppError(error) && error.code === 'CONNECTION_REVOKED')
          throw error;
        await readConnection();
        if (
          signal.aborted ||
          (error instanceof DocumentError && error.code === 'NOT_FOUND')
        )
          throw error;
        await current();
        failures++;
        const errorCode =
          error instanceof LlmError
            ? error.code
            : `${stage.toUpperCase()}_FAILED`;
        if (pilotPlan) unreadable.set(documentId, errorCode);
        await step({
          stage,
          documentId,
          status: 'failed',
          errorCode,
        });
        logWorkFailure(deps.logger, run, error, {
          code: errorCode,
          message:
            'Не удалось обработать исходник работы на этом этапе анализа.',
          operation: `work.analysis.${stage}`,
          state: 'failed',
        });
      }
    }
    const localSources = run.localSourceRevisions ?? [];
    const attached =
      localSources.length || unreadable.size
        ? await deps.works.internal.documents(run.workspaceId, run.workId)
        : [];
    const localSourceTexts: {
      documentId: string;
      revision: number;
      text: string;
    }[] = [];
    for (const { documentId, revision } of localSources) {
      if (
        !attached.some(
          ({ id, deleted, ocrRevision }) =>
            id === documentId && !deleted && ocrRevision === revision,
        )
      )
        continue;
      signal.throwIfAborted();
      try {
        const { text } = await deps.documents.internal.queries.analysisSource({
          workspaceId: run.workspaceId,
          documentId,
          revision,
        });
        localSourceTexts.push({ documentId, revision, text });
      } catch (error) {
        signal.throwIfAborted();
        const failure = diagnoseFailure(error, {
          code: isAppError(error) ? error.code : 'ANALYSIS_LOCAL_SOURCE_FAILED',
          message: 'Не удалось прочитать текст дополнительного источника.',
          operation: 'work.analysis.readLocalSource',
        });
        deps.logger.warn({
          event: 'work_analysis_local_source_unavailable',
          documentId,
          jobId: run.id,
          correlationId: run.correlationId,
          errorCode: failure.code,
          failure,
        });
      }
    }
    await continueSession({
      attempt,
      deadline,
      settingsRevision: revision,
      analysisRevision,
      policy,
      ...(pack.materialChecklist && {
        materialTypes: pack.materialChecklist.types,
      }),
      factPolicy: pack.factPolicy,
      readConnection,
      ...(pilotPlan && { pilotPlan }),
      fields,
      excludedFields,
      packageFields: pack.description.fields,
      candidates,
      sources,
      ...(unreadable.size && {
        unreadableSources: [...unreadable].map(([id, errorCode]) => ({
          filename:
            attached.find((document) => document.id === id)?.filename ?? id,
          errorCode,
        })),
      }),
      sourceTexts,
      localSourceTexts,
      failures,
      completed,
      signal,
      current,
    });
  };
}

// Runs recorded before source snapshots were introduced still use their work links.
async function legacySourceRevision(
  deps: Pick<WorkDependencies, 'works' | 'documents'>,
  workspaceId: string,
  workId: string,
  documentId: string,
): Promise<number | null> {
  const links = () => deps.works.internal.documents(workspaceId, workId);
  const link = (await links()).find(
    (row) => row.id === documentId && !row.deleted,
  );
  if (!link) throw new DocumentError('NOT_FOUND');
  if (link.ocrRevision !== null) return link.ocrRevision;
  const document = await deps.documents.internal.queries.get({
    workspaceId,
    documentId,
  });
  // Completion may commit between reading the link and the latest status.
  if (document.status !== 'succeeded') return null;
  return (
    (await links()).find((row) => row.id === documentId && !row.deleted)
      ?.ocrRevision ?? null
  );
}
