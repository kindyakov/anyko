import { expect, test } from 'bun:test';

import {
  balanceFragmentId,
  balanceQuote,
  verifyAddressedDraftDetachment,
} from './scenarios/agent-draft-address';
import {
  questionFragmentId,
  questionQuote,
  verifyManualScalarDetachment,
} from './scenarios/agent-draft-manual-scalar';
import {
  amountFragmentId,
  amountQuote,
  creditorCorrectionFragmentId,
  creditorCorrectionQuote,
  creditorFragmentId,
  creditorQuote,
  longBalanceQuote,
  numberFragmentId,
  numberQuote,
  paymentFragmentId,
  paymentQuote,
  tableBalanceFragmentId,
  tableBalanceQuote,
  verifySequentialDraftDetachment,
} from './scenarios/agent-draft-two-sources';
import {
  type BflDraftFixture,
  bflDraftFragment as fragment,
  withBflDraftAgent,
} from './support/bfl-draft-agent';

const firstQuote = 'Получатель корреспонденции: Семён';
const lastQuote = 'Фамилия должника: Лабораторный';
const passportQuote = 'Паспорт 11 22 333444';
const analysisFragments = [
  fragment('first.1', firstQuote, 'native', 1),
  fragment('last.2', lastQuote, 'native', 2),
  fragment('scan.3', passportQuote, 'ocr', 3),
  fragment(questionFragmentId, questionQuote, 'native', 11),
  fragment(creditorFragmentId, creditorQuote, 'native', 5),
];

async function verifyDraftPublication(
  fixture: BflDraftFixture,
  mode: 'chat' | 'analysis',
) {
  const { api, scope, workId, finished } = fixture;
  const read = () => api.workHttp.views.get(scope, workId);
  const sourceId = mode === 'analysis' ? await fixture.upload() : undefined;
  if (sourceId) {
    const evidence = (fragmentId: string, quote: string) => [
      { documentId: sourceId, fragmentId, quote },
    ];
    fixture.configure(
      [
        {
          changes: [
            {
              field: 'firstName',
              value: 'Семён',
              evidence: evidence('first.1', firstQuote),
            },
          ],
        },
        {
          changes: [
            {
              field: 'lastName',
              value: 'Лабораторный',
              evidence: evidence('last.2', lastQuote),
            },
          ],
        },
        {
          changes: [
            {
              field: 'middleName',
              value: 'Семёнович',
              evidence: evidence('first.1', firstQuote),
            },
            {
              field: 'birthDate',
              value: '31.02.2026',
              evidence: evidence('first.1', firstQuote),
            },
          ],
        },
        {
          changes: [
            {
              field: 'majorTransactionsAnswer',
              value: 'yes',
              evidence: evidence('first.1', firstQuote),
            },
          ],
        },
        {
          changes: [
            {
              field: 'documentNumber',
              value: '11 22 333444',
              evidence: evidence('scan.3', passportQuote),
            },
          ],
        },
        {
          changes: [
            {
              field: 'debts',
              rowId: 'new:registry',
              column: 'name',
              value: 'Синтетический кредитор',
              evidence: evidence(creditorFragmentId, creditorQuote),
            },
            {
              field: 'debts',
              rowId: 'new:registry',
              column: 'creditorLegalName',
              value: 'Полное наименование без проверки',
              evidence: evidence(creditorFragmentId, creditorQuote),
            },
          ],
        },
        {
          changes: [
            {
              field: 'submittedAttachments',
              value: [
                {
                  documentId: sourceId,
                  description: 'Синтетическая справка',
                },
              ],
              evidence: evidence(creditorFragmentId, creditorQuote),
            },
          ],
        },
      ],
      [
        'applied',
        'applied',
        'INVALID_FORMAT',
        'ADDRESS_NOT_ALLOWED',
        'SCAN_REPEAT_REQUIRED',
        'ADDRESS_NOT_ALLOWED',
        'ADDRESS_NOT_ALLOWED',
      ],
    );
  } else
    fixture.configure(
      [
        { changes: [{ field: 'firstName', value: 'Семён' }] },
        { changes: [{ field: 'lastName', value: 'Лабораторный' }] },
      ],
      ['applied', 'applied'],
    );
  const before = await read();
  fixture.checkingDraft(async () => {
    const during = await read();
    expect(during.work.revision).toBe(before.work.revision);
    expect(during.facts.values.firstName).toBeNull();
    if (mode === 'analysis') {
      const release = await api.workHttp.generation
        .startGeneration(scope, {
          workId,
          revision: during.work.revision,
          correlationId: crypto.randomUUID(),
          ...(during.fillingContext && {
            referenceDate: during.fillingContext.referenceDate,
          }),
        })
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(release).toMatchObject({ code: 'WORK_BUSY' });
    }
  });
  const correlationId = crypto.randomUUID();
  const runId =
    mode === 'chat'
      ? (
          await api.workHttp.chat.send(scope, {
            workId,
            correlationId,
            userText: 'Укажи имя Семён и фамилию Лабораторный.',
            mode: 'edit',
          })
        ).runId
      : await api.workHttp.intake.analyzeWork(scope, {
          workId,
          correlationId,
        });

  const result = await finished(runId);
  expect(result.status).toBe(mode === 'chat' ? 'succeeded' : 'partial');
  const after = await read();
  expect(after.work.revision).toBe(before.work.revision + 1);
  expect(after.facts.values).toMatchObject({
    firstName: 'Семён',
    lastName: 'Лабораторный',
    middleName: null,
    documentNumber: null,
    majorTransactionsAnswer: null,
    debts: null,
    submittedAttachments: null,
  });
  if (sourceId) {
    expect(
      after.facts.questions?.some(({ field }) => field === 'documentNumber'),
    ).toBe(true);
    expect(
      after.facts.candidates.find(({ field }) => field === 'firstName'),
    ).toMatchObject({
      value: 'Семён',
      evidence: [
        {
          quote: firstQuote,
          documentId: sourceId,
          fragment: { id: 'first.1' },
        },
      ],
    });
    await verifyManualScalarDetachment({ ...fixture, sourceId });
  }
}

