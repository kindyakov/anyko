import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

import {
  assessEmployment,
  hasEmploymentFields,
} from '@anyko/document-values/employment';

import type { WorkReadContext } from '..';
import { fieldKeySchema } from '../../../profiles/fields';
import type { MaterialLocation } from '../application/material-findings';

import type { createMaterialReadProof } from './material-read-proof';
import type { encodeModelFieldValue } from './model-field-value';

const defaultMaxReads = 24;
const readLimitResponse = { status: 'read_limit_reached' } as const;
const repeatedReadResponse = {
  ...readLimitResponse,
  reason: 'repeated_read',
} as const;
const readLimitSchema = z.object({
  status: z.literal(readLimitResponse.status),
  reason: z.literal(repeatedReadResponse.reason).optional(),
});
const immutableReads = new Set([
  'read-work-source',
  'read-source-batch',
  'read-work-fragment',
  'read-work-table',
  'read-work-original',
  'search-work-sources',
]);
const textPageSchema = z.object({
  text: z.string(),
  nextOffset: z.number().nullable(),
});
const sourcePageSchema = textPageSchema.extend({
  revision: z.number().optional(),
  fragmentId: z.string().optional(),
  totalLength: z.number().optional(),
  sourceDelivery: z.string().optional(),
  locations: z
    .array(
      z.object({
        fragmentId: z.string(),
        page: z.number().optional(),
        block: z.number().optional(),
        excerpt: z.string().optional(),
      }),
    )
    .optional(),
});
const catalogResponse = { status: 'use_fragment_catalog' } as const;

type SourceInput = Pick<
  WorkReadContext,
  'assertCurrent' | 'readSource' | 'traceTool'
> & {
  signal: AbortSignal;
  pageCharacters: number;
  maxReads?: number | undefined;
  reserveRead?(limit: number): Promise<boolean>;
  documents: {
    id: string;
    filename?: string;
    images?: string[];
    materialLocations?: readonly MaterialLocation[];
  }[];
  listSourceMetadata?: boolean;
  listSourceImages?(documentId: string): Promise<string[]>;
  completeCatalogs?: ReadonlySet<string>;
  preparedPage?(
    documentId: string,
    offset: number,
    text: string,
    toolCallId?: string,
  ):
    | Pick<
        z.infer<typeof sourcePageSchema>,
        'revision' | 'fragmentId' | 'totalLength' | 'sourceDelivery'
      >
    | undefined;
  material?: ReturnType<typeof createMaterialReadProof>;
  onSourcePage?(
    documentId: string,
    text: string,
    imagePath: string | null,
    toolCallId?: string,
  ): void;
};

