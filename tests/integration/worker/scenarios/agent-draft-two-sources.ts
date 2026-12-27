import { expect } from 'bun:test';

import { listDraftRevisions } from '@anyko/contracts/works';

import { brandDocumentId } from '../../../../packages/backend/src/platform/ids';

import {
  type AddressedDraftScenario,
  balanceFragmentId,
  balanceQuote,
} from './agent-draft-address';

export const creditorFragmentId = 'creditor.5';
const creditorName = 'Синтетический кредитор';
export const creditorQuote = 'Кредитор по договору B: ' + creditorName;

export const creditorCorrectionFragmentId = 'creditor.8';
export const creditorCorrectionQuote =
  'Дополнительная выписка: ' + creditorName;
export const longBalanceQuote =
  balanceQuote + ' ' + 'Условия договора изложены в приложении. '.repeat(60);

export const amountFragmentId = 'amount.6';
export const amountQuote = 'Задолженность: 11 500 рублей.';
export const numberFragmentId = 'contract.7';
export const numberQuote = 'Номер договора 11500.';
export const paymentFragmentId = 'payment.9';
export const paymentQuote = 'Ежемесячный платёж: 11 500 рублей.';
export const tableBalanceFragmentId = 'table.10';
export const tableBalanceQuote = 'Договор | Остаток; C-103 | 11500';

