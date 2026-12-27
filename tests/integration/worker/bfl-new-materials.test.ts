import { expect, test } from 'bun:test';

import { getWork, getWorkAgentHistory } from '@anyko/contracts/works';

import { bflDraftFragment, withBflDraftAgent } from './support/bfl-draft-agent';

const quote = 'Получатель корреспонденции: Семён';
const fragments = [bflDraftFragment('name.1', quote, 'native', 1)];

test.each([
  { status: 'processed', saveResults: true },
  { status: 'delivered', saveResults: false },
])(
  'дозагрузка двух файлов сохраняет состав, черновик и охват пяти ($status)',
  async ({ status, saveResults }) => {
    const included: string[] = [];
    await withBflDraftAgent(
      fragments,
      async ({ api, app, scope, workId, upload, checkingDraft, finished }) => {
        for (let count = 1; count <= 5; count++)
          included.push(await upload(`Материал-${String(count)}.pdf`));
        const added: string[] = [];
        checkingDraft(async () => {
          added.push(await upload('Новая справка.pdf'));
          added.push(await upload('Новая выписка.pdf'));
        });
        const runId = await api.workHttp.intake.analyzeWork(scope, {
          workId,
          correlationId: crypto.randomUUID(),
        });
        expect(await finished(runId)).toMatchObject({ status: 'succeeded' });
        const url = `http://localhost/api/v1/workspaces/${scope.workspaceId}/works/${workId}`;
        const response = await app.handle(new Request(url));
        expect(response.status).toBe(200);
        const view = getWork.response.schema.parse(await response.json());
        expect(view.documents).toHaveLength(7);
        const accepted = view.runs.find(({ id }) => id === runId);
        expect(accepted?.documentIds).toHaveLength(included.length);
        expect(new Set(accepted?.documentIds)).toEqual(new Set(included));
        expect(view.facts.values.firstName).toBe('Семён');
        expect(view.sourceCoverage).toHaveLength(5);
        expect(
          view.sourceCoverage?.flatMap(({ pages }) =>
            pages.map((page) => page.status),
          ),
        ).toEqual(Array.from({ length: 5 }, () => status));
        expect(view.sourceChanges).toEqual({
          processed: saveResults ? 5 : 0,
          ...(saveResults ? {} : { delivered: 5 }),
          added,
          recognitionUpdated: [],
        });
      },
      {
        context: 131072,
        calls(body) {
          if (body.messages.some(({ role }) => role === 'tool')) return [];
          const first = included[0];
          if (!first) throw new Error('DRAFT_SOURCE_NOT_READY');
          return [
            {
              name: 'applyDraftOperations',
              args: {
                changes: [
                  {
                    field: 'firstName',
                    value: 'Семён',
                    evidence: [
                      { documentId: first, fragmentId: 'name.1', quote },
                    ],
                  },
                ],
              },
            },
            ...(saveResults
              ? included.map((documentId) => ({
                  name: 'recordSourceResult',
                  args: {
                    documentId,
                    fragmentIds: ['name.1'],
                    note: 'Получатель подтверждён в этом источнике.',
                  },
                }))
              : []),
          ];
        },
      },
    )();
  },
);

let previousId: string;
let untouchedId: string;
let newId: string;
let previousSourceOpened = false;
let providerRequests = 0;

test(
  'явное поручение передаёт дозагрузку и разрешает отдельно открыть прежний источник',
  withBflDraftAgent(
    fragments,
    async ({ api, app, scope, workId, upload, finished }) => {
      previousId = await upload('Исходные сведения.pdf');
      untouchedId = await upload('Исходное приложение.pdf');
      const first = await api.workHttp.intake.analyzeWork(scope, {
        workId,
        correlationId: crypto.randomUUID(),
      });
      expect(await finished(first)).toMatchObject({ status: 'succeeded' });
      newId = await upload('Дополнительная выписка.pdf');
      expect(providerRequests).toBe(1);

      const url = `http://localhost/api/v1/workspaces/${scope.workspaceId}/works/${workId}/analyze`;
      const key = crypto.randomUUID();
      const request = () =>
        app.handle(
          new Request(url, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'idempotency-key': key,
              origin: api.workHttp.origin,
            },
            body: JSON.stringify({ intent: 'include-new' }),
          }),
        );
      const response = await request();
      expect(response.status).toBe(202);
      const accepted = (await response.json()) as { runId: string };
      expect(await finished(accepted.runId)).toMatchObject({
        status: 'succeeded',
      });
      expect(previousSourceOpened).toBe(true);
      const replay = await request();
      expect(replay.status).toBe(202);
      expect(await replay.json()).toEqual(accepted);
      const reviewed = await api.workHttp.views.get(scope, workId);
      expect(reviewed.sourceChanges).toEqual({
        processed: 0,
        delivered: 3,
        added: [],
        recognitionUpdated: [],
      });
      expect(
        reviewed.sourceCoverage?.find(
          ({ documentId }) => documentId === untouchedId,
        )?.pages[0]?.status,
      ).toBe('delivered');
      expect(
        reviewed.sourceCoverage?.find(
          ({ documentId }) => documentId === previousId,
        )?.pages[0]?.status,
      ).toBe('delivered');
      const history = await app.handle(
        new Request(
          url.replace(/analyze$/, `runs/${accepted.runId}/agent-history`),
        ),
      );
      expect(history.status).toBe(200);
      const run = getWorkAgentHistory.response.schema.parse(
        await history.json(),
      );
      expect(
        run.sourceCoverage?.find(({ documentId }) => documentId === previousId)
          ?.pages[0]?.status,
      ).toBe('partially_delivered');
    },
    {
      context: 131072,
      calls(body) {
        const payload = body.messages
          .map(({ content }) =>
            typeof content === 'string' ? content : JSON.stringify(content),
          )
          .join('\n');
        switch (providerRequests++) {
          case 0:
            expect(payload).toContain(previousId);
            expect(payload).not.toContain('materialChanges');
            return [];
          case 1:
            expect(payload).toContain(previousId);
            expect(payload).toContain(
              `"materialChanges":{"added":["${newId}"],"recognitionUpdated":[]}`,
            );
            return [
              {
                name: 'readSourceBatch',
                args: {
                  documentId: previousId,
                  parts: [{ fragmentId: 'name.1', offset: 10 }],
                },
              },
            ];
          default:
            previousSourceOpened = body.messages.some(
              ({ role, content }) =>
                role === 'tool' &&
                JSON.stringify(content).includes(quote.slice(10)),
            );
            return [];
        }
      },
    },
  ),
);