function createWorkSourceTools(input: SourceInput) {
  const { signal } = input;
  const maxReads = input.maxReads ?? defaultMaxReads;
  let reads = 0;
  let denied = false;
  let lastRead: { key: string; count: number } | undefined;
  const readLimitReached = () => reads >= maxReads;
  const withHistory = async <T>(
    tool: string,
    args: object,
    execute: () => Promise<T>,
    historyOutput?: (result: T) => unknown,
  ) => {
    const payload = JSON.stringify({ tool, arguments: args });
    let result: T | typeof readLimitResponse | typeof repeatedReadResponse;
    let output: unknown;
    try {
      signal.throwIfAborted();
      await input.assertCurrent();
      // Permit retries after compaction and allow revisiting a range after
      // doing other work. Stop a model that keeps asking the identical read.
      if (input.completeCatalogs && immutableReads.has(tool)) {
        const address = Object.entries(args).filter(
          ([name]) => name !== 'materialFindings',
        );
        const key = JSON.stringify([tool, address]);
        lastRead = {
          key,
          count: lastRead?.key === key ? lastRead.count + 1 : 1,
        };
      } else {
        lastRead = undefined;
      }
      const repeats = (lastRead?.count ?? 0) > 3;
      const allowed =
        !repeats &&
        (input.reserveRead
          ? await input.reserveRead(maxReads)
          : !readLimitReached());
      if (allowed) reads++;
      else denied = true;
      if (allowed) {
        const executed = await execute();
        result = executed;
        output = historyOutput ? historyOutput(executed) : executed;
      } else {
        result = repeats ? repeatedReadResponse : readLimitResponse;
        output = result;
      }
      signal.throwIfAborted();
      await input.assertCurrent();
    } catch (error) {
      await input.traceTool?.({
        input: payload,
        output: null,
        status: 'failed',
        errorCode: 'TOOL_FAILED',
      });
      throw error;
    }
    await input.traceTool?.({
      input: payload,
      output: JSON.stringify(output),
      ...(result === repeatedReadResponse
        ? { status: 'failed', errorCode: 'CONTEXT_TOOL_REPEAT_LIMIT' }
        : result === readLimitResponse
          ? { status: 'failed', errorCode: 'CONTEXT_TOOL_LIMIT' }
          : { status: 'succeeded' }),
    });
    return result;
  };
  const readSource = createTool({
    id: 'read-work-source',
    description:
      'Прочитать текст или описание изображения только разрешённого исходника. Для imagePath=null читается текст; иначе точный путь изображения.',
    inputSchema: z.object({
      documentId: z.uuid(),
      imagePath: z.string().max(240).nullable().default(null),
      offset: z
        .number()
        .int()
        .min(0)
        .max(4 * 1024 * 1024)
        .default(0),
      ...input.material?.input,
    }),
    outputSchema: z.union([
      sourcePageSchema,
      readLimitSchema,
      z.object({ status: z.literal(catalogResponse.status) }),
    ]),
    execute: (args, context) => {
      const { documentId, imagePath, offset } = args;
      return withHistory(
        'read-work-source',
        { documentId, imagePath, offset },
        async () => {
          if (input.completeCatalogs?.has(documentId)) return catalogResponse;
          const source = await input.readSource(documentId, imagePath);
          const end = Math.min(source.length, offset + input.pageCharacters);
          const text = source.slice(offset, end);
          input.onSourcePage?.(
            documentId,
            text,
            imagePath,
            context.agent?.toolCallId,
          );
          const fragments =
            input.documents.find(({ id }) => id === documentId)
              ?.materialLocations ?? [];
          const unique = new Map<string, MaterialLocation | null>();
          for (const fragment of fragments) {
            const anchor =
              imagePath === null ? fragment.excerpt : fragment.imagePath;
            if (
              !anchor ||
              (imagePath === null
                ? !text.includes(anchor) ||
                  source.indexOf(anchor) !== source.lastIndexOf(anchor)
                : anchor !== imagePath)
            )
              continue;
            unique.set(anchor, unique.has(anchor) ? null : fragment);
          }
          const locations = [...unique.values()]
            .flatMap((fragment) =>
              fragment
                ? [
                    {
                      fragmentId: fragment.id,
                      page: fragment.page,
                      block: fragment.block,
                      excerpt: fragment.excerpt,
                    },
                  ]
                : [],
            )
            .slice(0, 6);
          if ('materialFindings' in args)
            input.material?.accept(args.materialFindings);
          input.material?.recordRead(
            context.agent?.toolCallId,
            documentId,
            text,
            locations,
          );
          return {
            text,
            nextOffset: end < source.length ? end : null,
            ...(imagePath === null &&
              input.preparedPage?.(
                documentId,
                offset,
                text,
                context.agent?.toolCallId,
              )),
            ...(locations.length && { locations }),
          };
        },
      );
    },
  });
  const listImages = createTool({
    id: 'list-work-source-images',
    description:
      'Узнать имя разрешённого исходника и точные пути его изображений для readSource. Остальные пути читать по nextOffset.',
    inputSchema: z.object({
      documentId: z.uuid(),
      offset: z.number().int().nonnegative().default(0),
    }),
    outputSchema: z.union([
      z.object({
        filename: z.string().nullable(),
        paths: z.array(z.string()),
        nextOffset: z.number().nullable(),
      }),
      readLimitSchema,
    ]),
    execute: ({ documentId, offset }) =>
      withHistory(
        'list-work-source-images',
        { documentId, offset },
        async () => {
          const document = input.documents.find(({ id }) => id === documentId);
          if (!document) throw new Error('SOURCE_NOT_ALLOWED');
          const images =
            (await input.listSourceImages?.(documentId)) ??
            document.images ??
            [];
          const pageSize = Math.max(1, Math.floor(input.pageCharacters / 250));
          const end = Math.min(images.length, offset + pageSize);
          return {
            filename: document.filename ?? null,
            paths: images.slice(offset, end),
            nextOffset: end < images.length ? end : null,
          };
        },
      ),
  });
  return {
    withHistory,
    readLimitReached,
    readLimitExceeded: () => denied,
    tools: {
      readSource,
      ...((input.listSourceMetadata ||
        input.documents.some(({ images }) => images?.length)) && {
        listImages,
      }),
    },
  };
}

