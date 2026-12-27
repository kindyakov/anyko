import { LlmError } from '@anyko/llm';

import type {
  ChatOriginalRead,
  ChatSourceFragment,
  ChatSourceReader,
} from '../../modules/agents';
import type { DocumentImage, SourceFragment } from '../../modules/documents';
import type { WorkAttempt } from '../../modules/processing';
import { callModel } from '../work-analysis/model-call';
import type { WorkDependencies } from '../work-dependencies';

type SourceRef = { id: string; filename: string; revision: number };

function projectFragment(fragment: SourceFragment): ChatSourceFragment {
  const {
    id,
    kind,
    origin,
    position,
    rows,
    text,
    partial,
    continuationOf,
    reason,
  } = fragment;
  const label =
    position.type === 'docx'
      ? `Блок ${String(position.block)}`
      : position.type === 'pdf'
        ? `Страница ${String(position.page)}`
        : position.type === 'raster'
          ? `Кадр ${String(position.frame)}`
          : 'Документ';
  return {
    id,
    kind,
    origin,
    position: label,
    ...(position.type === 'raster' && { raster: true }),
    ...(position.type === 'pdf' && { page: position.page }),
    ...(position.type === 'docx' && { block: position.block }),
    ...(text && { text }),
    ...(rows && { rows }),
    ...(partial && { partial }),
    ...(continuationOf && { continuationOf }),
    ...(reason && { reason }),
  };
}

function createChatSources(
  deps: Pick<WorkDependencies, 'documents' | 'processing'>,
  workspaceId: string,
  workId: string,
  sources: readonly SourceRef[],
  inspectImage: (input: {
    documentId: string;
    imagePath: string;
    image: DocumentImage;
    question: string;
    signal: AbortSignal;
  }) => Promise<Exclude<ChatOriginalRead, { kind: 'native' }>>,
) {
  function sourceRef(documentId: string) {
    const source = sources.find(({ id }) => id === documentId);
    if (!source) throw new Error('SOURCE_NOT_ALLOWED');
    return { workspaceId, documentId, revision: source.revision };
  }

  type LoadedSource = Awaited<ReturnType<typeof loadSource>>;
  const loaded = new Map<string, Promise<LoadedSource>>();
  async function loadSource(documentId: string) {
    const ref = sourceRef(documentId);
    const source = await deps.documents.internal.queries.analysisSource(ref);
    const visuals = source.imagePaths.length
      ? (
          await deps.processing.internal.sourceVisuals(
            workspaceId,
            workId,
            documentId,
            source.sourceDigest,
          )
        ).filter(({ path }) => source.imagePaths.includes(path))
      : [];
    return { text: source.text, visuals };
  }
  function sourceFor(documentId: string) {
    const existing = loaded.get(documentId);
    if (existing) return existing;
    const pending = loadSource(documentId);
    loaded.set(documentId, pending);
    return pending;
  }

  type Result = ReturnType<typeof deps.documents.internal.queries.result>;
  const results = new Map<string, Result>();
  function resultFor(documentId: string) {
    const existing = results.get(documentId);
    if (existing) return existing;
    const pending = deps.documents.internal.queries.result(
      sourceRef(documentId),
    );
    results.set(documentId, pending);
    return pending;
  }

  const reader: ChatSourceReader = {
    async catalog(documentId) {
      const { revision, fragmentCatalog } = await resultFor(documentId);
      return fragmentCatalog
        ? {
            revision,
            fragments: fragmentCatalog.fragments.map(projectFragment),
            truncated: fragmentCatalog.truncated,
          }
        : null;
    },
    async original(documentId, fragmentId, question, signal) {
      const { fragmentCatalog, images } = await resultFor(documentId);
      const fragment = fragmentCatalog?.fragments.find(
        ({ id }) => id === fragmentId,
      );
      if (!fragment) throw new Error('SOURCE_FRAGMENT_NOT_ALLOWED');
      if (
        fragment.position.type !== 'raster' &&
        fragment.origin === 'native' &&
        (fragment.text || fragment.rows?.length)
      )
        return { kind: 'native', fragment: projectFragment(fragment) };
      const path =
        fragment.imagePath ??
        (fragment.position.type === 'raster'
          ? `images/anyko-source-${String(fragment.position.frame - 1).padStart(3, '0')}.jpg`
          : undefined);
      const visual = images.find((image) => image.path === path);
      if (!visual) return { kind: 'unavailable' };
      const image = await deps.documents.internal.queries.image({
        ...sourceRef(documentId),
        index: visual.index,
      });
      return inspectImage({
        documentId,
        imagePath: visual.path,
        image,
        question,
        signal,
      });
    },
  };
  return {
    reader,
    listSourceImages: async (documentId: string) => {
      return (await sourceFor(documentId)).visuals.map(({ path }) => path);
    },
    readSource: async (documentId: string, imagePath: string | null) => {
      const { text, visuals } = await sourceFor(documentId);
      if (imagePath === null) return text;
      const visual = visuals.find(({ path }) => path === imagePath);
      if (!visual) throw new Error('SOURCE_NOT_ALLOWED');
      return visual.description;
    },
  };
}

export function createWorkAgentSources(
  deps: Pick<
    WorkDependencies,
    'agents' | 'documents' | 'logger' | 'newId' | 'processing'
  >,
  input: {
    run: WorkAttempt['run'];
    sessionId: string;
    documents: readonly SourceRef[];
    config: Awaited<
      ReturnType<WorkDependencies['connections']['internal']['connection']>
    >;
    assertCurrent(): Promise<void>;
  },
) {
  const { run, sessionId, documents, config } = input;
  const assertCurrent = () => input.assertCurrent();
  const { workspaceId, workId, id: runId } = run;
  const history = deps.agents.internal.history.record({
    workspaceId,
    workId,
    runId,
    sessionId,
  });
  return createChatSources(
    deps,
    workspaceId,
    workId,
    documents,
    async (input) => {
      const costs = new Map<number, number | null>();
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
        const observe = history.observe({
          interactionId: callId,
          stage: 'vision',
          documentId,
          imagePath,
          provider: config.connection.id,
          model: config.visionModel,
        });
        let callIndex = 0;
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
              observe: async (prompt) => {
                const reservation = await observe(prompt);
                const index = callIndex++;
                costs.set(index, null);
                return {
                  finish(result, cost) {
                    costs.set(index, cost ?? null);
                    return reservation.finish(result);
                  },
                  release() {
                    costs.delete(index);
                    return reservation.release();
                  },
                };
              },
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
        return {
          kind: 'visual_description',
          description: visual.description,
          costs: [...costs.values()],
        };
      } catch (error) {
        input.signal.throwIfAborted();
        await assertCurrent();
        if (!(error instanceof LlmError)) throw error;
        return { kind: 'unavailable', costs: [...costs.values()] };
      }
    },
  );
}
