import { expect, test } from 'bun:test';

import { createChatSourceTools } from './chat-source-tools';

const documentId = 'c61f365a-412b-46e7-9efe-e5406b1a3b85';
const request = {
  documentId,
  fragmentId: 'table.1',
  firstRow: 2,
  rowCount: 2,
  program: 'print("synthetic calculation")',
};
const testOptions = {
  documents: [{ id: documentId, filename: 'returns.csv' }],
  pageCharacters: 1000,
  signal: new AbortController().signal,
  assertCurrent: () => Promise.resolve(),
};

test('the calculation receives selected rows and records the versioned copy', async () => {
  const traces: unknown[] = [];
  const { tools } = createChatSourceTools({
    ...testOptions,
    reader: {
      catalog: () =>
        Promise.resolve({
          revision: 3,
          truncated: false,
          fragments: [
            {
              id: 'table.1',
              kind: 'table',
              origin: 'native',
              position: 'A1:B3',
              rows: [
                [{ text: 'Operation' }, { text: 'Amount' }],
                [{ text: 'Payment' }, { text: '75.00' }],
                [{ text: 'Return' }, { text: '-20.00' }],
              ],
            },
          ],
        }),
      original: () => Promise.resolve({ kind: 'unavailable' }),
    },
    withHistory: async (_tool, _args, execute, historyOutput) => {
      const result = await execute();
      traces.push(historyOutput?.(result));
      return result;
    },
    calculate: (program, rows) => {
      expect(program).toEqual(request.program);
      expect(rows).toEqual([
        { row: 2, cells: ['Payment', '75.00'] },
        { row: 3, cells: ['Return', '-20.00'] },
      ]);
      return Promise.resolve({
        status: 'calculated',
        result: '55.00',
        excludedRows: [],
        environment: {
          image: 'pinned',
          protocol: 'anyko-python-table-v1',
          platform: 'linux/amd64',
          memory: '128m',
          timeoutMs: 1000,
          maxInputBytes: 262144,
          maxOutputBytes: 16384,
        },
      });
    },
  });
  const result = await tools.calculateTable?.execute?.(request, {});
  expect(result).toMatchObject({
    status: 'calculated',
    result: '55.00',
    source: { documentId, fragmentId: 'table.1', revision: 3 },
  });
  expect(result).not.toHaveProperty('rows');
  expect(traces).toEqual([
    expect.objectContaining({
      rows: [
        { row: 2, cells: ['Payment', '75.00'] },
        { row: 3, cells: ['Return', '-20.00'] },
      ],
      outcome: result,
    }),
  ]);
});

test('incomplete tables and out-of-scope documents do not start a calculation', async () => {
  const { tools } = createChatSourceTools({
    ...testOptions,
    reader: {
      catalog: (id) => {
        expect(id).toBe(documentId);
        return Promise.resolve({
          revision: 3,
          truncated: false,
          fragments: [
            {
              id: 'table.1',
              kind: 'table',
              origin: 'ocr',
              position: 'A1:B3',
              partial: true,
              rows: [[{ text: 'Missing rows' }]],
            },
          ],
        });
      },
      original: () => Promise.resolve({ kind: 'unavailable' }),
    },
    withHistory: (_tool, _args, execute) => execute(),
    calculate: () => {
      throw new Error('incomplete data reached the runner');
    },
  });
  const result = await tools.calculateTable?.execute?.(request, {});
  expect(result).toMatchObject({
    status: 'table_error',
    reason: 'incomplete_table',
  });
  const outsideWork = await tools.calculateTable?.execute?.(
    {
      ...request,
      documentId: '51c19568-dc0d-432b-98b0-a98680a5c85f',
    },
    {},
  );
  expect(outsideWork).toEqual({
    status: 'table_error',
    reason: 'fragment_not_allowed',
  });
});