export function createWorkReadTools(
  input: WorkReadContext &
    SourceInput & {
      encodeValue?: typeof encodeModelFieldValue;
      readExcludedObligations?(
        field: 'debts' | 'businessDebts',
      ): Promise<readonly unknown[]>;
      onFieldPage?(
        field: string,
        offset: number,
        nextOffset: number | null,
        toolCallId?: string,
      ): void;
    },
) {
  const { withHistory, tools, readLimitReached, readLimitExceeded } =
    createWorkSourceTools(input);
  const readField = createTool({
    id: 'read-work-field',
    description:
      'Прочитать актуальное поле работы, ручное решение, вопросы с основаниями и кандидатов. Большие значения читать по nextOffset.',
    inputSchema: z.object({
      field: fieldKeySchema,
      offset: z.number().int().min(0).max(2_000_000).default(0),
      ...input.material?.input,
    }),
    outputSchema: z.union([textPageSchema, readLimitSchema]),
    execute: (args, context) => {
      const { field, offset } = args;
      return withHistory('read-work-field', { field, offset }, async () => {
        const definition = input.fields.find(({ key }) => key === field);
        if (!definition) throw new Error('FIELD_NOT_ALLOWED');
        const facts = (await input.currentFacts?.()) ?? input.facts;
        const { encodeValue } = input;
        const candidatesForField = (candidates: typeof input.candidates) =>
          candidates
            .filter((candidate) => candidate.field === field)
            .map((candidate) =>
              encodeValue
                ? {
                    ...candidate,
                    value: encodeValue(candidate.value, definition),
                  }
                : candidate,
            );
        const text = JSON.stringify({
          definition,
          value: encodeValue
            ? encodeValue(facts.values[field] ?? null, definition)
            : facts.values[field],
          manual: facts.manual.includes(field),
          confirmed: facts.confirmed.includes(field),
          ...(facts.questions && {
            questions: facts.questions.filter(
              (question) => question.field === field,
            ),
          }),
          ...(facts.needsReview?.includes(field) && { needsReview: true }),
          ...(input.readExcludedObligations &&
            (field === 'debts' || field === 'businessDebts') && {
              excludedObligations: await input.readExcludedObligations(field),
            }),
          ...(field === 'employmentIncome' &&
            hasEmploymentFields(input.fields) && {
              employment: assessEmployment(
                facts.values,
                undefined,
                facts.needsReview,
              ),
            }),
          candidates: candidatesForField(input.candidates),
          savedCandidates: candidatesForField(facts.candidates),
        });
        const end = Math.min(text.length, offset + input.pageCharacters);
        const nextOffset = end < text.length ? end : null;
        input.onFieldPage?.(
          field,
          offset,
          nextOffset,
          context.agent?.toolCallId,
        );
        if ('materialFindings' in args)
          input.material?.accept(args.materialFindings);
        return { text: text.slice(offset, end), nextOffset };
      });
    },
  });
  return {
    tools: { readField, ...tools },
    withHistory,
    readLimitReached,
    readLimitExceeded,
  };
}
