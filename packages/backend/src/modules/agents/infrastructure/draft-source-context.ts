import { z } from 'zod';

import type { ProviderCallObserver } from '@anyko/llm';

import type { ChatSourceFragment, ChatSourceReader } from '../application/chat';
import type {
  DraftSourceCoverage,
  SourceDelivery,
} from '../application/source-coverage';
import type { WorkReadFacts } from '../schemas';

const request = z.object({
  messages: z.array(
    z.object({
      role: z.string().optional(),
      tool_call_id: z.string().optional(),
      content: z.unknown(),
    }),
  ),
});
const inlineMessage = z.object({
  context: z.object({
    inlineSources: z.array(
      z.object({
        documentId: z.uuid(),
        revision: z.number(),
        fragmentId: z.string(),
        text: z.string(),
      }),
    ),
  }),
});
const currentMessage = z.looseObject({
  context: z.looseObject({ inlineSources: z.unknown().optional() }),
});

export async function continueDraftWindow(input: {
  current: string;
  coverage: DraftSourceCoverage;
  facts(): Promise<WorkReadFacts>;
}) {
  const { current, coverage } = input;
  const message = currentMessage.parse(parseJson(current));
  const facts = await input.facts();
  const sources = coverage.progress();
  const notes = sources.flatMap(({ documentId, revision, notes }) =>
    notes.map((entry) => ({ documentId, revision, ...entry })),
  );
  const evidence = facts.candidates
    .filter(
      ({ field }) =>
        facts.values[field] !== null && facts.values[field] !== undefined,
    )
    .map(({ field, evidence }) => ({
      field,
      evidence: evidence.map(({ documentId, quote, fragment }) => ({
        documentId,
        quote,
        fragment,
      })),
    }));
  const decisions = [...new Set([...facts.manual, ...facts.confirmed])].map(
    (field) => ({
      field,
      value: facts.values[field],
    }),
  );
  const questions = facts.questions ?? [];
  const summaryQuestions = [
    ...questions.filter(({ resolved }) => !resolved),
    ...questions.filter(({ resolved }) => resolved),
  ].map(({ id, field, rowId, column, explanation, evidence, resolution }) => ({
    id,
    field,
    rowId,
    column,
    explanation: explanation.slice(0, 256),
    evidence: evidence.slice(0, 2).map(({ documentId, fragment, quote }) => ({
      documentId,
      fragment,
      quote: quote.slice(0, 160),
    })),
    resolution,
  }));
  function fit<T>(entries: T[], length: number) {
    const selected: T[] = [];
    for (const entry of entries) {
      length -= JSON.stringify(entry).length;
      if (length < 0) break;
      selected.push(entry);
    }
    return selected;
  }
  return JSON.stringify({
    ...message,
    context: {
      ...message.context,
      inlineSources: undefined,
      coverageContinuation: {
        decisions: fit(decisions, 1200),
        questions: fit(summaryQuestions, 1400),
        reviewFields: facts.needsReview ?? [],
        evidence: fit(evidence, 1000),
        sources: sources.map(
          ({ documentId, revision, pending, incompleteCatalog }) => ({
            documentId,
            revision,
            pending,
            incompleteCatalog,
          }),
        ),
        notes: fit(notes, 2600),
        followUp:
          'Продолжай поручение. Полные вопросы, основания и решения по полю читай через readField, остаток источника и заметки через readSourceProgress. При необходимости повторно открой фрагмент по адресу.',
      },
    },
  });
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export function sourceText(fragment: ChatSourceFragment) {
  return fragment.kind === 'table' && fragment.rows?.length
    ? JSON.stringify(fragment.rows)
    : (fragment.text ?? '');
}

const preparedTextId = 'prepared.markdown';

export async function prepareDraftSourceContext(input: {
  coverage: DraftSourceCoverage;
  reader: ChatSourceReader;
  readSource(documentId: string, imagePath: null): Promise<string>;
  documents: { id: string; filename: string; revision?: number }[];
  pageCharacters: number;
  inlineDocumentIds?: ReadonlySet<string>;
}) {
  const { coverage, reader, documents } = input;
  const resumed = coverage
    .progress()
    .some(({ deliveredParts }) => deliveredParts > 0);
  const inline: (SourceDelivery & {
    text: string;
    position: string;
    kind: ChatSourceFragment['kind'];
  })[] = [];
  let length = 0;
  let fits = !resumed;
  const prepared = new Map<string, { revision: number; length: number }>();
  const completeCatalogs = new Set<string>();
  for (const { id, revision: acceptedRevision } of documents) {
    const catalog = await reader.catalog(id);
    const revision = acceptedRevision ?? catalog?.revision;
    if (revision === undefined || (catalog && catalog.revision !== revision))
      continue;
    const fragments = catalog?.fragments ?? [];
    const incompleteCatalog =
      !catalog || catalog.truncated || !fragments.length;
    const canSupplement =
      incompleteCatalog || fragments.some(({ partial }) => partial);
    if (!canSupplement) completeCatalogs.add(id);
    const parts = fragments.map((fragment) => {
      const { id: fragmentId, position, kind, origin, partial } = fragment;
      const text = sourceText(fragment);
      const part = {
        fragmentId,
        position,
        kind,
        origin,
        ...(partial !== undefined && { partial }),
        length: text.length,
      };
      if (text && fits && (input.inlineDocumentIds?.has(id) ?? true)) {
        const item = {
          documentId: id,
          revision,
          fragmentId,
          position,
          kind,
          from: 0,
          to: text.length,
          text,
        };
        length += JSON.stringify(item).length;
        fits = length <= input.pageCharacters;
        if (fits) inline.push(item);
      }
      return part;
    });
    if (canSupplement) {
      const { length } = await input.readSource(id, null);
      if (length) {
        prepared.set(id, { revision, length });
        parts.push({
          fragmentId: preparedTextId,
          position: 'Подготовленный текст',
          kind: 'text',
          origin: 'unverified',
          // A Markdown range does not certify the completeness of the OCR.
          partial: true,
          length,
        });
      }
    }
    await coverage.prepare({
      documentId: id,
      revision,
      incompleteCatalog,
      parts,
    });
  }
  const inlineSources = fits ? inline : [];
  const receipts = new Map<
    string,
    { token: string; deliveries: SourceDelivery[] }
  >();
  function record(
    toolCallId: string | undefined,
    deliveries: SourceDelivery[],
  ) {
    if (!toolCallId || !deliveries.length) return undefined;
    const token = crypto.randomUUID();
    receipts.set(toolCallId, { token, deliveries });
    return token;
  }
  return {
    inlineSources,
    resumed,
    completeCatalogs,
    record,
    preparedPage: (
      documentId: string,
      offset: number,
      text: string,
      toolCallId?: string,
    ) => {
      const source = prepared.get(documentId);
      if (!source) return undefined;
      return {
        revision: source.revision,
        fragmentId: preparedTextId,
        totalLength: source.length,
        sourceDelivery: record(
          toolCallId,
          text
            ? [
                {
                  documentId,
                  revision: source.revision,
                  fragmentId: preparedTextId,
                  from: offset,
                  to: offset + text.length,
                },
              ]
            : [],
        ),
      };
    },
    observe(observe: ProviderCallObserver | undefined): ProviderCallObserver {
      return async (payload) => {
        if (!observe)
          throw new Error('DRAFT_COVERAGE_REQUIRES_PROVIDER_HISTORY');
        const reservation = await observe(payload);
        const parsed = request.safeParse(parseJson(payload));
        const embedded =
          parsed.data?.messages.flatMap(({ role, content }) =>
            role === 'user'
              ? (inlineMessage.safeParse(parseJson(content)).data?.context
                  .inlineSources ?? [])
              : [],
          ) ?? [];
        const inlineDelivered = inlineSources.filter((part) =>
          embedded.some(
            ({ documentId, revision, fragmentId, text }) =>
              documentId === part.documentId &&
              revision === part.revision &&
              fragmentId === part.fragmentId &&
              text === part.text,
          ),
        );
        const delivered =
          parsed.data?.messages.flatMap(({ role, tool_call_id, content }) => {
            if (role !== 'tool' || !tool_call_id) return [];
            const receipt = receipts.get(tool_call_id);
            return receipt &&
              content !== undefined &&
              JSON.stringify(content).includes(receipt.token)
              ? receipt.deliveries
              : [];
          }) ?? [];
        return {
          ...reservation,
          async acceptResponse() {
            await reservation.acceptResponse?.();
            await coverage.delivered([...inlineDelivered, ...delivered]);
          },
        };
      };
    },
  };
}
