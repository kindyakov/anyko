import { expect, test } from 'bun:test';

import { z } from 'zod';

import { brandDocumentId } from '../../../packages/backend/src/platform/ids';

import { withDraftRecovery } from './scenarios/draft-recovery-fixture';
import {
  decisionIds,
  followingDecisionIds,
  leadingScanQuestion,
  recoveryAnswer,
  scanBalanceQuote,
  scanQuote,
} from './scenarios/draft-recovery-provider';

test(
  'an unfinished provider response cannot change the working draft',
  withDraftRecovery(async (fixture) => {
    const work = await fixture.draft();
    fixture.provider.configure(work.sourceId, { interrupted: true });
    const runId = await work.send();
    await fixture.dispatch();
    expect(fixture.provider.calls).toHaveLength(1);
    expect(await work.turn(runId)).toMatchObject({
      status: 'failed',
      answer: null,
    });
    const after = await work.view();
    expect(after.work.revision).toBe(work.base.work.revision);
    expect(after.facts.values.debts).toEqual(work.base.facts.values.debts);
    expect(
      (await work.history(runId)).items.filter(({ kind }) => kind === 'tool'),
    ).toEqual([]);
  }),
  60_000,
);

test(
  'a free visual question does not verify a scanned contract number',
  withDraftRecovery(async (fixture) => {
    const work = await fixture.draft();
    fixture.provider.configure(work.sourceId, {
      readScan: true,
      leadingPrompt: true,
    });
    const runId = await work.send();
    await fixture.dispatch();

    expect(JSON.stringify(fixture.provider.visualRequests)).toContain(
      leadingScanQuestion,
    );
    expect(await work.turn(runId)).toMatchObject({
      status: 'partial',
      errorCode: 'SCAN_REPEAT_REQUIRED',
    });
    const current = await work.view();
    expect(current.facts.values.debts).toEqual([
      { name: 'Банк 1' },
      { name: 'Банк 2' },
      { name: 'Банк 3' },
      { name: 'Банк 4' },
    ]);
    expect(current.facts.questions).toMatchObject([{ field: 'debts' }]);
  }),
  60_000,
);

