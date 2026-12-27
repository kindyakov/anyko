import { expect, test } from 'bun:test';

import { getWork, getWorkAgentHistory } from '@anyko/contracts/works';

import { bflDraftFragment, withBflDraftAgent } from './support/bfl-draft-agent';

const text = 'Материал для учебного поручения. Код АЛЬФА-752.';
let providerReceivedText = false;

test(
  'первичное поручение получает небольшой комплект целиком и показывает доставку отдельно от результата',
  withBflDraftAgent(
    [bflDraftFragment('page.1', text, 'native', 1)],
    async ({ api, app, scope, workId, upload, finished }) => {
      const documentId = await upload();
      const runId = await api.workHttp.intake.analyzeWork(scope, {
        workId,
        correlationId: crypto.randomUUID(),
      });
      expect(await finished(runId)).toMatchObject({
        status: 'succeeded',
        errorCode: null,
      });

      expect(providerReceivedText).toBe(true);
      const url = `http://localhost/api/v1/workspaces/${scope.workspaceId}/works/${workId}`;
      const response = await app.handle(new Request(url));
      expect(response.status).toBe(200);
      const view = getWork.response.schema.parse(await response.json());
      const history = await app.handle(
        new Request(`${url}/runs/${runId}/agent-history`),
      );
      expect(history.status).toBe(200);
      expect(
        getWorkAgentHistory.response.schema.parse(await history.json())
          .sourceCoverage,
      ).toEqual(view.sourceCoverage);
      expect(view.sourceCoverage).toEqual([
        {
          documentId,
          revision: 1,
          pages: [{ label: 'Страница 1', status: 'delivered' }],
          remainingTables: [],
          incompleteCatalog: false,
        },
      ]);
    },
    {
      context: 131072,
      calls(body) {
        providerReceivedText = JSON.stringify(body.messages).includes(text);
        return [];
      },
    },
  ),
);

const total = 'ИТОГО-75163';
const tableRows = [
  ...Array.from({ length: 60 }, (_, row) => [
    { text: String(row) + ' АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩ'.repeat(20) },
  ]),
  [{ text: total }],
];
let tableDocument = '';
let requests = 0;
let refusedClosures = 0;

test(
  'хвост большой таблицы остаётся непрочитанным при явно сохранённом результате другой страницы',
  withBflDraftAgent(
    [
      {
        id: 'table.1',
        kind: 'table',
        origin: 'native',
        position: { type: 'pdf', page: 1 },
        rows: tableRows,
      },
      bflDraftFragment(
        'page.2',
        'Другая страница: учебный код 82081.',
        'native',
        2,
      ),
      {
        id: 'table.3',
        kind: 'table',
        origin: 'native',
        position: { type: 'pdf', page: 3 },
        rows: [[{ text: 'Часть распознанной таблицы' }]],
        partial: true,
      },
    ],
    async ({ api, scope, workId, upload, finished }) => {
      tableDocument = await upload();
      const id = await api.workHttp.intake.analyzeWork(scope, {
        workId,
        correlationId: crypto.randomUUID(),
      });
      expect(await finished(id)).toMatchObject({ status: 'succeeded' });
      expect(refusedClosures).toBe(2);
      const { sourceCoverage, sourceChanges } = await api.workHttp.views.get(
        scope,
        workId,
      );
      expect(sourceChanges).toEqual({
        processed: 0,
        incomplete: 1,
        added: [],
        recognitionUpdated: [],
      });
      expect(sourceCoverage?.[0]?.incompleteCatalog).toBe(true);
      expect(sourceCoverage?.[0]?.pages).toEqual([
        { label: 'Страница 1', status: 'partially_delivered' },
        { label: 'Страница 2', status: 'processed' },
        { label: 'Страница 3', status: 'delivered' },
        { label: 'Подготовленный текст', status: 'prepared' },
      ]);
      expect(sourceCoverage?.[0]?.remainingTables).toEqual([
        expect.objectContaining({
          fragmentId: 'table.1',
          position: 'Страница 1',
        }),
        {
          fragmentId: 'table.3',
          position: 'Страница 3',
          remainingCharacters: 0,
          incomplete: true,
        },
      ]);
      expect(
        sourceCoverage?.[0]?.remainingTables[0]?.remainingCharacters,
      ).toBeGreaterThan(total.length);
    },
    {
      context: 131072,
      calls(body) {
        const payload = JSON.stringify(body.messages);
        expect(payload.includes(total)).toBe(false);
        const tools = body.tools?.map(({ function: tool }) => tool.name);
        expect(tools).toContain('readSourceBatch');
        expect(tools).toContain('recordSourceResult');
        switch (requests++) {
          case 0:
            return [
              {
                name: 'readSourceBatch',
                args: {
                  documentId: tableDocument,
                  parts: [
                    { fragmentId: 'page.2' },
                    { fragmentId: 'table.1' },
                    { fragmentId: 'table.3' },
                  ],
                  materialFindings: { bogus: true },
                },
              },
            ];
          case 1:
            expect(payload).toContain('82081');
            expect(payload).toContain('Часть распознанной таблицы');
            expect(payload).toContain('nextOffset');
            return ['table.1', 'table.3'].map((fragmentId) => ({
              name: 'recordSourceResult',
              args: {
                documentId: tableDocument,
                fragmentIds: [fragmentId],
                note: 'Пробный отчёт по неполной таблице.',
              },
            }));
          case 2:
            refusedClosures = body.messages.filter(
              ({ role, content }) =>
                role === 'tool' &&
                /SOURCE_NOT_COMPLETELY_DELIVERED|SOURCE_RECOGNITION_INCOMPLETE/u.test(
                  JSON.stringify(content),
                ),
            ).length;
            return [
              {
                name: 'recordSourceResult',
                args: {
                  documentId: tableDocument,
                  fragmentIds: ['page.2'],
                  note: 'Учебный код на второй странице прочитан.',
                  materialFindings: { bogus: true },
                },
              },
            ];
          case 3:
            return [
              {
                name: 'readSourceProgress',
                args: {
                  documentId: tableDocument,
                  materialFindings: { bogus: true },
                },
              },
            ];
          case 4:
            expect(payload).toContain(
              'Учебный код на второй странице прочитан.',
            );
            return [];
          default:
            return [];
        }
      },
    },
  ),
);

