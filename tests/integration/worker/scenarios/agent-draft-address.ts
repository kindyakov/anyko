import { expect } from 'bun:test';

import { z } from 'zod';

import { getWork } from '@anyko/contracts/works';

import {
  brandDocumentId,
  type WorkId,
} from '../../../../packages/backend/src/platform/ids';
import type { WorkspaceScope } from '../../../../packages/backend/src/platform/scope/workspace-scope';
import type { ApiBackend } from '../../../../packages/backend/src/runtime';
import type { fixtureWorkApp } from '../support/work-app';

export const balanceQuote =
  'Остаток по договору B на 01.12.2026 составляет 700 руб.';
export const balanceFragmentId = 'balance.4';

export type AddressedDraftScenario = {
  api: ApiBackend;
  app: ReturnType<typeof fixtureWorkApp>;
  scope: WorkspaceScope;
  workId: WorkId;
  sourceId: string;
  followUp?: 'overwritten' | 'excluded' | 'question' | undefined;
  configure(
    operations: { changes: Record<string, unknown>[] }[],
    outcomes: string[],
  ): void;
  checkingDraft(check: () => Promise<void>): void;
  finished(runId: string): Promise<{ status: string }>;
};

export async function verifyAddressedDraftDetachment(
  input: AddressedDraftScenario,
) {
  const { api, app, scope, workId, sourceId } = input;
  const read = () => api.workHttp.views.get(scope, workId);
  const rowA = crypto.randomUUID();
  const rowB = crypto.randomUUID();
  const first = { name: 'Банк', contractNumber: 'A', amount: '500.00' };
  const second = {
    name: 'Банк',
    contractNumber: 'B',
    amount: '1000.00',
    amountDate: '01.12.2026',
  };
  const blank = await read();
  await api.workHttp.review.editValues(scope, {
    workId,
    revision: blank.work.revision,
    values: {},
    obligations: {
      debts: [
        { id: rowA, cells: first },
        { id: rowB, cells: second },
      ],
    },
  });
  const before = await read();
  const operations = [rowA, rowB].map((rowId) => ({
    changes: [
      {
        field: 'debts',
        rowId,
        column: 'amount',
        value: '700',
        evidence: [
          {
            documentId: sourceId,
            fragmentId: balanceFragmentId,
            quote: balanceQuote,
          },
        ],
      },
    ],
  }));
  input.checkingDraft(async () => {
    const during = await read();
    expect(during.work.revision).toBe(before.work.revision);
    expect(during.facts.values.debts).toEqual([first, second]);
  });
  const send = async (
    allowProtected: boolean,
    revision = before.work.revision,
    wholeRow = false,
  ) => {
    const url =
      'http://localhost/api/v1/workspaces/' +
      scope.workspaceId +
      '/works/' +
      workId +
      '/messages';
    const response = await app.handle(
      new Request(url, {
        method: 'POST',
        headers: {
          origin: api.workHttp.origin,
          'content-type': 'application/json',
          'idempotency-key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          userText: 'Исправь сумму договора B по справке.',
          mode: 'edit',
          editTarget: {
            revision,
            field: 'debts',
            rowId: rowB,
            ...(!wholeRow && { column: 'amount' }),
            allowProtected,
          },
        }),
      }),
    );
    expect(response.status).toBe(202);
    return input.finished(
      z.object({ runId: z.uuid() }).parse(await response.json()).runId,
    );
  };
  input.configure(operations, ['PROTECTED_DECISION', 'ADDRESS_NOT_ALLOWED']);
  expect((await send(false)).status).toBe('failed');
  expect((await read()).work.revision).toBe(before.work.revision);
  input.configure(operations, ['applied', 'ADDRESS_NOT_ALLOWED']);
  expect((await send(true)).status).toBe('partial');

  const after = await read();
  expect(after.work.revision).toBe(before.work.revision + 1);
  expect(after.facts.values.debts).toEqual([
    first,
    { ...second, amount: '700.00' },
  ]);
  expect(after.facts.obligations?.debts?.rows[1]?.cellEvidence).toMatchObject({
    amount: [{ documentId: sourceId, fragmentId: balanceFragmentId }],
  });
  const revisions = () =>
    api.workHttp.review.revisions(scope, { workId, page: 1, pageSize: 10 });
  expect(
    (await revisions()).items.filter(({ author }) => author.kind === 'agent'),
  ).toHaveLength(1);
  if (!input.followUp) {
    input.checkingDraft(async () => {
      expect((await read()).work.revision).toBe(after.work.revision);
    });
    input.configure(
      [
        {
          changes: [
            {
              ...operations[1]?.changes[0],
              field: 'debts',
              rowId: rowB,
              column: 'creditorLegalName',
              value: 'Полное наименование без проверки',
            },
          ],
        },
      ],
      ['ADDRESS_NOT_ALLOWED'],
    );
    expect((await send(true, after.work.revision, true)).status).toBe('failed');
    const unchanged = await read();
    expect(unchanged.work.revision).toBe(after.work.revision);
    expect(unchanged.facts.values.debts).toEqual(after.facts.values.debts);

    const question = {
      field: 'debts',
      rowId: rowB,
      column: 'amount',
      question: 'Уточнить остаток по договору B.',
    };
    input.configure(
      [
        { changes: [question] },
        {
          changes: [
            { ...question, rowId: rowA, question: 'Посторонний договор.' },
          ],
        },
        {
          changes: [
            { ...question, column: 'name', question: 'Посторонняя колонка.' },
          ],
        },
        {
          changes: [
            {
              ...question,
              relatedFields: ['firstName'],
              question: 'Постороннее поле.',
            },
          ],
        },
      ],
      [
        'applied',
        'ADDRESS_NOT_ALLOWED',
        'ADDRESS_NOT_ALLOWED',
        'ADDRESS_NOT_ALLOWED',
      ],
    );
    expect((await send(false, unchanged.work.revision)).status).toBe('partial');
    const withQuestion = await read();
    expect(withQuestion.facts.questions).toMatchObject([
      {
        field: 'debts',
        rowId: rowB,
        column: 'amount',
        explanation: question.question,
      },
    ]);
    expect(withQuestion.facts.values.debts).toEqual(after.facts.values.debts);
  }
  const questioned =
    input.followUp === 'question' ? await askForUnsupportedBalance() : after;
  async function askForUnsupportedBalance() {
    input.checkingDraft(async () => {
      expect((await read()).work.revision).toBe(after.work.revision);
    });
    input.configure(
      [
        {
          changes: [
            { field: 'debts', rowId: rowB, column: 'amount', value: '900' },
          ],
        },
      ],
      ['EVIDENCE_REQUIRED'],
    );
    expect((await send(true, after.work.revision)).status).toBe('partial');
    const withQuestion = await read();
    const response = await app.handle(
      new Request(
        'http://localhost/api/v1/workspaces/' +
          scope.workspaceId +
          '/works/' +
          workId,
      ),
    );
    expect(response.status).toBe(200);
    const view = getWork.response.schema.parse(await response.json());
    const [question] = view.facts.questions ?? [];
    expect(question).toMatchObject({
      field: 'debts',
      explanation: 'Для изменения не найдено допустимое основание.',
      evidence: [],
    });
    if (!question) throw new Error('DRAFT_QUESTION_MISSING');
    expect(withQuestion.facts.values.debts).toEqual(after.facts.values.debts);
    await api.workHttp.review.resolveQuestion(scope, {
      workId,
      revision: withQuestion.work.revision,
      questionId: question.id,
      action: 'keep',
    });
    expect((await read()).facts.questions).toEqual([]);
    return withQuestion;
  }
  const edited =
    input.followUp === 'overwritten' || input.followUp === 'excluded';
  const revisedAmount = '850.00';
  const afterLawyer = edited
    ? await api.workHttp.review
        .editValues(scope, {
          workId,
          revision: after.work.revision,
          values: {},
          obligations: {
            debts: [
              { id: rowA, cells: first },
              input.followUp === 'excluded'
                ? {
                    id: rowB,
                    cells: { ...second, amount: '700.00' },
                    exclusionReason: 'Договор исключён юристом.',
                  }
                : { id: rowB, cells: { ...second, amount: revisedAmount } },
            ],
          },
        })
        .then(read)
    : await read();
  expect(JSON.stringify(afterLawyer.facts.obligations)).toContain('700.00');
  const expectedRows =
    input.followUp === 'excluded'
      ? [first]
      : [first, { ...second, amount: edited ? revisedAmount : null }];

  const documentId = brandDocumentId(sourceId);
  const impact = await api.workHttp.intake.removalImpact(scope, {
    workId,
    documentId,
  });
  await api.workHttp.intake.removeDocument(scope, {
    workId,
    documentId,
    revision: afterLawyer.work.revision,
  });
  for (let retry = 0; retry < 150; retry++) {
    const state = await read();
    if (
      !state.cleanupPending &&
      !state.documents.some(({ id }) => id === sourceId)
    ) {
      expect(state.facts.values.debts).toEqual(expectedRows);
      for (const data of [state.facts, await revisions()]) {
        const response = JSON.stringify(data);
        expect(response).not.toContain(sourceId);
        expect(response).not.toContain('700.00');
      }
      expect(impact.affectedFields).toContain(
        'Кредиторы: личные обязательства',
      );
      await api.workHttp.review.restoreRevision(scope, {
        workId,
        revision: state.work.revision,
        targetRevision: questioned.work.revision,
      });
      const restored = await read();
      expect(restored.facts.values.debts).toEqual([
        first,
        { ...second, amount: null },
      ]);
      expect(JSON.stringify(restored.facts)).not.toContain('700.00');
      if (input.followUp === 'question')
        expect(restored.facts.questions).toEqual([]);
      if (edited) {
        await api.workHttp.review.restoreRevision(scope, {
          workId,
          revision: restored.work.revision,
          targetRevision: afterLawyer.work.revision,
        });
        const restoredLawyer = await read();
        expect(restoredLawyer.facts.values.debts).toEqual(expectedRows);
        expect(JSON.stringify(restoredLawyer.facts)).not.toContain('700.00');
      }
      return;
    }
    await Bun.sleep(50);
  }
  throw new Error('DRAFT_SOURCE_NOT_DETACHED');
}
