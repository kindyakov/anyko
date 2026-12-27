import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

import {
  chatCitationSchema,
  type ChatSourceFragment,
} from '../application/chat';

import {
  type createIsolatedCalculation,
  maxCalculationInputBytes,
} from './isolated-calculation';
import type { createWorkReadTools } from './work-read-tools';

export function createCalculationTool(input: {
  calculate: ReturnType<typeof createIsolatedCalculation>;
  withHistory: ReturnType<typeof createWorkReadTools>['withHistory'];
  findFragment(
    this: void,
    request: { documentId: string; fragmentId: string },
  ): Promise<
    | {
        fragment: ChatSourceFragment;
        revision: number;
      }
    | undefined
  >;
  cite(
    this: void,
    documentId: string,
    revision: number,
    fragment: ChatSourceFragment,
  ): string;
  assertCurrent: () => Promise<void>;
  signal: AbortSignal;
}) {
  const { calculate, withHistory, findFragment, cite } = input;
  return createTool({
    id: 'calculate-work-table',
    description:
      'Исследовательский расчёт по строкам одной таблицы. Используй по поручению о расчёте. firstRow начинается с 1 внутри fragmentId, rowCount включает заголовки только если они нужны. Напиши Python, который читает rows (список объектов row, cells) и печатает один JSON вида {"result":..., "excludedRows":[{"row":3,"reason":"дубль"}]}. Объясни итог, исходные строки и исключения. Расчёт сам не даёт основания для подстановки.',
    inputSchema: chatCitationSchema
      .pick({ documentId: true, fragmentId: true })
      .strict()
      .extend({
        firstRow: z.number().int().min(1).max(100_000),
        rowCount: z.number().int().min(1).max(1000),
        program: z.string().min(1).max(8000),
      }),
    execute: async (args) => {
      const { documentId, fragmentId, firstRow, rowCount, program } = args;
      const recorded = await withHistory(
        'calculate-work-table',
        args,
        async () => {
          const found = await findFragment(args);
          if (!found)
            return {
              outcome: {
                status: 'table_error',
                reason: 'fragment_not_allowed',
              },
            };
          const { fragment, revision } = found;
          const source = {
            documentId,
            fragmentId,
            revision,
            firstRow,
            rowCount,
            origin: fragment.origin,
            link: cite(documentId, revision, fragment),
          };
          const end = firstRow - 1 + rowCount;
          if (
            fragment.kind !== 'table' ||
            fragment.partial ||
            fragment.origin === 'unverified' ||
            fragment.origin === 'unread' ||
            !fragment.rows?.length
          )
            return {
              outcome: {
                status: 'table_error',
                reason: 'incomplete_table',
                source,
              },
            };
          if (fragment.rows.length < end)
            return {
              outcome: { status: 'table_error', reason: 'row_range', source },
            };
          const rows = fragment.rows
            .slice(firstRow - 1, end)
            .map((cells, index) => ({
              row: firstRow + index,
              cells: cells.map(({ text }) => text),
            }));
          if (
            Buffer.byteLength(JSON.stringify({ program, rows })) >
            maxCalculationInputBytes
          )
            return {
              outcome: {
                status: 'table_error',
                reason: 'input_limit',
                source,
              },
            };
          await input.assertCurrent();
          input.signal.throwIfAborted();
          const result = await calculate(program, rows, input.signal);
          return { outcome: { ...result, source }, rows };
        },
        (result) => result,
      );
      return 'outcome' in recorded ? recorded.outcome : recorded;
    },
  });
}
