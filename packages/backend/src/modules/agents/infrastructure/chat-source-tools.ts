import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

import { scanRequisiteSchema } from '../../../profiles/scan-reading';
import type {
  ChatCitation,
  ChatSourceFragment,
  ChatSourceReader,
} from '../application/chat';
import type {
  DraftSourceCoverage,
  SourceRead,
} from '../application/source-coverage';

import { createCalculationTool } from './calculation-tool';
import { createDraftCoverageTools } from './draft-coverage-tools';
import { sourceText } from './draft-source-context';
import type { createIsolatedCalculation } from './isolated-calculation';
import type { createMaterialReadProof } from './material-read-proof';
import type { createWorkReadTools } from './work-read-tools';

const fragmentRef = z.strictObject({
  documentId: z.uuid(),
  fragmentId: z.string().regex(/^[a-z][a-z0-9.]{0,63}$/u),
});
const pageRef = fragmentRef.extend({
  offset: z.number().int().min(0).max(2_000_000).default(0),
});
const searchPageSize = 8;

function fragmentText(fragment: ChatSourceFragment) {
  return (
    fragment.text ??
    fragment.rows
      ?.map((row) => row.map(({ text }) => text).join(' | '))
      .join('\n') ??
    ''
  );
}

function searchExcerpt(text: string, matchIndex: number, limit: number) {
  const start = Math.max(0, matchIndex - Math.floor(limit / 4));
  return text.slice(start, start + limit);
}