test(
  'a v16 chat turn publishes valid independent changes as one revision',
  withBflDraftAgent([], (fixture) => verifyDraftPublication(fixture, 'chat')),
  30_000,
);
test(
  'a v16 analysis turn publishes valid independent changes as one revision',
  withBflDraftAgent(analysisFragments, (fixture) =>
    verifyDraftPublication(fixture, 'analysis'),
  ),
  30_000,
);

for (const followUp of [
  undefined,
  'overwritten',
  'excluded',
  'question',
] as const) {
  test(
    'a v16 ' +
      (followUp ?? 'address') +
      ' turn preserves the chosen address and revokes source values',
    withBflDraftAgent(
      [fragment(balanceFragmentId, balanceQuote, 'native', 4)],
      async (fixture) =>
        verifyAddressedDraftDetachment({
          ...fixture,
          sourceId: await fixture.upload(),
          followUp,
        }),
    ),
    30_000,
  );
}

test(
  'a v16 two sources turn preserves independent evidence and revokes the detached source',
  withBflDraftAgent(
    [
      fragment(balanceFragmentId, longBalanceQuote, 'native', 4),
      fragment(creditorFragmentId, creditorQuote, 'native', 5),
      fragment(amountFragmentId, amountQuote, 'native', 6),
      fragment(numberFragmentId, numberQuote, 'native', 7),
      fragment(
        creditorCorrectionFragmentId,
        creditorCorrectionQuote,
        'native',
        8,
      ),
      fragment(paymentFragmentId, paymentQuote, 'native', 9),
      fragment(tableBalanceFragmentId, tableBalanceQuote, 'native', 10),
    ],
    async (fixture) =>
      verifySequentialDraftDetachment({
        ...fixture,
        sourceId: await fixture.upload(),
      }),
  ),
  30_000,
);