const note = 'Учебное решение о сумме сохранено с адресом para.1.';
let longDocument = '';
let modelSteps = 0;
let rotated = false;
const longFragments = Array.from({ length: 10 }, (_, index) =>
  bflDraftFragment(
    'para.' + String(index + 1),
    'PART-' +
      String(index + 1) +
      '-START ' +
      Array.from({ length: index === 0 ? 8 : 380 }, (_, part) =>
        Bun.hash(String(index * 380 + part)).toString(36),
      )
        .join(' ')
        .slice(0, 3900),
    'native',
    index + 1,
  ),
);

test(
  'новое окно получает цель, сохранённый результат и связанные вызовы без повторов чтения',
  withBflDraftAgent(
    longFragments,
    async ({ api, scope, workId, upload, finished }) => {
      longDocument = await upload();
      const id = await api.workHttp.intake.analyzeWork(scope, {
        workId,
        correlationId: crypto.randomUUID(),
      });
      expect(await finished(id)).toMatchObject({ status: 'succeeded' });
      expect(rotated).toBe(true);
      const view = await api.workHttp.views.get(scope, workId);
      expect(view.sourceCoverage?.[0]?.pages[0]?.status).toBe('processed');
    },
    {
      context: 131072,
      prompt: 13000,
      calls(body) {
        const payload = JSON.stringify(body.messages);
        if (payload.includes('coverageContinuation')) {
          expect(payload).toContain('Изучи все доступные материалы поручения');
          expect(payload).toContain(note);
          expect(payload.includes('PART-1-START')).toBe(false);
          const requested = body.messages.flatMap(
            ({ tool_calls }) => tool_calls?.map(({ id }) => id) ?? [],
          );
          const answered = body.messages.flatMap(({ tool_call_id }) =>
            tool_call_id ? [tool_call_id] : [],
          );
          expect(requested.length).toBeGreaterThan(0);
          expect(requested.sort()).toEqual(answered.sort());
          rotated = true;
          return [];
        }
        const turn = modelSteps++;
        if (turn === 0)
          return [
            {
              name: 'readSourceBatch',
              args: {
                documentId: longDocument,
                parts: [{ fragmentId: 'para.1' }],
              },
            },
          ];
        if (turn === 1)
          return [
            {
              name: 'recordSourceResult',
              args: { documentId: longDocument, fragmentIds: ['para.1'], note },
            },
          ];
        if (turn < 7)
          return [2, 3, 4, 5].map((index) => ({
            name: 'readSourceBatch',
            args: {
              documentId: longDocument,
              parts: [
                {
                  fragmentId: 'para.' + String(index),
                  offset: (turn - 2) * 500,
                },
              ],
            },
          }));
        return [];
      },
    },
  ),
);
