import { expect, test } from 'bun:test';

import { brandDocumentId } from '../../../packages/backend/src/platform/ids';

import { withDraftRecovery } from './scenarios/draft-recovery-fixture';
import {
  waitQuestion,
  waitRemaining,
} from './scenarios/draft-recovery-provider';

test(
  'stopping an accepted order fences a late model reply and requires explicit continuation',
  withDraftRecovery(async (fixture) => {
    const work = await fixture.draft();
    const started = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    const cancelled = Promise.withResolvers<undefined>();
    fixture.provider.configure(work.sourceId, {
      beforeDecision: async (signal) => {
        signal?.addEventListener(
          'abort',
          () => {
            cancelled.resolve(undefined);
          },
          {
            once: true,
          },
        );
        started.resolve(undefined);
        await release.promise;
      },
    });
    const runId = await work.send();
    const { lifecycle } = fixture.api.workHttp;
    const target = { workId: work.workId, runId };
    const delivering = fixture.dispatch(true);
    try {
      await Promise.race([
        started.promise,
        delivering.then(() => {
          throw new Error('DRAFT_DELIVERY_RETURNED_EARLY');
        }),
      ]);
      await lifecycle.stop(fixture.scope, target);
      await Promise.race([
        cancelled.promise,
        Bun.sleep(4000).then(() => {
          throw new Error('DRAFT_PROVIDER_WAS_NOT_CANCELLED');
        }),
      ]);
      expect(await work.turn(runId)).toMatchObject({
        status: 'stopped',
        answer: null,
      });
    } finally {
      release.resolve(undefined);
      await delivering;
    }
    await fixture.restart();
    await fixture.reconcile();
    const redeliver = fixture.deliveries.get(runId);
    if (!redeliver) throw new Error('DRAFT_DELIVERY_EXPECTED');
    await redeliver();
    await fixture.dispatch();

    expect(fixture.provider.calls).toHaveLength(1);
    expect((await work.view()).work.revision).toBe(work.base.work.revision);
    expect((await work.turn(runId))?.answer).toBeNull();

    await lifecycle.resume(fixture.scope, {
      ...target,
      revision: work.base.work.revision,
    });
    await fixture.dispatch();
    expect((await work.view()).work.revision).toBe(work.base.work.revision + 1);
    expect(await work.turn(runId)).toMatchObject({ status: 'succeeded' });
  }),
  60_000,
);

test(
  'возобновление пересмотра сохраняет принятые изменения после новой дозагрузки',
  withDraftRecovery(async (fixture) => {
    const work = await fixture.draft();
    const { intake, lifecycle } = fixture.api.workHttp;
    const upload = (filename: string) =>
      intake.uploadDocument(fixture.scope, {
        workId: work.workId,
        filename,
        bytes: new TextEncoder().encode('%PDF-1.7\nSynthetic ' + filename),
        correlationId: crypto.randomUUID(),
        requestKey: crypto.randomUUID(),
      });
    fixture.provider.configure(work.sourceId);
    const original = await intake.analyzeWork(fixture.scope, {
      workId: work.workId,
      correlationId: crypto.randomUUID(),
    });
    await fixture.dispatch();
    expect(await work.turn(original)).toMatchObject({ status: 'succeeded' });

    const addition = await upload('Запланированная выписка.pdf');
    await fixture.dispatch();
    const runId = await intake.analyzeWork(fixture.scope, {
      workId: work.workId,
      intent: 'include-new',
      correlationId: crypto.randomUUID(),
    });
    const target = { workId: work.workId, runId };
    await lifecycle.stop(fixture.scope, target);
    await lifecycle.resume(fixture.scope, {
      ...target,
      revision: (await work.view()).work.revision,
    });
    const followUpStart = fixture.provider.calls.length;
    const extra = await upload('После возобновления.pdf');
    await fixture.dispatch();
    expect(await work.turn(runId)).toMatchObject({ status: 'succeeded' });
    const requests = fixture.provider.calls.slice(followUpStart);
    const message = requests[0]?.find(({ role }) => role === 'user')?.content;
    expect(message).toContain(
      `"materialChanges":{"added":["${addition.id}"],"recognitionUpdated":[]}`,
    );
    expect(message).toContain(work.sourceId);
    expect(message).not.toContain(extra.id);
    expect((await work.view()).sourceChanges).toEqual({
      processed: 0,
      delivered: 2,
      added: [extra.id],
      recognitionUpdated: [],
    });
  }),
  60_000,
);