export function createChatSourceTools(input: {
  reader: ChatSourceReader;
  documents: readonly { id: string; filename: string }[];
  pageCharacters: number;
  calculate?: ReturnType<typeof createIsolatedCalculation> | undefined;
  assertCurrent: () => Promise<void>;
  signal: AbortSignal;
  withHistory: ReturnType<typeof createWorkReadTools>['withHistory'];
  material?: ReturnType<typeof createMaterialReadProof> | undefined;
  coverage?: {
    record(
      toolCallId: string | undefined,
      deliveries: SourceRead[],
    ): string | undefined;
    process: DraftSourceCoverage['process'];
    progress: DraftSourceCoverage['progress'];
    remaining: DraftSourceCoverage['remaining'];
  };
}) {
  const { reader, withHistory, material, coverage } = input;
  const citations = new Map<string, ChatCitation>();
  const originals = new Map<string, ReturnType<ChatSourceReader['original']>>();
  const cite = (
    documentId: string,
    revision: number,
    fragment: ChatSourceFragment,
  ) => {
    const key = `${documentId}:${String(revision)}:${fragment.id}`;
    const previous = citations.get(key);
    if (previous) return previous.link;
    const link = `#source-${String(citations.size + 1)}`;
    citations.set(key, { link, documentId, revision, fragmentId: fragment.id });
    return link;
  };
  const markRead = (
    toolCallId: string | undefined,
    documentId: string,
    revision: number,
    fragment: ChatSourceFragment,
    text: string,
  ) => {
    if (text)
      material?.recordRead(
        toolCallId,
        documentId,
        text,
        [
          {
            fragmentId: fragment.id,
            page: fragment.page,
            block: fragment.block,
          },
        ],
        fragment.raster,
      );
    return cite(documentId, revision, fragment);
  };
  const page = (text: string, offset: number) => {
    const end = Math.min(text.length, offset + input.pageCharacters);
    return {
      text: text.slice(offset, end),
      nextOffset: end < text.length ? end : null,
    };
  };
  function trackSlice(
    toolCallId: string | undefined,
    ref: { documentId: string; fragmentId: string; offset: number },
    delivery: { revision: number; text: string },
  ) {
    const { documentId, fragmentId, offset } = ref;
    const sourceDelivery = coverage?.record(
      toolCallId,
      delivery.text
        ? [
            {
              documentId,
              fragmentId,
              revision: delivery.revision,
              from: offset,
              to: offset + delivery.text.length,
            },
          ]
        : [],
    );
    return sourceDelivery ? { sourceDelivery } : {};
  }
  const fragmentFor = async ({
    documentId,
    fragmentId,
    materialFindings,
  }: z.infer<typeof fragmentRef> & { materialFindings?: unknown }) => {
    material?.accept(materialFindings);
    if (!input.documents.some(({ id }) => id === documentId)) return;
    const catalog = await reader.catalog(documentId);
    const fragment = catalog?.fragments.find(({ id }) => id === fragmentId);
    return catalog && fragment
      ? { fragment, revision: catalog.revision }
      : undefined;
  };

  const searchSources = createTool({
    id: 'search-work-sources',
    description:
      'Найти точную фразу или число в доступных фрагментах текста и таблиц. Передай documentId для одного файла, иначе ищи по всему составу текущего вопроса. Без query перечисляет фрагменты, в том числе изображения и пропуски; kind сужает перечень. По найденному fragmentId читай текст, таблицу или оригинал.',
    inputSchema: z.strictObject({
      query: z.string().trim().min(2).max(160).optional(),
      kind: z.enum(['text', 'table', 'image', 'gap']).optional(),
      documentId: z.uuid().optional(),
      offset: z.number().int().min(0).max(81_920).default(0),
      ...material?.input,
    }),
    execute: (args) =>
      withHistory('search-work-sources', args, async () => {
        if ('materialFindings' in args) material?.accept(args.materialFindings);
        const { documentId, query, kind, offset } = args;
        const documents = documentId
          ? input.documents.filter(({ id }) => id === documentId)
          : input.documents;
        if (documentId && !documents.length)
          return { status: 'source_not_allowed' };
        const needle = query?.toLowerCase();
        const matches = [];
        let seen = 0;
        const incompleteSourceIds: string[] = [];
        for (const { id, filename } of documents) {
          const catalog = await reader.catalog(id);
          if (!catalog || catalog.truncated) incompleteSourceIds.push(id);
          for (const fragment of catalog?.fragments ?? []) {
            if (kind && fragment.kind !== kind) continue;
            const content = fragmentText(fragment);
            const index = needle ? content.toLowerCase().indexOf(needle) : 0;
            if (index === -1 || seen++ < offset) continue;
            if (matches.length === searchPageSize)
              return {
                matches,
                nextOffset: offset + searchPageSize,
                incompleteSourceIds,
              };
            matches.push({
              documentId: id,
              filename,
              fragmentId: fragment.id,
              kind: fragment.kind,
              position: fragment.position,
              ...(fragment.partial && { partial: true }),
              excerpt: searchExcerpt(
                content,
                index,
                Math.floor(input.pageCharacters / searchPageSize),
              ),
            });
          }
        }
        return { matches, nextOffset: null, incompleteSourceIds };
      }),
  });
  const readFragment = createTool({
    id: 'read-work-fragment',
    description:
      'Прочитать текстовый фрагмент точной редакции источника. Передай documentId и fragmentId из поиска. Большой результат дочитывай по nextOffset. Ссылка link открывает этот фрагмент у юриста.',
    inputSchema: pageRef.extend(material?.input ?? {}),
    execute: (args, { agent }) =>
      withHistory('read-work-fragment', args, async () => {
        const found = await fragmentFor(args);
        if (!found) return { status: 'fragment_not_allowed' };
        const { fragment, revision } = found;
        if (!fragment.text)
          return { status: 'text_unavailable', kind: fragment.kind };
        const content = page(fragment.text, args.offset);
        return {
          ...content,
          ...trackSlice(agent?.toolCallId, args, {
            revision,
            text: content.text,
          }),
          totalLength: fragment.text.length,
          origin: fragment.origin,
          position: fragment.position,
          ...(fragment.partial && { partial: true }),
          link: markRead(
            agent?.toolCallId,
            args.documentId,
            revision,
            fragment,
            content.text,
          ),
        };
      }),
  });
  const readTable = createTool({
    id: 'read-work-table',
    description:
      'Прочитать таблицу по documentId и fragmentId из поиска. Строки представлены массивом ячеек в исходном порядке. Дочитывай по nextOffset. Если partial=true, часть таблицы не распознана.',
    inputSchema: pageRef.extend(material?.input ?? {}),
    execute: (args, { agent }) =>
      withHistory('read-work-table', args, async () => {
        const found = await fragmentFor(args);
        if (!found) return { status: 'fragment_not_allowed' };
        const { fragment, revision } = found;
        if (!fragment.rows?.length)
          return { status: 'table_unavailable', kind: fragment.kind };
        const text = sourceText(fragment);
        const content = page(text, args.offset);
        return {
          ...content,
          ...trackSlice(agent?.toolCallId, args, {
            revision,
            text: content.text,
          }),
          totalLength: text.length,
          origin: fragment.origin,
          position: fragment.position,
          partial: fragment.partial ?? false,
          continuationOf: fragment.continuationOf,
          link: markRead(
            agent?.toolCallId,
            args.documentId,
            revision,
            fragment,
            content.text,
          ),
        };
      }),
  });
  const calculateTable =
    input.calculate &&
    createCalculationTool({
      calculate: input.calculate,
      withHistory,
      findFragment: fragmentFor,
      cite,
      assertCurrent: input.assertCurrent,
      signal: input.signal,
    });
  async function originalAt(
    args: z.infer<typeof pageRef> & { materialFindings?: unknown },
    toolCallId: string | undefined,
    question: string | readonly string[],
    read: () => ReturnType<ChatSourceReader['original']>,
  ) {
    const found = await fragmentFor(args);
    if (!found) return { status: 'fragment_not_allowed' };
    const { fragment, revision } = found;
    const key = JSON.stringify([args.documentId, fragment.id, question]);
    let pending = originals.get(key);
    if (!pending) {
      pending = read();
      originals.set(key, pending);
    }
    const original = await pending;
    const common = {
      kind: original.kind,
      position: fragment.position,
      ...(original.kind !== 'native' &&
        original.costs && { costs: original.costs }),
    };
    if (original.kind === 'unavailable')
      return { ...common, link: cite(args.documentId, revision, fragment) };
    const text =
      original.kind === 'native'
        ? coverage
          ? sourceText(original.fragment)
          : fragmentText(original.fragment)
        : original.description;
    const content = page(text, args.offset);
    const originalReceipt =
      original.kind === 'visual_description' &&
      content.text &&
      coverage?.record(toolCallId, [
        {
          documentId: args.documentId,
          revision,
          fragmentId: fragment.id,
          original: true,
        },
      ]);
    return {
      ...common,
      ...(originalReceipt && { sourceDelivery: originalReceipt }),
      ...content,
      ...(original.kind === 'native' && {
        ...trackSlice(toolCallId, args, { revision, text: content.text }),
        totalLength: text.length,
        partial: original.fragment.partial ?? false,
      }),
      link: markRead(
        toolCallId,
        args.documentId,
        revision,
        fragment,
        content.text,
      ),
    };
  }
  const readOriginal = createTool({
    id: 'read-work-original',
    description:
      'Посмотреть оригинал в месте фрагмента по documentId и fragmentId и задать свободный вопрос. Если просмотр недоступен агенту, link позволит юристу открыть оригинал сам.',
    inputSchema: pageRef.extend({
      question: z.string().trim().min(1).max(400),
      ...material?.input,
    }),
    execute: (args, { agent }) =>
      withHistory('read-work-original', args, () =>
        originalAt(args, agent?.toolCallId, args.question, () =>
          reader.original(
            args.documentId,
            args.fragmentId,
            args.question,
            input.signal,
          ),
        ),
      ),
  });
  const repeat = reader.repeatOriginal;
  const repeatOriginal =
    repeat &&
    createTool({
      id: 'repeat-work-original',
      description:
        'Повторно прочитать один фрагмент оригинала без подсказки. В requisites перечисли все проверяемые реквизиты этого фрагмента. Если чтения не совпадают или оригинал недоступен, сохрани вопрос для юриста.',
      inputSchema: pageRef.extend({
        requisites: z.array(scanRequisiteSchema).min(1).max(5),
        ...material?.input,
      }),
      execute: (args, { agent }) =>
        withHistory('repeat-work-original', args, () => {
          const requisites = [...new Set(args.requisites)].sort();
          return originalAt(args, agent?.toolCallId, requisites, () =>
            repeat(args.documentId, args.fragmentId, requisites, input.signal),
          );
        }),
    });
  const coverageTools =
    coverage &&
    createDraftCoverageTools({
      ...input,
      cite,
      coverage,
    });
  return {
    tools: {
      searchSources,
      ...coverageTools,
      readFragment,
      readTable,
      ...(calculateTable && { calculateTable }),
      readOriginal,
      ...(repeatOriginal && { repeatOriginal }),
    },
    citations: () => [...citations.values()],
  };
}
