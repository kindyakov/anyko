import { expect, test } from 'bun:test';

import { bflDraftFragment, withBflDraftAgent } from './support/bfl-draft-agent';

const name = 'Банк Тестовый';
const quote =
  'Банк Тестовый. Договоры № BFL-301, BFL-302 и BFL-303. Остатки 10,00 руб. и 15,00 руб. на 01.02.2026.';
const liveId = crypto.randomUUID();
const excludedId = crypto.randomUUID();
const creditorRef = crypto.randomUUID();
const otherCreditorRef = crypto.randomUUID();
let materialId = '';
let requests = 0;
let reasons: string[] = [];

function cells(contractNumber: string) {
  return { name, contractNumber, amount: '10.00' };
}

test(
  'пересмотр не создаёт точный повтор или исключённый дубль и принимает другой договор того же банка',
  withBflDraftAgent(
    [bflDraftFragment('contracts.1', quote, 'native', 1)],
    async ({ api, scope, workId, upload, finished }) => {
      await upload();
      const { intake, review, views } = api.workHttp;
      const read = () => views.get(scope, workId);
      await review.editValues(scope, {
        workId,
        revision: (await read()).work.revision,
        values: {},
        obligations: {
          debts: [
            { id: liveId, cells: { ...cells('BFL-301'), creditorRef } },
            {
              id: excludedId,
              cells: { ...cells('BFL-302'), creditorRef },
              exclusionReason: 'Дубль в выписке',
            },
          ],
        },
      });
      const first = await intake.analyzeWork(scope, {
        workId,
        correlationId: crypto.randomUUID(),
      });
      expect(await finished(first)).toMatchObject({ status: 'succeeded' });
      materialId = await upload('Новая выписка.pdf');
      const followUp = await intake.analyzeWork(scope, {
        workId,
        intent: 'include-new',
        correlationId: crypto.randomUUID(),
      });
      expect(await finished(followUp)).toMatchObject({ status: 'partial' });
      expect(
        reasons.some(
          (text) =>
            text.includes('OBLIGATION_ALREADY_RECORDED') &&
            text.includes(liveId),
        ),
      ).toBe(true);
      expect(
        reasons.filter(
          (text) =>
            text.includes('OBLIGATION_EXCLUDED') && text.includes(excludedId),
        ),
      ).toHaveLength(2);
      expect(
        reasons.some(
          (text) =>
            text.includes('OBLIGATION_IDENTITY_CONFLICT') &&
            text.includes(liveId),
        ),
      ).toBe(true);
      const { facts } = await read();
      expect(facts.values.debts).toEqual([
        expect.objectContaining(cells('BFL-301')),
        expect.objectContaining(cells('BFL-303')),
        expect.objectContaining({
          ...cells('BFL-301'),
          creditorRef: otherCreditorRef,
        }),
      ]);
    },
    {
      context: 131072,
      calls(body) {
        const toolText = body.messages
          .filter(({ role }) => role === 'tool')
          .map(({ content }) => JSON.stringify(content));
        switch (requests++) {
          case 0:
            return [];
          case 1:
            return [{ name: 'readField', args: { field: 'debts' } }];
          case 2:
            expect(toolText.join(' ')).toContain('Дубль в выписке');
            expect(toolText.join(' ')).toContain(excludedId);
            return [
              { ...cells('BFL-301'), creditorRef },
              { ...cells('BFL-302'), creditorRef },
              cells('BFL-303'),
              {
                ...cells('BFL-301'),
                amount: '15.00',
                amountDate: '2026-02-01',
              },
              {
                ...cells('BFL-302'),
                amount: '15.00',
                amountDate: '2026-02-01',
              },
              { ...cells('BFL-301'), creditorRef: otherCreditorRef },
            ].map((values, index) => ({
              name: 'applyDraftOperations',
              args: {
                changes: Object.entries(values).map(([column, value]) => ({
                  field: 'debts',
                  rowId: 'new:' + String(index),
                  column,
                  value,
                  evidence: [
                    {
                      documentId: materialId,
                      fragmentId: 'contracts.1',
                      quote,
                    },
                  ],
                })),
              },
            }));
          default:
            reasons = toolText;
            return [];
        }
      },
    },
  ),
);
