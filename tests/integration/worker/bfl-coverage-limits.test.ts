import { expect, test } from 'bun:test';

import { withBflDraftAgent } from './support/bfl-draft-agent';

let documentId = '';
let offset = 0;
let pages = 0;
let tailArrived = false;
let recording = false;
const tail = 'ПОСЛЕДНЯЯ СУММА 914013';
const table = {
  id: 'table.1',
  kind: 'table' as const,
  position: { type: 'pdf' as const, page: 1 },
  origin: 'native' as const,
  rows: [
    ...Array.from({ length: 200 }, (_, index) => [
      { text: `${String(index)} ${'0123456789'.repeat(39)}` },
    ]),
    [{ text: tail }],
  ],
};

test(
  'таблица свыше 80 тысяч знаков дочитывается по смещениям в узком окне',
  withBflDraftAgent(
    [table],
    async ({ api, scope, workId, upload, finished }) => {
      documentId = await upload();
      const id = await api.workHttp.intake.analyzeWork(scope, {
        workId,
        correlationId: crypto.randomUUID(),
      });
      expect(await finished(id)).toMatchObject({ status: 'succeeded' });
      expect(pages).toBeGreaterThan(24);
      expect(tailArrived).toBe(true);
      const view = await api.workHttp.views.get(scope, workId);
      expect(view.sourceCoverage?.[0]).toMatchObject({
        documentId,
        pages: [{ label: 'Страница 1', status: 'processed' }],
        remainingTables: [],
      });
    },
    {
      context: 131072,
      prompt: 13000,
      calls({ messages }) {
        const latest = messages.filter(({ role }) => role === 'tool').at(-1);
        const output = JSON.stringify(latest?.content ?? '');
        if (recording) {
          expect(output).toContain('processed');
          return [];
        }
        if (pages) {
          const next = /nextOffset\\?"\s*:\s*(\d+|null)/u.exec(output)?.[1];
          expect(next).toBeDefined();
          if (next === 'null') {
            tailArrived = output.includes(tail);
            recording = true;
            return [
              {
                name: 'recordSourceResult',
                args: {
                  documentId,
                  fragmentIds: ['table.1'],
                  note: 'Дочитал таблицу и нашёл итог.',
                },
              },
            ];
          }
          expect(Number(next)).toBeGreaterThan(offset);
          offset = Number(next);
        }
        pages++;
        return [
          {
            name: 'readTable',
            args: { documentId, fragmentId: 'table.1', offset },
          },
        ];
      },
    },
  ),
);

for (const { name, limits, repeat, errorCode, expectedCalls } of [
  {
    name: 'предел шагов',
    limits: { draftMaxModelCalls: 2 },
    repeat: false,
    errorCode: 'LLM_STEP_LIMIT',
    expectedCalls: 2,
  },
  {
    name: 'предел чтений',
    limits: { draftMaxReads: 1 },
    repeat: false,
    errorCode: 'LLM_READ_LIMIT',
    expectedCalls: 2,
  },
  {
    name: 'серия одинаковых чтений без продвижения',
    limits: {},
    repeat: true,
    errorCode: 'LLM_READ_LIMIT',
    expectedCalls: 4,
  },
  {
    name: 'предел физических вызовов',
    limits: { maxProviderCalls: 2 },
    repeat: false,
    errorCode: 'LLM_PROVIDER_CALL_LIMIT',
    expectedCalls: 2,
  },
]) {
  let limitedDocument = '';
  let limitedCalls = 0;
  test(
    `${name} оставляет видимый остаток таблицы и причину остановки`,
    withBflDraftAgent(
      [table],
      async ({ api, scope, workId, upload, finished }) => {
        limitedDocument = await upload();
        const id = await api.workHttp.intake.analyzeWork(scope, {
          workId,
          correlationId: crypto.randomUUID(),
        });
        expect(await finished(id)).toMatchObject({
          status: 'failed',
          errorCode,
        });
        expect(limitedCalls).toBe(expectedCalls);
        const view = await api.workHttp.views.get(scope, workId);
        const source = view.sourceCoverage?.[0];
        expect(source?.pages).toEqual([
          { label: 'Страница 1', status: 'partially_delivered' },
        ]);
        const remaining = source?.remainingTables[0];
        expect(remaining?.fragmentId).toBe('table.1');
        expect(remaining?.remainingCharacters).toBeGreaterThan(tail.length);
      },
      {
        context: 131072,
        prompt: 13000,
        ...limits,
        calls(body) {
          expect(JSON.stringify(body.messages)).not.toContain(tail);
          const offset = repeat ? 0 : limitedCalls * 3100;
          limitedCalls++;
          return [
            {
              name: 'readTable',
              args: {
                documentId: limitedDocument,
                fragmentId: 'table.1',
                offset,
              },
            },
          ];
        },
      },
    ),
  );
}