test(
  'a blocking question saves progress and frees the worker for an explicit saved-revision release',
  withDraftRecovery(async (fixture) => {
    const work = await fixture.draft();
    fixture.provider.configure(work.sourceId, { waitForLawyer: true });
    const runId = await work.send();
    await fixture.dispatch();

    expect(await work.turn(runId)).toMatchObject({ status: 'waiting' });
    const paused = await work.view();
    expect(paused.agentRuns).toMatchObject([
      {
        id: runId,
        wait: { question: waitQuestion, remaining: waitRemaining },
      },
    ]);
    expect(paused.facts.values.debts).toEqual(work.base.facts.values.debts);
    expect(paused.work.revision).toBe(work.base.work.revision);
    expect(paused.generations).toHaveLength(0);
    expect(fixture.provider.calls).toHaveLength(1);

    const generationId = await fixture.api.workHttp.generation.startGeneration(
      fixture.scope,
      {
        workId: work.workId,
        revision: paused.work.revision,
        referenceDate: paused.fillingContext?.referenceDate,
        correlationId: crypto.randomUUID(),
      },
    );
    await fixture.restart();
    await fixture.reconcile();
    await fixture.dispatch();
    expect(fixture.provider.calls).toHaveLength(1);
    expect((await work.view()).generations).toMatchObject([
      {
        id: generationId,
        revision: paused.work.revision,
        status: 'succeeded',
      },
    ]);

    const answer = 'Пятый договор подтверждён юристом.';
    await fixture.api.workHttp.lifecycle.resume(fixture.scope, {
      workId: work.workId,
      runId,
      revision: paused.work.revision,
      answer,
    });
    await fixture.dispatch();
    expect(fixture.provider.calls).toHaveLength(2);
    expect(JSON.stringify(fixture.provider.calls[1])).toContain(answer);
    expect(await work.turn(runId)).toMatchObject({ status: 'succeeded' });
    expect((await work.view()).work.revision).toBe(paused.work.revision + 1);
  }),
  60_000,
);

test(
  'OCR may finish after stop without starting the accepted analysis',
  withDraftRecovery(async (fixture) => {
    const work = await fixture.draft('contract', { prepareSource: false });
    fixture.provider.configure(work.sourceId);
    const runId = await fixture.api.workHttp.intake.analyzeWork(fixture.scope, {
      workId: work.workId,
      correlationId: crypto.randomUUID(),
    });
    expect((await work.view()).agentRuns).toMatchObject([
      { id: runId, status: 'queued', waitingForSources: true },
    ]);
    const key = crypto.randomUUID();
    expect((await work.sendLifecycle(runId, 'stop', key)).status).toBe(200);
    await fixture.dispatch();
    await fixture.restart();
    await fixture.reconcile();
    await fixture.cleanup();
    await fixture.dispatch();
    const stopped = await work.view();
    expect(stopped.documents[0]?.readyRevision).toBeGreaterThan(0);
    expect(stopped.agentRuns).toMatchObject([{ id: runId, status: 'stopped' }]);
    expect(fixture.provider.calls).toHaveLength(0);

    const revision = stopped.work.revision;
    await fixture.api.workHttp.review.editValues(fixture.scope, {
      workId: work.workId,
      revision,
      values: { firstName: 'Вручную' },
    });
    const resumeKey = crypto.randomUUID();
    const stale = await work.sendLifecycle(runId, 'resume', resumeKey, {
      revision,
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      error: { code: 'REVISION_CONFLICT' },
    });
    const fresh = await work.view();
    const command = { revision: fresh.work.revision };
    const accepted = await work.sendLifecycle(
      runId,
      'resume',
      resumeKey,
      command,
    );
    expect(accepted.status).toBe(202);
    expect(await accepted.json()).toEqual({ runId, status: 'queued' });
    expect((await work.sendLifecycle(runId, 'stop', key)).status).toBe(200);
    expect((await work.view()).agentRuns).toMatchObject([
      { id: runId, status: 'queued' },
    ]);

    await fixture.reconcile();
    await fixture.cleanup();
    await fixture.dispatch();
    expect(
      (await work.view()).runs.find(({ id }) => id === runId),
    ).toMatchObject({ status: 'succeeded' });
    expect((await work.view()).facts.values).toMatchObject({
      firstName: 'Вручную',
    });
    expect(fixture.provider.calls.length).toBeGreaterThan(0);
    expect(
      (await work.sendLifecycle(runId, 'resume', resumeKey, command)).status,
    ).toBe(202);
  }),
  60_000,
);

