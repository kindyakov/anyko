import { expect, test } from 'bun:test';

import { getWorkAgentHistory } from '@anyko/contracts/works';

import { brandDocumentId } from '../../../packages/backend/src/platform/ids';

import { withDraftRecovery } from './scenarios/draft-recovery-fixture';
import {
  scanBalanceQuote,
  scanQuote,
} from './scenarios/draft-recovery-provider';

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

test(
  'a readable original does not replace missing local OCR as the second observation',
  withDraftRecovery(async (fixture) => {
    const work = await fixture.draft('unread');
    fixture.provider.configure(work.sourceId, { readScan: true });
    const runId = await work.send();
    await fixture.dispatch();

    expect(await work.turn(runId)).toMatchObject({
      status: 'partial',
      errorCode: 'SCAN_REPEAT_REQUIRED',
    });
    expect(fixture.provider.visionCalls()).toBe(1);
    const current = await work.httpView();
    expect(current.facts.values.debts).toEqual([
      { name: 'Банк 1' },
      { name: 'Банк 2' },
      { name: 'Банк 3' },
      { name: 'Банк 4' },
    ]);
    expect(current.facts.questions?.[0]).toMatchObject({
      column: 'contractNumber',
      previous: null,
      evidence: [
        {
          documentId: work.sourceId,
          quote: '',
          scanCheck: {
            first: 'unread',
            status: 'missing_first',
            reads: [{ text: scanQuote, costs: [null] }],
          },
        },
      ],
    });
  }),
  60_000,
);

test(
  'analysis records viewing an original separately from the missing local text',
  withDraftRecovery(async (fixture) => {
    const work = await fixture.draft('unread');
    fixture.provider.configure(work.sourceId, { readScan: true });
    const runId = await fixture.api.workHttp.intake.analyzeWork(fixture.scope, {
      workId: work.workId,
      correlationId: crypto.randomUUID(),
    });
    await fixture.dispatch();

    expect(fixture.provider.visionCalls()).toBe(1);
    const current = await work.httpView();
    const coverage = current.sourceCoverage?.find(
      ({ documentId }) => documentId === work.sourceId,
    );
    expect(coverage?.revision).toBe(1);
    expect(coverage?.pages).toContainEqual({
      label: 'Страница 2',
      status: 'unreadable',
      originalRead: true,
    });
    const history = await work.history(runId);
    expect(
      getWorkAgentHistory.response.schema.parse(history).sourceCoverage,
    ).toEqual(current.sourceCoverage);
    expect(current.facts.questions?.[0]?.evidence[0]?.scanCheck).toMatchObject({
      first: 'unread',
      status: 'missing_first',
    });
  }),
  60_000,
);
