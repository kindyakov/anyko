import { expect, test } from 'bun:test';

import { bflDraftFragment, withBflDraftAgent } from './support/bfl-draft-agent';

// A worker may claim a requeued order before the next GET. Hold its new
// provider request so the status check observes the revised attempt.
function holdRevisedRequest() {
  const started = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  return {
    async waitForStart() {
      const deadline = setTimeout(() => {
        started.reject(new Error('REVISED_PROVIDER_REQUEST_NOT_RECEIVED'));
      }, 20_000);
      try {
        await started.promise;
      } finally {
        clearTimeout(deadline);
      }
    },
    hold() {
      started.resolve(undefined);
      return release.promise;
    },
    release() {
      release.resolve(undefined);
    },
  };
}

test('a clarification replaces the pending answer for its order without changing a later order', () => {
  const startedA = Promise.withResolvers<undefined>();
  const releaseA = Promise.withResolvers<undefined>();
  const revisedA = holdRevisedRequest();
  const startedB = Promise.withResolvers<undefined>();
  const releaseB = Promise.withResolvers<undefined>();
  const clarification = 'Проверь только сведения о регистрации.';
  let phase = 'old';
  let documentId: string;
  return withBflDraftAgent(
    [bflDraftFragment('page.1', 'СтарыйОтвет', 'native', 1)],
    async ({ api, app, scope, workId, upload, finished }) => {
      const analyze = () =>
        api.workHttp.intake.analyzeWork(scope, {
          workId,
          correlationId: crypto.randomUUID(),
        });
      const clarify = (runId: string, userText: string, key: string) =>
        app.handle(
          new Request(
            `http://localhost/api/v1/workspaces/${scope.workspaceId}/works/${workId}/messages`,
            {
              method: 'POST',
              headers: {
                origin: api.workHttp.origin,
                'content-type': 'application/json',
                'idempotency-key': key,
              },
              body: JSON.stringify({ runId, userText }),
            },
          ),
        );
      documentId = await upload();
      const orderA = await analyze();
      try {
        await startedA.promise;
        const key = crypto.randomUUID();
        const accepted = await clarify(orderA, clarification, key);
        expect(accepted.status).toBe(202);
        expect(await accepted.json()).toEqual({
          runId: orderA,
          status: 'queued',
        });
        expect((await clarify(orderA, clarification, key)).status).toBe(202);
        releaseA.resolve(undefined);
        await revisedA.waitForStart();
        expect(
          (await api.workHttp.views.get(scope, workId)).agentRuns.map(
            ({ id, status }) => ({ id, status }),
          ),
        ).toEqual([{ id: orderA, status: 'running' }]);
      } finally {
        releaseA.resolve(undefined);
        revisedA.release();
      }
      expect(await finished(orderA)).toMatchObject({ status: 'succeeded' });
      const view = await api.workHttp.views.get(scope, workId);
      expect(view.facts.values.firstName).toBeNull();
      const timeline = await api.workHttp.chat.list(scope, {
        workId,
        page: 1,
        pageSize: 10,
      });
      expect(timeline.items).toMatchObject([
        { runId: orderA, clarifications: [clarification] },
      ]);

      phase = 'new';
      const orderB = await analyze();
      try {
        await startedB.promise;
        const late = await clarify(
          orderA,
          'Уточнение к первому поручению.',
          crypto.randomUUID(),
        );
        expect(late.status).toBe(409);
        expect(await late.json()).toMatchObject({
          error: { code: 'REVISION_CONFLICT' },
        });
        expect(
          (await api.workHttp.views.get(scope, workId)).agentRuns.map(
            ({ id, status }) => ({ id, status }),
          ),
        ).toEqual([{ id: orderB, status: 'running' }]);
      } finally {
        releaseB.resolve(undefined);
      }
      expect(await finished(orderB)).toMatchObject({ status: 'succeeded' });
    },
    {
      context: 131072,
      async calls({ messages }) {
        const payload = JSON.stringify(messages);
        if (phase === 'old') {
          phase = 'revised';
          startedA.resolve(undefined);
          await releaseA.promise;
          return [
            {
              name: 'applyDraftOperations',
              args: {
                changes: [
                  {
                    field: 'firstName',
                    value: 'СтарыйОтвет',
                    evidence: [
                      {
                        documentId,
                        fragmentId: 'page.1',
                        quote: 'СтарыйОтвет',
                      },
                    ],
                  },
                ],
              },
            },
          ];
        }
        if (phase === 'new') {
          expect(payload).not.toContain('Уточнение к первому поручению.');
          startedB.resolve(undefined);
          await releaseB.promise;
          return [];
        }
        await revisedA.hold();
        expect(payload).toContain(clarification);
        return [];
      },
    },
  )();
}, 60_000);