test(
  'legacy work keeps its analysis status without the pilot order controls',
  withDraftRecovery(async (fixture) => {
    const work = await fixture.draft('contract', {
      prepareSource: false,
      packageVersion: 'bfl-bankruptcy-v15',
    });
    const runId = await fixture.api.workHttp.intake.analyzeWork(fixture.scope, {
      workId: work.workId,
      correlationId: crypto.randomUUID(),
    });
    const before = await work.httpView();
    expect(before.runs).toMatchObject([{ id: runId, status: 'queued' }]);
    expect(before.agentRuns).toEqual([]);

    const stopped = await work.sendLifecycle(
      runId,
      'stop',
      crypto.randomUUID(),
    );
    expect(await stopped.json()).toMatchObject({
      error: { code: 'INVALID_WORK_INPUT' },
    });
    const resumed = await work.sendLifecycle(
      runId,
      'resume',
      crypto.randomUUID(),
      {
        revision: before.work.revision,
      },
    );
    expect(await resumed.json()).toMatchObject({
      error: { code: 'INVALID_WORK_INPUT' },
    });
    expect((await work.httpView()).runs).toMatchObject([
      { id: runId, status: 'queued' },
    ]);
  }),
  60_000,
);

test(
  'detaching a source aborts the active order and removes its context before replay',
  withDraftRecovery(async (fixture) => {
    const work = await fixture.draft();
    const { intake, views } = fixture.api.workHttp;
    const target = {
      workId: work.workId,
      documentId: brandDocumentId(work.sourceId),
    };
    const source = () =>
      views.source(fixture.scope, target.workId, target.documentId);
    expect(await source()).toBeDefined();
    const started = Promise.withResolvers<undefined>();
    const released = Promise.withResolvers<undefined>();
    const cancelled = Promise.withResolvers<undefined>();
    fixture.provider.configure(work.sourceId, {
      readScan: true,
      beforeDecision: async (signal) => {
        if (fixture.provider.calls.length !== 3) return;
        signal?.addEventListener(
          'abort',
          () => {
            cancelled.resolve(undefined);
          },
          { once: true },
        );
        started.resolve(undefined);
        await released.promise;
      },
    });
    const runId = await work.send();
    const delivering = fixture.dispatch(true);
    try {
      await Promise.race([
        started.promise,
        delivering.then(() => {
          throw new Error('DRAFT_DELIVERY_RETURNED_EARLY');
        }),
      ]);
      expect(fixture.provider.visionCalls()).toBe(1);
      expect(
        (await work.history(runId)).items.some(
          ({ kind, status }) => kind === 'tool' && status === 'succeeded',
        ),
      ).toBe(true);
      await intake.removeDocument(fixture.scope, {
        ...target,
        revision: (await work.view()).work.revision,
      });
      expect(await source().catch((error: unknown) => error)).toMatchObject({
        code: 'NOT_FOUND',
      });
      expect(
        await work.history(runId).catch((error: unknown) => error),
      ).toMatchObject({
        code: 'CLEANUP_PENDING',
      });
      await Promise.race([
        cancelled.promise,
        Bun.sleep(4000).then(() => {
          throw new Error('DETACHED_DRAFT_PROVIDER_WAS_NOT_CANCELLED');
        }),
      ]);
    } finally {
      released.resolve(undefined);
      await delivering;
    }
    await fixture.restart();
    await fixture.reconcile();
    const redeliver = fixture.deliveries.get(runId);
    if (!redeliver) throw new Error('DRAFT_DELIVERY_EXPECTED');
    await redeliver();
    await fixture.dispatch();
    expect(fixture.provider.calls).toHaveLength(3);
    await fixture.cleanup();
    await redeliver();

    expect(await work.view()).toMatchObject({
      cleanupPending: false,
      documents: [],
      session: null,
    });
    expect((await work.view()).facts.values.debts).toEqual(
      work.base.facts.values.debts,
    );
    expect(await work.turn(runId)).toBeUndefined();
    expect(
      await work.history(runId).catch((error: unknown) => error),
    ).toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(fixture.provider.calls).toHaveLength(3);
  }),
  60_000,
);