export async function verifySequentialDraftDetachment({
  api,
  scope,
  workId,
  sourceId,
  configure,
  finished,
}: AddressedDraftScenario) {
  const { chat, intake, review, views } = api.workHttp;
  const read = () => views.get(scope, workId);
  async function until(
    predicate: (view: Awaited<ReturnType<typeof read>>) => boolean,
  ) {
    for (let retry = 0; retry < 150; retry++) {
      const current = await read();
      if (predicate(current)) return current;
      await Bun.sleep(50);
    }
    throw new Error('DRAFT_SOURCE_TRANSITION_NOT_FINISHED');
  }

  const balanceSource = brandDocumentId(sourceId);
  const creditorSource = (
    await intake.uploadDocument(scope, {
      workId,
      filename: 'Синтетический-кредитор.pdf',
      bytes: new TextEncoder().encode('%PDF-1.7\nSynthetic creditor'),
      correlationId: crypto.randomUUID(),
      requestKey: crypto.randomUUID(),
    })
  ).id;
  const ready = await until(({ documents }) =>
    documents.some(
      ({ id, status }) => id === creditorSource && status === 'succeeded',
    ),
  );
  const id = crypto.randomUUID();
  const cells = {
    name: 'Исходное наименование',
    contractNumber: 'B',
    amount: '700.00',
    amountDate: '01.12.2026',
  };
  const otherDebts = [
    {
      id: crypto.randomUUID(),
      cells: { name: 'Банк', contractNumber: '11500', amount: null },
    },
    {
      id: crypto.randomUUID(),
      cells: { name: 'Банк', contractNumber: 'C-103', amount: null },
    },
  ];
  await review.editValues(scope, {
    workId,
    revision: ready.work.revision,
    values: {},
    obligations: { debts: [{ id, cells }, ...otherDebts] },
  });
  async function writeName(
    revision: number,
    fragmentId: string,
    quote: string,
  ) {
    configure(
      [
        {
          changes: [
            {
              field: 'debts',
              rowId: id,
              column: 'name',
              value: creditorName,
              evidence: [{ documentId: creditorSource, fragmentId, quote }],
            },
          ],
        },
      ],
      ['applied'],
    );
    const turn = await chat.send(scope, {
      workId,
      correlationId: crypto.randomUUID(),
      mode: 'edit',
      userText: 'Уточни кредитора по договору B.',
      editTarget: {
        field: 'debts',
        rowId: id,
        column: 'name',
        revision,
        allowProtected: true,
      },
    });
    expect((await finished(turn.runId)).status).toBe('succeeded');
    return read();
  }
  async function newestDebtChange() {
    const history = listDraftRevisions.response.schema.parse(
      await review.revisions(scope, { workId, page: 1, pageSize: 10 }),
    );
    return history.items[0]?.changes.find(({ field }) => field === 'debts');
  }
  const draft = await read();
  const named = await writeName(
    draft.work.revision,
    creditorFragmentId,
    creditorQuote,
  );
  const proofChanged = await writeName(
    named.work.revision,
    creditorCorrectionFragmentId,
    creditorCorrectionQuote,
  );
  expect(proofChanged.facts.values.debts).toEqual(named.facts.values.debts);
  expect(await newestDebtChange()).toMatchObject({
    before: named.facts.values.debts,
    after: named.facts.values.debts,
    beforeEvidence: [
      {
        documentId: creditorSource,
        fragment: { id: creditorFragmentId, revision: 1 },
      },
    ],
    afterEvidence: [
      {
        documentId: creditorSource,
        fragment: { id: creditorCorrectionFragmentId, revision: 1 },
      },
    ],
  });
  await review.editValues(scope, {
    workId,
    revision: proofChanged.work.revision,
    values: {},
    obligations: {
      debts: [
        {
          id,
          cells: { ...cells, name: creditorName },
          balanceEvidence: {
            documentId: balanceSource,
            revision: 1,
            fragmentId: balanceFragmentId,
          },
        },
        ...otherDebts,
      ],
    },
  });
  const balanceProof = (await newestDebtChange())?.afterEvidence.find(
    ({ documentId }) => documentId === balanceSource,
  );
  expect(balanceProof).toMatchObject({
    documentId: balanceSource,
    fragment: { id: balanceFragmentId, revision: 1 },
    quote: longBalanceQuote.slice(0, 2000),
  });
  const primary = {
    documentId: balanceSource,
    fragmentId: amountFragmentId,
    quote: amountQuote,
  };
  configure(
    otherDebts.map(({ id }, index) => ({
      changes: [
        {
          field: 'debts',
          rowId: id,
          column: 'amount',
          value: '11500.00',
          evidence: [
            primary,
            {
              documentId: creditorSource,
              ...(index === 0
                ? { fragmentId: numberFragmentId, quote: numberQuote }
                : {
                    fragmentId: tableBalanceFragmentId,
                    quote: tableBalanceQuote,
                    independent: true,
                  }),
            },
            ...(index === 0
              ? [
                  {
                    documentId: creditorSource,
                    fragmentId: paymentFragmentId,
                    quote: paymentQuote,
                  },
                ]
              : []),
          ],
        },
      ],
    })),
    ['applied', 'applied'],
  );
  const runId = await intake.analyzeWork(scope, {
    workId,
    correlationId: crypto.randomUUID(),
  });
  expect((await finished(runId)).status).toBe('succeeded');
  const both = await read();
  expect(both.facts.values.debts).toEqual([
    { ...cells, name: creditorName },
    ...otherDebts.map(({ cells }) => ({ ...cells, amount: '11500.00' })),
  ]);
  await intake.removeDocument(scope, {
    workId,
    documentId: balanceSource,
    revision: both.work.revision,
  });
  const one = await until(({ cleanupPending }) => !cleanupPending);
  expect(one.facts.values.debts).toEqual([
    { ...cells, name: creditorName, amount: null, amountDate: null },
    { name: 'Банк', contractNumber: '11500', amount: null },
    { name: 'Банк', contractNumber: 'C-103', amount: '11500.00' },
  ]);

  await intake.removeDocument(scope, {
    workId,
    documentId: brandDocumentId(creditorSource),
    revision: one.work.revision,
  });
  const detached = await until(({ cleanupPending }) => !cleanupPending);
  const expected = [
    { contractNumber: 'B', name: null, amount: null, amountDate: null },
    { name: 'Банк', contractNumber: '11500', amount: null },
    { name: 'Банк', contractNumber: 'C-103', amount: null },
  ];
  expect(detached.facts.values.debts).toEqual(expected);
  await review.restoreRevision(scope, {
    workId,
    revision: detached.work.revision,
    targetRevision: both.work.revision,
  });
  expect((await read()).facts.values.debts).toEqual(expected);
}