test(
  'a recovered worker sends all five outcomes to the next model request and publishes once',
  withDraftRecovery(async (fixture) => {
    const work = await fixture.draft();
    fixture.provider.configure(work.sourceId, { readScan: true });
    const runId = await work.send();
    const restoreLease = await fixture.loseLeaseAfter(runId, 3);
    try {
      await fixture.dispatch();
      expect(
        (await work.history(runId)).items.filter(({ kind }) => kind === 'tool'),
      ).toHaveLength(4);
      expect((await work.view()).work.revision).toBe(work.base.work.revision);
      expect(fixture.provider.calls).toHaveLength(2);
      expect(fixture.provider.visionCalls()).toBe(1);
      const visionInput = JSON.stringify(fixture.provider.visualRequests);
      expect(visionInput).toContain('Дословно перепиши читаемый текст');
      expect(visionInput).not.toContain('SYN-005');
      expect(visionInput).not.toContain('Внеси пять банков в черновик.');
      const read = fixture.provider.calls[1]?.find(
        ({ role }) => role === 'tool',
      );
      expect(read?.tool_call_id).toBe('read-original-fixture');
      expect(z.string().parse(read?.content)).toContain(scanQuote);
    } finally {
      await restoreLease();
    }

    await fixture.restart();
    await fixture.reconcile();
    await fixture.dispatch();
    expect(fixture.provider.calls).toHaveLength(3);
    const results = fixture.provider.calls[2]?.filter(
      ({ role }) => role === 'tool',
    );
    expect(results?.map(({ tool_call_id }) => tool_call_id)).toEqual(
      decisionIds,
    );
    const outcomes = results?.map(({ tool_call_id, content }) => ({
      callId: z.string().parse(tool_call_id),
      outcome: z
        .object({
          status: z.enum(['applied', 'rejected', 'unchanged']),
          errorCode: z.string().optional(),
          createdRows: z.record(z.string(), z.uuid()).optional(),
        })
        .parse(JSON.parse(z.string().parse(content))),
    }));
    expect(outcomes?.map(({ outcome }) => outcome)).toMatchObject(
      decisionIds.map(() => ({ status: 'applied' })),
    );
    const rowIds = outcomes?.map(({ callId, outcome }) =>
      z.uuid().parse(outcome.createdRows?.['debts/new:' + callId]),
    );
    const after = await work.view();
    expect(after.work.revision).toBe(work.base.work.revision + 1);
    expect(after.facts.obligations?.debts?.rows.map(({ id }) => id)).toEqual(
      rowIds,
    );
    expect(after.facts.values.debts).toMatchObject([
      { name: 'Банк 1' },
      { name: 'Банк 2' },
      { name: 'Банк 3' },
      { name: 'Банк 4' },
      { name: 'Банк 5', contractNumber: 'SYN-005' },
    ]);
    expect(await work.turn(runId)).toMatchObject({
      status: 'succeeded',
      answer: recoveryAnswer,
    });
    expect(await work.send()).toBe(runId);
    const redeliver = fixture.deliveries.get(runId);
    if (!redeliver) throw new Error('DRAFT_DELIVERY_EXPECTED');
    await redeliver();
    await fixture.reconcile();
    await fixture.dispatch();
    expect(fixture.provider.calls).toHaveLength(3);
    expect(fixture.provider.visionCalls()).toBe(1);
    expect(
      (await work.revisions()).items.filter(
        ({ author }) => author.kind === 'agent',
      ),
    ).toHaveLength(1);
    expect(
      (await work.history(runId)).items.filter(({ kind }) => kind === 'tool'),
    ).toHaveLength(6);
  }),
  60_000,
);
test(
  'a resumed second batch receives its own outcomes and all current row addresses',
  withDraftRecovery(async (fixture) => {
    const work = await fixture.draft();
    fixture.provider.configure(work.sourceId, { multipleBatches: true });
    const runId = await work.send();
    const restoreLease = await fixture.loseLeaseAfter(runId, 8);
    try {
      await fixture.dispatch();
      expect(fixture.provider.calls).toHaveLength(2);
      expect(
        (await work.history(runId)).items.filter(({ kind }) => kind === 'tool'),
      ).toHaveLength(8);
      expect((await work.view()).work.revision).toBe(work.base.work.revision);
    } finally {
      await restoreLease();
    }

    await fixture.restart();
    await fixture.reconcile();
    await fixture.dispatch();

    expect(fixture.provider.calls).toHaveLength(3);
    const resumed = fixture.provider.calls[2] ?? [];
    expect(
      resumed
        .filter(({ role }) => role === 'tool')
        .map(({ tool_call_id }) => tool_call_id),
    ).toEqual(followingDecisionIds);
    const user = resumed.filter(({ role }) => role === 'user').at(-1);
    const { context } = z
      .object({
        context: z.object({
          obligationRows: z.object({ debts: z.array(z.uuid()) }),
        }),
      })
      .parse(JSON.parse(z.string().parse(user?.content)));
    const after = await work.view();
    expect(context.obligationRows.debts).toHaveLength(10);
    expect(after.facts.obligations?.debts?.rows.map(({ id }) => id)).toEqual(
      context.obligationRows.debts,
    );
    expect(after.facts.values.debts).toEqual(
      Array.from({ length: 10 }, (_, index) => ({
        name: 'Банк ' + String(index + 1),
      })),
    );
    expect(after.work.revision).toBe(work.base.work.revision + 1);
    expect(await work.turn(runId)).toMatchObject({ status: 'succeeded' });
  }),
  60_000,
);

test(
  'a resumed draft with a different revision leaves the lawyer’s change in place',
  withDraftRecovery(async (fixture) => {
    const work = await fixture.draft();
    fixture.provider.configure(work.sourceId);
    const runId = await work.send();
    const restoreLease = await fixture.loseLeaseAfter(runId, 3);
    try {
      await fixture.dispatch();
    } finally {
      await restoreLease();
    }
    await fixture.api.workHttp.review.editValues(fixture.scope, {
      workId: work.workId,
      revision: work.base.work.revision,
      values: { firstName: 'Вручную' },
    });
    const edited = await work.view();
    await fixture.reconcile();
    await fixture.dispatch();
    expect(await work.turn(runId)).toMatchObject({
      status: 'failed',
      errorCode: 'REVISION_CONFLICT',
      answer: null,
    });
    expect(fixture.provider.calls).toHaveLength(1);
    expect((await work.view()).work.revision).toBe(edited.work.revision);
    expect((await work.view()).facts.values).toMatchObject({
      firstName: 'Вручную',
    });
    expect(
      (await work.revisions()).items.filter(
        ({ author }) => author.kind === 'agent',
      ),
    ).toEqual([]);
  }),
  60_000,
);

