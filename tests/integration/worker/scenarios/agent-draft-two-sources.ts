import { expect } from 'bun:test';

import { brandDocumentId } from '../../../../packages/backend/src/platform/ids';

import {
  type AddressedDraftScenario,
  balanceFragmentId,
} from './agent-draft-address';

export const creditorFragmentId = 'creditor.5';
const creditorName = 'Синтетический кредитор';
export const creditorQuote = 'Кредитор по договору B: ' + creditorName;

export const amountFragmentId = 'amount.6';
export const amountQuote = 'Задолженность: 11 500 рублей.';
export const numberFragmentId = 'contract.7';
export const numberQuote = 'Номер договора 11500.';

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
  const draft = await read();
  configure(
    [
      {
        changes: [
          {
            field: 'debts',
            rowId: id,
            column: 'name',
            value: creditorName,
            evidence: [
              {
                documentId: creditorSource,
                fragmentId: creditorFragmentId,
                quote: creditorQuote,
              },
            ],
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
      revision: draft.work.revision,
      allowProtected: true,
    },
  });
  expect((await finished(turn.runId)).status).toBe('succeeded');
  const named = await read();
  expect(named.facts.values.debts).toEqual([
    { ...cells, name: creditorName },
    ...otherDebts.map(({ cells }) => cells),
  ]);
  await review.editValues(scope, {
    workId,
    revision: named.work.revision,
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
                : { fragmentId: amountFragmentId, quote: amountQuote }),
            },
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
