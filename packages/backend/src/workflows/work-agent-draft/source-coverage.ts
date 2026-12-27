import { z } from 'zod';

import type { DraftSourceCoverage } from '../../modules/agents';
import type { WorkAttempt } from '../../modules/processing';
import type { Tx } from '../../platform/transactions';
import type { WorkDependencies } from '../work-dependencies';
import { workLockKey } from '../work-guards';

const range = z.tuple([
  z.number().int().nonnegative(),
  z.number().int().positive(),
]);
const sourceState = z.object({
  documentId: z.uuid(),
  revision: z.number().int().positive(),
  incompleteCatalog: z.boolean(),
  parts: z.array(
    z.object({
      fragmentId: z.string(),
      position: z.string(),
      kind: z.enum(['text', 'table', 'image', 'gap']),
      origin: z.enum(['native', 'ocr', 'unverified', 'unread']),
      partial: z.boolean().optional(),
      length: z.number().int().nonnegative(),
      delivered: z.array(range),
      note: z.string().optional(),
    }),
  ),
});
type SourceState = z.infer<typeof sourceState>;

function completelyDelivered(part: SourceState['parts'][number]) {
  const first = part.delivered[0];
  return first !== undefined && first[0] === 0 && first[1] === part.length;
}

function mergeRanges(
  ranges: readonly [number, number][],
  next: [number, number],
) {
  const merged: [number, number][] = [];
  for (const [from, to] of [...ranges, next].sort(([a], [b]) => a - b)) {
    const previous = merged.at(-1);
    if (previous && from <= previous[1])
      previous[1] = Math.max(to, previous[1]);
    else merged.push([from, to]);
  }
  return merged;
}

export function projectSourceCoverage(
  values: readonly unknown[],
  sources: readonly { id: string; ocrRevision?: number | null }[],
) {
  const current = new Map(
    sources.map(({ id, ocrRevision }) => [id, ocrRevision]),
  );
  return values
    .map((value) => sourceState.parse(value))
    .filter(({ documentId, revision }) => {
      const expected = current.get(documentId);
      return (
        current.has(documentId) &&
        (expected === undefined || expected === revision)
      );
    })
    .map(({ documentId, revision, parts, incompleteCatalog }) => {
      const pages = new Map<string, SourceState['parts']>();
      for (const part of parts) {
        const page = pages.get(part.position);
        if (page) page.push(part);
        else pages.set(part.position, [part]);
      }
      return {
        documentId,
        revision,
        incompleteCatalog,
        pages: [...pages].map(([label, material]) => ({
          label,
          ...(material.some(({ kind }) => kind === 'gap') &&
            material.some(({ length }) => length > 0) && {
              hasUnreadableParts: true as const,
            }),
          status: material.every(({ length }) => length === 0)
            ? ('unreadable' as const)
            : material.every(({ note, partial }) => note && !partial)
              ? ('processed' as const)
              : material.every(completelyDelivered)
                ? ('delivered' as const)
                : material.some(({ delivered }) => delivered.length)
                  ? ('partially_delivered' as const)
                  : ('prepared' as const),
        })),
        remainingTables: parts.flatMap(
          ({ fragmentId, kind, position, length, delivered, partial }) => {
            if (kind !== 'table') return [];
            const remainingCharacters =
              length -
              delivered.reduce((count, [from, to]) => count + to - from, 0);
            return remainingCharacters > 0 || partial
              ? [
                  {
                    fragmentId,
                    position,
                    remainingCharacters,
                    incomplete: Boolean(partial),
                  },
                ]
              : [];
          },
        ),
      };
    });
}

