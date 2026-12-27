import { expect, test } from 'bun:test';

import { bflDraftFragment, withBflDraftAgent } from './support/bfl-draft-agent';

let originalDocument = '';
let originalStep = 0;
const originalText = 'Маркер нативного исходника 190521.';

test(
  'текст из нативного оригинала учитывается после передачи модели',
  withBflDraftAgent(
    [
      bflDraftFragment('page.1', originalText, 'native', 1),
      bflDraftFragment('page.2', 'Другой текст. '.repeat(280), 'native', 2),
    ],
    async ({ api, scope, workId, upload, finished }) => {
      originalDocument = await upload();
      const id = await api.workHttp.intake.analyzeWork(scope, {
        workId,
        correlationId: crypto.randomUUID(),
      });
      expect(await finished(id)).toMatchObject({ status: 'succeeded' });
      const view = await api.workHttp.views.get(scope, workId);
      expect(view.sourceCoverage?.[0]?.pages).toEqual([
        { label: 'Страница 1', status: 'delivered' },
        { label: 'Страница 2', status: 'prepared' },
      ]);
    },
    {
      context: 131072,
      prompt: 13000,
      calls(body) {
        const payload = JSON.stringify(body.messages);
        if (originalStep++ === 0) {
          expect(payload).not.toContain(originalText);
          return [
            {
              name: 'readOriginal',
              args: {
                documentId: originalDocument,
                fragmentId: 'page.1',
                question: 'Прочитай исходный текст.',
              },
            },
          ];
        }
        expect(payload).toContain(originalText);
        return [];
      },
    },
  ),
);

test(
  'сбой сохранения фактической доставки не завершает первичное поручение успехом',
  withBflDraftAgent(
    [bflDraftFragment('page.1', originalText, 'native', 1)],
    async ({ api, scope, workId, upload, finished }) => {
      await upload();
      const id = await api.workHttp.intake.analyzeWork(scope, {
        workId,
        correlationId: crypto.randomUUID(),
      });
      expect(await finished(id)).toMatchObject({
        status: 'failed',
        errorCode: 'LLM_HISTORY_UNAVAILABLE',
      });
      const view = await api.workHttp.views.get(scope, workId);
      expect(view.sourceCoverage?.[0]?.pages).toEqual([
        { label: 'Страница 1', status: 'prepared' },
      ]);
    },
    {
      context: 131072,
      failCoverageDelivery: true,
      calls(body) {
        expect(JSON.stringify(body.messages)).toContain(originalText);
        return [];
      },
    },
  ),
);

let reviewDocument = '';
let reviewStep = 0;
const question = 'Уточнить имя по синтетической анкете 630062.';
const quote = 'В анкете указано имя Мария.';
const reviewFragments = [
  bflDraftFragment('name', quote, 'native', 1),
  ...Array.from({ length: 8 }, (_, index) =>
    bflDraftFragment(
      'text.' + String(index + 1),
      Array.from({ length: 650 }, (_, word) =>
        Bun.hash(String(index * 650 + word)).toString(36),
      )
        .join(' ')
        .slice(0, 3900),
      'native',
      index + 2,
    ),
  ),
];

test(
  'при переполнении смешанной группы модель получает исход правки и вопрос с основанием в новом окне',
  withBflDraftAgent(
    reviewFragments,
    async ({ api, scope, workId, upload, finished }) => {
      reviewDocument = await upload();
      const id = await api.workHttp.intake.analyzeWork(scope, {
        workId,
        correlationId: crypto.randomUUID(),
      });
      expect(await finished(id)).toMatchObject({ status: 'succeeded' });
      const { facts } = await api.workHttp.views.get(scope, workId);
      expect(
        facts.questions?.some(({ explanation }) => explanation === question),
      ).toBe(true);
    },
    {
      context: 131072,
      prompt: 13000,
      calls(body) {
        switch (reviewStep++) {
          case 0:
            return [
              {
                name: 'readSourceBatch',
                args: {
                  documentId: reviewDocument,
                  parts: [{ fragmentId: 'name' }],
                },
              },
            ];
          case 1:
            return [
              ...reviewFragments.slice(1).map(({ id }) => ({
                name: 'readSourceBatch',
                args: {
                  documentId: reviewDocument,
                  parts: [{ fragmentId: id }],
                },
              })),
              {
                name: 'applyDraftOperations',
                args: {
                  changes: [
                    {
                      field: 'firstName',
                      question,
                      proposed: 'Мария',
                      evidence: [
                        {
                          documentId: reviewDocument,
                          fragmentId: 'name',
                          quote,
                        },
                      ],
                    },
                  ],
                },
              },
            ];
          case 2: {
            const user = body.messages.filter(({ role }) => role === 'user');
            expect(JSON.stringify(user)).toContain('coverageContinuation');
            expect(JSON.stringify(user)).toContain(question);
            expect(JSON.stringify(user)).toContain(quote);
            const outputs = body.messages.filter(({ role }) => role === 'tool');
            expect(JSON.stringify(outputs)).toContain('applied');
            return [{ name: 'readField', args: { field: 'firstName' } }];
          }
          default: {
            const output = body.messages
              .filter(({ role }) => role === 'tool')
              .at(-1);
            expect(JSON.stringify(output)).toContain(question);
            expect(JSON.stringify(output)).toContain(quote);
            return [];
          }
        }
      },
    },
  ),
);

let incompleteDocument = '';
let incompleteStep = 0;
const tail = 'Последняя строка за границей индекса 776910.';

test(
  'подготовленный текст дочитывается при обрезанном каталоге, неполная таблица остаётся открытой',
  withBflDraftAgent(
    [
      {
        id: 'table.1',
        kind: 'table',
        origin: 'native',
        position: { type: 'pdf', page: 1 },
        rows: [[{ text: 'Часть таблицы' }]],
        partial: true,
      },
    ],
    async ({ api, scope, workId, upload, finished }) => {
      incompleteDocument = await upload();
      const id = await api.workHttp.intake.analyzeWork(scope, {
        workId,
        correlationId: crypto.randomUUID(),
      });
      expect(await finished(id)).toMatchObject({ status: 'succeeded' });
      const view = await api.workHttp.views.get(scope, workId);
      expect(view.sourceCoverage?.[0]).toMatchObject({
        documentId: incompleteDocument,
        revision: 1,
        incompleteCatalog: true,
        remainingTables: [
          { fragmentId: 'table.1', incomplete: true, remainingCharacters: 0 },
        ],
      });
      expect(view.sourceCoverage?.[0]?.pages).toContainEqual({
        label: 'Подготовленный текст',
        status: 'delivered',
      });
    },
    {
      context: 131072,
      markdown: '| Часть таблицы |\n' + tail,
      truncated: true,
      calls(body) {
        const payload = JSON.stringify(body.messages);
        switch (incompleteStep++) {
          case 0:
            expect(payload).not.toContain(tail);
            return [
              {
                name: 'readSource',
                args: { documentId: incompleteDocument, imagePath: null },
              },
            ];
          case 1:
            expect(payload).toContain(tail);
            return [
              {
                name: 'recordSourceResult',
                args: {
                  documentId: incompleteDocument,
                  fragmentIds: ['table.1'],
                  note: 'Проба закрыть неполную таблицу.',
                },
              },
            ];
          default:
            expect(payload).toContain('SOURCE_RECOGNITION_INCOMPLETE');
            return [];
        }
      },
    },
  ),
);
