import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

import {
  chatCitationSchema,
  type ChatSourceFragment,
  type ChatSourceReader,
} from '../application/chat';
import type {
  DraftSourceCoverage,
  SourceDelivery,
} from '../application/source-coverage';

import { sourceText } from './draft-source-context';
import type { createMaterialReadProof } from './material-read-proof';
import type { createWorkReadTools } from './work-read-tools';

const { fragmentId } = chatCitationSchema.shape;
const partRef = z.strictObject({
  fragmentId,
  offset: z.number().int().min(0).max(2_000_000).default(0),
});

export function createDraftCoverageTools(input: {
  reader: ChatSourceReader;
  documents: readonly { id: string }[];
  pageCharacters: number;
  cite: (
    documentId: string,
    revision: number,
    fragment: ChatSourceFragment,
  ) => string;
  withHistory: ReturnType<typeof createWorkReadTools>['withHistory'];
  coverage: Pick<DraftSourceCoverage, 'process' | 'progress' | 'remaining'> & {
    record(
      toolCallId: string | undefined,
      deliveries: SourceDelivery[],
    ): string | undefined;
  };
  material?: ReturnType<typeof createMaterialReadProof> | undefined;
}) {
  const { reader, withHistory, coverage, cite, material } = input;
  const allowed = new Set(input.documents.map(({ id }) => id));
  const readSourceBatch = createTool({
    id: 'read-source-batch',
    description:
      'Прочитай несколько выбранных фрагментов одного файла по адресам из поиска. nextOffset и totalLength относятся к конкретному фрагменту и позволяют получить остаток из той же редакции. Без текста в ответе фрагмент не получен.',
    inputSchema: z.strictObject({
      documentId: z.uuid(),
      parts: z.array(partRef).min(1).max(48),
      ...material?.input,
    }),
    execute: ({ documentId, parts, ...options }, { agent }) =>
      withHistory('read-source-batch', { documentId, parts }, async () => {
        if ('materialFindings' in options)
          material?.accept(options.materialFindings);
        if (!allowed.has(documentId)) return { status: 'source_not_allowed' };
        const catalog = await reader.catalog(documentId);
        if (!catalog) return { status: 'catalog_unavailable' };
        const byId = new Map(
          catalog.fragments.map((fragment) => [fragment.id, fragment]),
        );
        const deliveries: SourceDelivery[] = [];
        const limit = Math.max(
          1,
          Math.floor(input.pageCharacters / parts.length),
        );
        const values = parts.map(({ fragmentId, offset }) => {
          const fragment = byId.get(fragmentId);
          if (!fragment) return { fragmentId, status: 'fragment_not_allowed' };
          const text = sourceText(fragment);
          const end = Math.min(text.length, offset + limit);
          const content = text.slice(offset, end);
          const { revision } = catalog;
          if (content)
            deliveries.push({
              documentId,
              revision,
              fragmentId,
              from: offset,
              to: end,
            });
          return {
            fragmentId,
            offset,
            text: content,
            totalLength: text.length,
            nextOffset: end < text.length ? end : null,
            kind: fragment.kind,
            position: fragment.position,
            partial: fragment.partial ?? false,
            link: cite(documentId, revision, fragment),
          };
        });
        material?.recordRead(
          agent?.toolCallId,
          documentId,
          values.map((value) => value.text ?? '').join('\n'),
          deliveries.flatMap(({ fragmentId }) => {
            const fragment = byId.get(fragmentId);
            return fragment
              ? [{ fragmentId, page: fragment.page, block: fragment.block }]
              : [];
          }),
          catalog.fragments.some(({ raster }) => raster),
        );
        return {
          documentId,
          revision: catalog.revision,
          values,
          sourceDelivery: coverage.record(agent?.toolCallId, deliveries),
        };
      }),
  });
  const recordSourceResult = createTool({
    id: 'record-source-result',
    description:
      'Сохрани короткий результат обработки одного или нескольких полностью доставленных фрагментов файла. Используй заметку для сохранения решений, открытых вопросов и точных ссылок перед сменой окна. Для неполных или нечитаемых фрагментов укажи пробел в итоговом ответе и не отмечай их обработанными.',
    inputSchema: z.strictObject({
      documentId: z.uuid(),
      fragmentIds: z.array(fragmentId).min(1).max(64),
      note: z.string().trim().min(1).max(1600),
      ...material?.input,
    }),
    execute: ({ documentId, fragmentIds, note, ...options }) =>
      withHistory(
        'record-source-result',
        { documentId, fragmentIds, note },
        async () => {
          if ('materialFindings' in options)
            material?.accept(options.materialFindings);
          const result = await coverage.process({
            documentId,
            fragmentIds,
            note,
          });
          return result === 'processed'
            ? { status: 'processed' }
            : {
                status: 'incomplete',
                errorCode:
                  result === 'incomplete_recognition'
                    ? 'SOURCE_RECOGNITION_INCOMPLETE'
                    : 'SOURCE_NOT_COMPLETELY_DELIVERED',
              };
        },
      ),
  });
  const readSourceProgress = createTool({
    id: 'read-source-progress',
    description:
      'Показывает необработанные фрагменты файла, переданные диапазоны и сохранённые заметки. remaining.nextOffset листает список фрагментов, nextOffset листает заметки. Для prepared.markdown используй readSource с imagePath=null и смещением в тексте.',
    inputSchema: z.strictObject({
      documentId: z.uuid(),
      offset: z.number().int().min(0).default(0),
      ...material?.input,
    }),
    execute: ({ documentId, offset, ...options }) =>
      withHistory('read-source-progress', { documentId, offset }, () => {
        if ('materialFindings' in options)
          material?.accept(options.materialFindings);
        const current = coverage
          .progress()
          .find((entry) => entry.documentId === documentId);
        const pageSize = Math.max(1, Math.floor(input.pageCharacters / 1800));
        const end = offset + pageSize;
        const result = current
          ? {
              ...current,
              notes: current.notes.slice(offset, end),
              remaining: coverage.remaining(documentId, offset, pageSize),
              nextOffset: end < current.notes.length ? end : null,
            }
          : { status: 'source_not_allowed' };
        return Promise.resolve(result);
      }),
  });
  return { readSourceBatch, recordSourceResult, readSourceProgress };
}