test(
  'a resumed draft cannot use a detached source',
  withDraftRecovery(async (fixture) => {
    const work = await fixture.draft();
    fixture.provider.configure(work.sourceId);
    const runId = await work.send();
    const restoreLease = await fixture.loseLeaseAfter(runId, 3);
    try {
      await fixture.dispatch();
    } finally {
      await restoreLease();
    }
    await fixture.api.workHttp.intake.removeDocument(fixture.scope, {
      workId: work.workId,
      documentId: brandDocumentId(work.sourceId),
      revision: work.base.work.revision,
    });
    await fixture.reconcile();
    await fixture.dispatch();
    await fixture.cleanup();
    expect(await work.turn(runId)).toBeUndefined();
    expect(fixture.provider.calls).toHaveLength(1);
    const after = await work.view();
    expect(after.documents).toEqual([]);
    expect(after.facts.values.debts).toEqual(work.base.facts.values.debts);
  }),
  60_000,
);

test(
  'a resumed draft does not publish after the author loses access',
  withDraftRecovery(async (fixture) => {
    const work = await fixture.draft();
    fixture.provider.configure(work.sourceId);
    const runId = await work.send();
    const restoreLease = await fixture.loseLeaseAfter(runId, 3);
    try {
      await fixture.dispatch();
    } finally {
      await restoreLease();
    }
    await fixture.db.membership.delete({
      where: {
        workspaceId_userId: {
          workspaceId: fixture.workspaceId,
          userId: fixture.userId,
        },
      },
    });
    try {
      await fixture.reconcile();
      await fixture.dispatch();
      expect(await work.turn(runId)).toMatchObject({
        status: 'failed',
        errorCode: 'FORBIDDEN',
        answer: null,
      });
      expect(fixture.provider.calls).toHaveLength(1);
      expect((await work.view()).work.revision).toBe(work.base.work.revision);
    } finally {
      await fixture.db.membership.create({
        data: {
          workspaceId: fixture.workspaceId,
          userId: fixture.userId,
          role: 'owner',
        },
      });
    }
  }),
  60_000,
);
test(
  'a late complete response from the former worker cannot alter the draft',
  withDraftRecovery(async (fixture) => {
    const started = Promise.withResolvers<undefined>();
    const resume = Promise.withResolvers<undefined>();
    const work = await fixture.draft();
    fixture.provider.configure(work.sourceId, {
      beforeDecision: async () => {
        started.resolve(undefined);
        await resume.promise;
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
      await fixture.db.run.update({
        where: { id: runId },
        data: { leaseUntil: new Date(0) },
      });
      await fixture.reconcile();
    } finally {
      resume.resolve(undefined);
      await delivering;
    }
    expect(fixture.provider.calls).toHaveLength(1);
    expect(await work.turn(runId)).toMatchObject({
      status: 'queued',
      answer: null,
    });
    expect(
      (await work.history(runId)).items.filter(({ kind }) => kind === 'tool'),
    ).toEqual([]);
    expect((await work.view()).work.revision).toBe(work.base.work.revision);
  }),
  60_000,
);

test(
  'a conflicting scan shows both readings and the lawyer can keep the draft without a model',
  withDraftRecovery(async (fixture) => {
    const work = await fixture.draft();
    fixture.provider.configure(work.sourceId, {
      readScan: true,
      scanText: 'Договор № SYN-008',
      scanCost: 0.012,
    });
    const runId = await work.send();
    await fixture.dispatch();

    expect(await work.turn(runId)).toMatchObject({
      status: 'partial',
      errorCode: 'SCAN_REPEAT_REQUIRED',
    });
    const current = await work.view();
    expect(current.facts.values.debts).toEqual([
      { name: 'Банк 1' },
      { name: 'Банк 2' },
      { name: 'Банк 3' },
      { name: 'Банк 4' },
    ]);
    const question = current.facts.questions?.[0];
    expect(question).toMatchObject({
      field: 'debts',
      evidence: [
        {
          documentId: work.sourceId,
          quote: scanQuote,
          scanCheck: {
            status: 'different',
            first: 'ocr',
            reads: [{ text: 'Договор № SYN-008', costs: [0.012] }],
          },
        },
      ],
    });
    if (!question) throw new Error('DRAFT_QUESTION_EXPECTED');
    const requests = fixture.provider.calls.length;
    const visionCalls = fixture.provider.visionCalls();
    await fixture.api.workHttp.review.resolveQuestion(fixture.scope, {
      workId: work.workId,
      revision: current.work.revision,
      questionId: question.id,
      action: 'keep',
    });

    expect((await work.view()).facts.questions).toEqual([]);
    expect((await work.revisions()).items[0]).toMatchObject({
      author: { kind: 'lawyer' },
    });
    expect(fixture.provider.calls).toHaveLength(requests);
    expect(fixture.provider.visionCalls()).toBe(visionCalls);
  }),
  60_000,
);

test(
  'one neutral reading verifies a contract number, amount and balance date in the same scan',
  withDraftRecovery(async (fixture) => {
    const work = await fixture.draft();
    fixture.provider.configure(work.sourceId, {
      readScan: true,
      readBalance: true,
    });
    const runId = await work.send();
    await fixture.dispatch();

    expect(await work.turn(runId)).toMatchObject({ status: 'succeeded' });
    expect(fixture.provider.visionCalls()).toBe(1);
    const prompt = JSON.stringify(fixture.provider.visualRequests);
    for (const requisite of [
      'номер договора',
      'сумма задолженности',
      'дата, на которую указана задолженность',
    ]) {
      expect(prompt).toContain(requisite);
    }
    for (const priorText of [
      'SYN-005',
      '700 руб.',
      '01.12.2026',
      'Внеси пять банков в черновик.',
    ]) {
      expect(prompt).not.toContain(priorText);
    }
    const current = await work.httpView();
    expect(current.facts.values.debts).toMatchObject([
      { name: 'Банк 1' },
      { name: 'Банк 2' },
      { name: 'Банк 3' },
      { name: 'Банк 4' },
      {
        name: 'Банк 5',
        contractNumber: 'SYN-005',
        amount: '700.00',
        amountDate: '01.12.2026',
      },
    ]);
    const row = current.facts.obligations?.debts?.rows.at(-1);
    expect(row?.manual).toEqual([]);
    for (const [requisite, quote] of Object.entries({
      contractNumber: scanQuote,
      amount: scanBalanceQuote,
      amountDate: scanBalanceQuote,
    })) {
      expect(row?.cellEvidence?.[requisite]).toMatchObject([
        {
          documentId: work.sourceId,
          scanCheck: {
            status: 'matching',
            first: 'ocr',
            reads: [{ text: quote, costs: [null], shared: true }],
          },
        },
      ]);
    }

    await fixture.api.workHttp.intake.removeDocument(fixture.scope, {
      workId: work.workId,
      documentId: brandDocumentId(work.sourceId),
      revision: current.work.revision,
    });
    await fixture.cleanup();
    expect(JSON.stringify(await work.httpView())).not.toContain('SYN-005');
    expect(JSON.stringify(await work.revisions())).not.toContain('SYN-005');
  }),
  60_000,
);

test(
  'a vision failure leaves the contract unknown and keeps the local reading visible',
  withDraftRecovery(async (fixture) => {
    const work = await fixture.draft();
    fixture.provider.configure(work.sourceId, {
      readScan: true,
      visionUnavailable: true,
    });
    const runId = await work.send();
    await fixture.dispatch();

    expect(await work.turn(runId)).toMatchObject({
      status: 'partial',
      errorCode: 'SCAN_REPEAT_REQUIRED',
    });
    const current = await work.httpView();
    expect(current.facts.values.debts).toEqual([
      { name: 'Банк 1' },
      { name: 'Банк 2' },
      { name: 'Банк 3' },
      { name: 'Банк 4' },
    ]);
    expect(current.facts.questions?.[0]?.evidence).toMatchObject([
      {
        quote: scanQuote,
        scanCheck: {
          status: 'unavailable',
          first: 'ocr',
          reads: [{ text: null, costs: [null] }],
        },
      },
    ]);
  }),
  60_000,
);

test(
  'the passport number and registration stamp each have two readings on a photographed spread',
  withDraftRecovery(async (fixture) => {
    const work = await fixture.draft('identity');
    fixture.provider.configure(work.sourceId, { readIdentity: true });
    const runId = await work.send();
    await fixture.dispatch();

    expect(await work.turn(runId)).toMatchObject({ status: 'succeeded' });
    expect(fixture.provider.visionCalls()).toBe(1);
    const current = await work.httpView();
    expect(current.facts.values).toMatchObject({
      documentNumber: '00 01 000002',
      registrationAddress: 'г. Тестовый, ул. Синтетическая, д. 4',
    });
    expect(current.facts.manual).not.toContain('documentNumber');
    expect(current.facts.manual).not.toContain('registrationAddress');
    for (const field of ['documentNumber', 'registrationAddress']) {
      expect(
        current.facts.candidates.find((candidate) => candidate.field === field),
      ).toMatchObject({
        selected: true,
        evidence: [
          {
            documentId: work.sourceId,
            scanCheck: { first: 'ocr', status: 'matching' },
          },
        ],
      });
    }
  }),
  60_000,
);
