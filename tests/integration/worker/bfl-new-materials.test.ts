import { expect, test } from 'bun:test';

import { getWork, getWorkAgentHistory } from '@anyko/contracts/works';

import { bflDraftFragment, withBflDraftAgent } from './support/bfl-draft-agent';

const quote = 'Получатель корреспонденции: Семён';
const fragments = [bflDraftFragment('name.1', quote, 'native', 1)];

test(
  'дозагрузка двух файлов не меняет поручение на пяти и сохраняет публикацию',
  withBflDraftAgent(
    fragments,
    async ({
      api,
      app,
      scope,
      workId,
      upload,
      configure,
      checkingDraft,
      finished,
    }) => {
      const first = await upload('Первый.pdf');
      for (let count = 2; count <= 5; count++)
        await upload(`Материал-${String(count)}.pdf`);
      configure(
        [
          {
            changes: [
              {
                field: 'firstName',
                value: 'Семён',
                evidence: [{ documentId: first, fragmentId: 'name.1', quote }],
              },
            ],
          },
        ],
        ['applied'],
      );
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
      expect(
        view.runs.find(({ id }) => id === runId)?.documentIds,
      ).toHaveLength(5);
      expect(view.facts.values.firstName).toBe('Семён');
      expect(view).toMatchObject({
        sourceChanges: { processed: 5, added, recognitionUpdated: [] },
      });
    },
  ),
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
        processed: 3,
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