export async function createDraftSourceCoverage(
  deps: WorkDependencies,
  input: {
    attempt: WorkAttempt;
    signal: AbortSignal;
    assertCurrent(): Promise<void>;
    authorize(tx: Tx): Promise<unknown>;
  },
): Promise<DraftSourceCoverage> {
  const { attempt, signal } = input;
  const { workspaceId, workId, id, agentControl } = attempt.run;
  const changes = agentControl?.materialChanges;
  const changedDocuments =
    changes &&
    new Set([
      ...changes.added,
      ...changes.recognitionUpdated.map(({ documentId }) => documentId),
    ]);
  const saved = await deps.processing.internal.sourceCoverage(
    workspaceId,
    workId,
    id,
  );
  const documents = new Map(
    saved.map((value) => {
      const state = sourceState.parse(value);
      return [state.documentId, state];
    }),
  );
  function save(changes: SourceState[]) {
    if (!changes.length) return Promise.resolve();
    return deps.locks.run(
      workLockKey(workspaceId, workId),
      async () => {
        await input.assertCurrent();
        await attempt.write(async (tx, write) => {
          await input.authorize(tx);
          for (const state of changes) {
            await write.step({
              stage: 'source-coverage',
              status: 'running',
              documentId: state.documentId,
              output: {
                version: 1,
                sourceDigest: '',
                candidates: [],
                visuals: [],
                sourceCoverage: z.json().parse(state),
              },
            });
          }
          await deps.works
            .in(tx)
            .internal.event(workspaceId, workId, 'processing.changed');
        }, signal);
        for (const state of changes) documents.set(state.documentId, state);
      },
      signal,
    );
  }
  let queued = Promise.resolve();
  function serialize<T>(apply: () => Promise<T>) {
    const result = queued.then(apply);
    queued = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  return {
    prepare: ({ documentId, revision, incompleteCatalog, parts }) =>
      serialize(async () => {
        const previous = documents.get(documentId);
        const current = previous?.revision === revision ? previous : undefined;
        const known = new Set(
          current?.parts.map(({ fragmentId }) => fragmentId),
        );
        const newParts = parts
          .filter(({ fragmentId }) => !known.has(fragmentId))
          .map((part) => ({ ...part, delivered: [] }));
        if (
          current?.incompleteCatalog === incompleteCatalog &&
          !newParts.length
        )
          return;
        const state = {
          documentId,
          revision,
          incompleteCatalog,
          parts: [...(current?.parts ?? []), ...newParts],
        };
        // Индексируем прежние материалы для инструментов, но сохраняем их новый охват после чтения.
        if (changedDocuments && !changedDocuments.has(documentId))
          documents.set(documentId, state);
        else await save([state]);
      }),
    delivered: (deliveries) =>
      serialize(async () => {
        const updates = new Map<string, SourceState>();
        for (const delivery of deliveries) {
          const { documentId, revision, fragmentId, from, to } = delivery;
          const previous = updates.get(documentId) ?? documents.get(documentId);
          if (!previous || previous.revision !== revision || from >= to)
            continue;
          const part = previous.parts.find(
            (part) => part.fragmentId === fragmentId,
          );
          if (
            !part ||
            to > part.length ||
            part.delivered.some(([start, end]) => start <= from && end >= to)
          )
            continue;
          const updated = {
            ...part,
            delivered: mergeRanges(part.delivered, [from, to]),
          };
          updates.set(documentId, {
            ...previous,
            parts: previous.parts.map((item) =>
              item === part ? updated : item,
            ),
          });
        }
        await save([...updates.values()]);
      }),
    process: ({ documentId, fragmentIds, note }) =>
      serialize(async () => {
        const current = documents.get(documentId);
        if (!current) return 'not_delivered';
        const selection = new Set(fragmentIds);
        const parts = current.parts.filter(({ fragmentId }) =>
          selection.has(fragmentId),
        );
        if (
          parts.length !== selection.size ||
          !parts.every(completelyDelivered)
        )
          return 'not_delivered';
        if (parts.some(({ partial }) => partial))
          return 'incomplete_recognition';
        if (parts.every((part) => part.note === note)) return 'processed';
        await save([
          {
            ...current,
            parts: current.parts.map((part) =>
              selection.has(part.fragmentId) ? { ...part, note } : part,
            ),
          },
        ]);
        return 'processed';
      }),
    remaining(documentId, offset, limit) {
      const current = documents.get(documentId);
      if (!current) return undefined;
      const unfinished = current.parts.filter(
        ({ note, partial }) => !note || partial,
      );
      const end = offset + limit;
      return {
        parts: unfinished.slice(offset, end).map((part) => ({
          fragmentId: part.fragmentId,
          position: part.position,
          totalLength: part.length,
          received: part.delivered,
          unreadable: part.length === 0,
          incomplete: Boolean(part.partial),
        })),
        nextOffset: end < unfinished.length ? end : null,
      };
    },
    progress: () =>
      [...documents.values()].map(
        ({ documentId, revision, parts, incompleteCatalog }) => ({
          documentId,
          revision,
          incompleteCatalog,
          deliveredParts: parts.filter(({ delivered }) => delivered.length)
            .length,
          pending: parts.filter(({ note, partial }) => !note || partial).length,
          notes: parts.flatMap(({ fragmentId, note }) =>
            note ? [{ fragmentId, note }] : [],
          ),
        }),
      ),
  };
}