test('a saved address preserves 600 pages of coverage and gives the same order the difference to review the court', () => {
  const priorAddress = 'г. Синтетический, ул. Старая, д. 1';
  const revisedAddress = 'г. Синтетический, ул. Новая, д. 2';
  const courtName = 'Арбитражный суд тестовой области';
  const previousCourt = 'Прежний арбитражный суд';
  const sourceValue = (index: number) =>
    index === 0
      ? courtName
      : index === 1
        ? previousCourt
        : `Лист ${String(index + 1)}`;
  const fragments = Array.from({ length: 1000 }, (_, index) =>
    bflDraftFragment(
      `page.${String(index + 1)}`,
      sourceValue(index),
      'native',
      index + 1,
    ),
  );
  const priorAnswer = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const reconsider = holdRevisedRequest();
  let documentId: string;
  const batchSize = 32;
  const readPages = (from: number, to: number) =>
    Array.from({ length: Math.ceil((to - from) / batchSize) }, (_, batch) => {
      const start = from + batch * batchSize;
      return {
        name: 'readSourceBatch',
        args: {
          documentId,
          parts: fragments
            .slice(start, Math.min(to, start + batchSize))
            .map(({ id: fragmentId }) => ({ fragmentId })),
        },
      };
    });
  let call = 0;
  let revised = false;
  return withBflDraftAgent(
    fragments,
    async ({ api, scope, workId, upload, finished }) => {
      documentId = await upload();
      const { review, views, intake } = api.workHttp;
      const before = await views.get(scope, workId);
      await review.editValues(scope, {
        workId,
        revision: before.work.revision,
        values: { registrationAddress: priorAddress },
      });
      const runId = await intake.analyzeWork(scope, {
        workId,
        correlationId: crypto.randomUUID(),
      });
      try {
        await Promise.race([
          priorAnswer.promise,
          finished(runId).then((run) => {
            throw new Error(
              'DRAFT_DELIVERY_RETURNED_EARLY ' + JSON.stringify(run),
            );
          }),
        ]);
        const during = await views.get(scope, workId);
        const pages = during.sourceCoverage?.[0]?.pages;
        expect(pages).toHaveLength(1000);
        expect(
          pages?.filter(({ status }) => status !== 'prepared'),
        ).toHaveLength(600);
        await review.editValues(scope, {
          workId,
          revision: during.work.revision,
          values: { registrationAddress: revisedAddress },
        });
        release.resolve(undefined);
        await reconsider.waitForStart();
        expect(
          (await views.get(scope, workId)).agentRuns.map(({ id, status }) => ({
            id,
            status,
          })),
        ).toEqual([{ id: runId, status: 'running' }]);
      } finally {
        release.resolve(undefined);
        reconsider.release();
      }
      expect(await finished(runId)).toMatchObject({
        status: 'partial',
        errorCode: 'PROTECTED_DECISION',
      });
      const result = await views.get(scope, workId);
      expect(result.facts.values).toMatchObject({
        registrationAddress: revisedAddress,
        courtName,
      });
      expect(result.sourceCoverage?.[0]?.pages).toHaveLength(1000);
      expect(
        result.sourceCoverage?.[0]?.pages.filter(
          ({ status }) => status !== 'prepared',
        ),
      ).toHaveLength(600);
    },
    {
      context: 262144,
      async calls({ messages }) {
        const payload = JSON.stringify(messages);
        if (revised) {
          await reconsider.hold();
          expect(payload).toContain(priorAddress);
          expect(payload).toContain(revisedAddress);
          expect(payload).toContain('coverageContinuation');
          expect(payload).toContain('previousProposals');
          expect(payload).toContain(previousCourt);
          if (messages.some(({ role }) => role === 'tool')) return [];
          return [
            {
              name: 'applyDraftOperations',
              args: {
                changes: [
                  {
                    field: 'courtName',
                    value: courtName,
                    evidence: [
                      { documentId, fragmentId: 'page.1', quote: courtName },
                    ],
                  },
                ],
              },
            },
            {
              name: 'applyDraftOperations',
              args: {
                changes: [
                  { field: 'registrationAddress', value: priorAddress },
                ],
              },
            },
          ];
        }
        switch (call++) {
          case 0:
            return readPages(0, 160);
          case 1:
            return readPages(160, 320);
          case 2:
            return readPages(320, 480);
          case 3:
            return readPages(480, 600);
          case 4:
            return [
              {
                name: 'recordSourceResult',
                args: {
                  documentId,
                  fragmentIds: ['page.1'],
                  note: 'Записано по первой странице.',
                },
              },
            ];
          case 5:
            return [
              {
                name: 'applyDraftOperations',
                args: {
                  changes: [
                    {
                      field: 'courtName',
                      value: previousCourt,
                      evidence: [
                        {
                          documentId,
                          fragmentId: 'page.2',
                          quote: previousCourt,
                        },
                      ],
                    },
                  ],
                },
              },
            ];
          default:
            revised = true;
            priorAnswer.resolve(undefined);
            await release.promise;
            return [];
        }
      },
    },
  )();
}, 60_000);
