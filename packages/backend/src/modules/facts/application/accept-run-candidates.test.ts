import { expect, test } from 'bun:test';

import { obligationAmounts } from '@anyko/document-values/obligations';

import {
  type AcceptRunCandidatesInput,
  candidatesForContext,
  emptyFacts,
  type FactsStore,
  markSelectedCandidates,
  type ObligationEdits,
  type WorkFacts,
} from '..';
import { memberScope } from '../../../../tests/support/scope';
import { brandWorkId } from '../../../platform/ids';
import { openTransaction } from '../../../platform/transactions';
import { bflFactPolicy } from '../../../profiles/bfl/fact-policy';
import { fieldDefinitions } from '../../../profiles/bfl/fields';
import type { FieldDefinition } from '../../../profiles/fields';
import { createFactsModule } from '../module';

const ref = {
  workspaceId: 'test-workspace',
  workId: '01900000-0000-7000-8000-000000000001',
};
const documentId = '01900000-0000-7000-8000-000000000002';
const otherDocumentId = '01900000-0000-7000-8000-000000000003';
type Candidate = WorkFacts['candidates'][number];

function textCandidate(
  field: Candidate['field'],
  value: string,
  source = documentId,
): Candidate {
  return {
    field,
    value,
    evidence: [{ documentId: source, imagePath: null, quote: value }],
  };
}

function tableCandidate(basis: string, amount: string): Candidate {
  return {
    field: 'debts',
    value: [{ name: 'Тестовый банк', basis, amount }],
    evidence: [
      {
        documentId,
        imagePath: null,
        quote: `Тестовый банк · ${basis} · ${amount}`,
      },
    ],
  };
}

function runFacts(
  initial = emptyFacts(fieldDefinitions),
  packageFields: readonly FieldDefinition[] = fieldDefinitions,
) {
  let saved = initial;
  let newId = 100;
  const tx = openTransaction({});
  const store: FactsStore = {
    get(workspaceId, workId) {
      expect({ workspaceId, workId }).toEqual(ref);
      return Promise.resolve(saved);
    },
    save(workspaceId, workId, facts) {
      expect({ workspaceId, workId }).toEqual(ref);
      saved = facts;
      return Promise.resolve();
    },
    erase: () => Promise.reject(new Error('Unexpected erase')),
  };
  const facts = createFactsModule({
    store,
    newId: () => `01900000-0000-7000-8000-${String(++newId).padStart(12, '0')}`,
    storeFor(boundTx) {
      expect(boundTx).toBe(tx);
      return store;
    },
  });
  return {
    accept: ({
      fields,
      ...input
    }: Omit<
      AcceptRunCandidatesInput,
      keyof typeof ref | 'fields' | 'packageFields'
    > & { fields: readonly string[] }) =>
      facts.in(tx).commands.acceptRunCandidates({
        ...ref,
        ...input,
        fields: fields.map((key) => {
          const field = packageFields.find((field) => field.key === key);
          if (!field) throw new Error(`Unknown fixture field ${key}`);
          return field;
        }),
        packageFields,
        factPolicy: bflFactPolicy,
      }),
    edit: (obligations: ObligationEdits, revision: number) =>
      facts.in(tx).commands.edit(memberScope(ref.workspaceId), {
        workId: brandWorkId(ref.workId),
        fields: packageFields,
        values: {},
        obligations: { edits: obligations, revision, quotes: new Map() },
      }),
    saved: (fields = packageFields) => facts.queries.forAnalysis(ref, fields),
    confirm: (fields: readonly FieldDefinition[]) =>
      facts.in(tx).commands.confirm(memberScope(ref.workspaceId), {
        workId: brandWorkId(ref.workId),
        fields,
      }),
  };
}

test('uses the same INN format for both parties and keeps their decisions and citations by key', async () => {
  const fields = [
    { key: 'plaintiffInn', role: 'plaintiff', label: 'ИНН истца' },
    { key: 'defendantInn', role: 'defendant', label: 'ИНН ответчика' },
  ].map((field) => ({
    ...field,
    valueType: 'inn' as const,
    kind: 'text' as const,
    multiline: false,
    limits: {},
    columns: [],
  }));
  const keys = ['plaintiffInn', 'defendantInn'];
  const invalid = keys.map((key) => textCandidate(key, '500100732258'));
  const facts = runFacts(emptyFacts(fields), fields);
  const rejected = await facts.accept({
    fields: keys,
    confirmed: false,
    candidates: invalid,
  });
  expect(rejected.missingFields).toEqual(keys);

  const previous = emptyFacts(fields);
  previous.values.plaintiffInn = '500100732259';
  const reconsidered = runFacts(previous, fields);
  await reconsidered.confirm(fields.filter(({ role }) => role === 'plaintiff'));
  const plaintiff = textCandidate('plaintiffInn', '7707083893');
  const defendant = textCandidate(
    'defendantInn',
    '7707083893',
    otherDocumentId,
  );
  const result = await reconsidered.accept({
    fields: keys,
    confirmed: false,
    candidates: [plaintiff, defendant],
  });
  expect(result.proposalOutcomes.map(({ status }) => status)).toEqual([
    'review',
    'applied',
  ]);
  const renamed = fields.map((field) => ({ ...field, label: 'Новая подпись' }));
  expect(await reconsidered.saved(renamed)).toMatchObject({
    values: { plaintiffInn: '500100732259', defendantInn: '7707083893' },
    confirmed: ['plaintiffInn'],
    candidates: [plaintiff, defendant],
  });
});

test('BFL date and money definitions govern evidence and comparison under any key', async () => {
  const fields = fieldDefinitions.flatMap((field) => {
    if (field.key === 'birthDate') return [{ ...field, key: 'eventDay' }];
    if (field.key === 'cashOnHand') return [{ ...field, key: 'eventAmount' }];
    return [];
  });
  const facts = runFacts(emptyFacts(fields), fields);
  const keys = ['eventDay', 'eventAmount'];
  const wrongDay = textCandidate('eventDay', '31.02.2026');
  const wrongCurrency = {
    ...textCandidate('eventAmount', '120.05'),
    evidence: [{ documentId, imagePath: null, quote: '120,05 доллара' }],
  };
  const rejected = await facts.accept({
    fields: keys,
    candidates: [wrongDay, wrongCurrency],
    confirmed: false,
  });
  expect(rejected.missingFields).toEqual(keys);
  expect(rejected.proposalOutcomes.map(({ status }) => status)).toEqual([
    'review',
    'review',
  ]);

  const valid = runFacts(emptyFacts(fields), fields);
  const candidates = [
    textCandidate('eventDay', '20 ноября 2026 года'),
    textCandidate('eventDay', '2026-11-20', otherDocumentId),
    textCandidate('eventAmount', '120 рублей 05 копеек'),
    textCandidate('eventAmount', '120,05', otherDocumentId),
  ];
  const accepted = await valid.accept({
    fields: keys,
    candidates,
    confirmed: false,
  });
  expect(accepted.discrepancyFields).toEqual([]);
  expect(await valid.saved()).toMatchObject({
    values: { eventDay: '20.11.2026', eventAmount: '120.05' },
    candidates,
  });
});

test('uses passport spelling and keeps all sources for equivalent text', async () => {
  const facts = runFacts();
  const result = await facts.accept({
    fields: ['lastName', 'firstName', 'middleName', 'birthPlace'],
    confirmed: false,
    passportIds: new Set([documentId]),
    candidates: [
      textCandidate('lastName', 'Иванов', otherDocumentId),
      textCandidate('firstName', 'Иван', otherDocumentId),
      textCandidate('middleName', 'Иванвич', otherDocumentId),
      textCandidate('birthPlace', 'гор.  Киров', otherDocumentId),
      textCandidate('lastName', 'ИВАНОВ'),
      textCandidate('firstName', 'ИВАН'),
      textCandidate('middleName', 'ИВАНОВИЧ'),
      textCandidate('birthPlace', 'ГОР. КИРОВ'),
    ],
  });

  const saved = await facts.saved();
  expect(saved.values).toMatchObject({
    lastName: 'ИВАНОВ',
    firstName: 'ИВАН',
    birthPlace: 'ГОР. КИРОВ',
    middleName: null,
  });
  expect(result.discrepancyFields).toEqual(['middleName']);
  expect(
    markSelectedCandidates(saved, fieldDefinitions, bflFactPolicy)
      .filter(({ field, selected }) => field === 'lastName' && selected)
      .map(({ evidence }) => evidence[0]?.documentId),
  ).toEqual([otherDocumentId, documentId]);
});

test('property cells can use separate citations from one source', async () => {
  const row = {
    description: 'квартира',
    identifier: '48:08:0000000:9000001',
    address: 'ул. Макетная, д. 02',
    area: '42,8',
    ownership: 'общая долевая собственность, доля 1/2',
  };
  const evidence = [
    'Вид объекта недвижимости: квартира. Кадастровый номер: 48:08:0000000:9000001.',
    'Адрес: ул. Макетная, д. 02.',
    'Площадь: 42,8 кв. м. Вид права: общая долевая собственность, доля 1/2.',
  ].map((quote) => ({ documentId, imagePath: null, quote }));
  const accept = async (candidate: Candidate, sourceText?: string) => {
    const facts = runFacts();
    await facts.accept({
      fields: ['realEstate'],
      confirmed: false,
      candidates: [candidate],
      ...(sourceText && { sourceTexts: [{ documentId, text: sourceText }] }),
    });
    return (await facts.saved()).values.realEstate;
  };
  const candidate: Candidate = { field: 'realEstate', value: [row], evidence };
  expect(await accept(candidate)).toEqual([row]);
  expect(
    await accept({
      ...candidate,
      evidence: evidence.map((entry, index) =>
        index === 1 ? { ...entry, documentId: otherDocumentId } : entry,
      ),
    }),
  ).toBeNull();
  for (const invalid of [
    { area: '42' },
    { ownership: 'единоличная собственность' },
    { identifier: '48:08:0000000:9000002' },
  ]) {
    expect(
      await accept({ ...candidate, value: [{ ...row, ...invalid }] }),
    ).toBeNull();
  }
  expect(
    await accept({
      ...candidate,
      value: [{ ...row, area: '62,8' }],
      evidence: [
        ...evidence,
        {
          documentId,
          imagePath: null,
          quote:
            'Кадастровый номер 48:08:0000000:9000002. Адрес: ул. Тестовая, д. 8. Площадь: 62,8 кв. м.',
        },
      ],
    }),
  ).toBeNull();
  expect(
    await accept(
      {
        ...candidate,
        value: [{ ...row, area: '62,8' }],
        evidence: [
          ...evidence,
          { documentId, imagePath: null, quote: 'Площадь: 62,8 кв. м.' },
        ],
      },
      [
        ...evidence.map(({ quote }) => quote),
        'Кадастровый номер 48:08:0000000:9000002. Площадь: 62,8 кв. м.',
      ].join('\n'),
    ),
  ).toBeNull();
});

test.each([
  ['businessDebts', 'Предпринимательские обязательства отсутствуют.'],
  ['businessReceivables', 'Предпринимательских должников нет.'],
  [
    'businessPayments',
    'Обязательных платежей по предпринимательской деятельности нет.',
  ],
  ['businessRefunds', 'Предпринимательских платежей к возврату нет.'],
] as const)(
  '%s is empty only when the source supports its absence',
  async (field, directAbsence) => {
    const accept = async (quotes: string[], text = quotes.join('\n')) => {
      const facts = runFacts();
      await facts.accept({
        fields: [field],
        confirmed: false,
        sourceTexts: [{ documentId, text }],
        candidates: [
          {
            field,
            value: [],
            evidence: quotes.map((quote) => ({
              documentId,
              imagePath: null,
              quote,
            })),
          },
        ],
      });
      return (await facts.saved()).values[field];
    };
    expect(
      await accept([
        'Предпринимательской деятельностью не занимался, статуса ИП не имел.',
      ]),
    ).toEqual([]);
    expect(await accept([directAbsence])).toEqual([]);
    expect(
      await accept(['Предпринимательской деятельностью не занималась.']),
    ).toBeNull();
    expect(await accept(['Работаю как ИП.'])).toBeNull();
    expect(
      await accept(['Должник: Примеров Матвей Лабораториевич.']),
    ).toBeNull();
    expect(await accept(['Статуса ИП не имел.'])).toBeNull();
    expect(
      await accept(
        [directAbsence.slice(0, -1)],
        directAbsence.slice(0, -1) + ', кроме одной записи.',
      ),
    ).toBeNull();
    expect(
      await accept(
        [directAbsence.slice(0, -1)],
        directAbsence.slice(0, -1) + '\nкроме одной записи.',
      ),
    ).toBeNull();
    expect(
      await accept(
        ['Предпринимательской деятельностью не занимался, статуса ИП не имел.'],
        'В 2026 году предпринимательской деятельностью не занимался, статуса ИП не имел. Долг за 2025 год сохраняется.',
      ),
    ).toBeNull();
  },
);

test('a later passport updates equivalent automatic spelling while preserving lawyer choices', async () => {
  const initial = emptyFacts(fieldDefinitions);
  initial.values.lastName = 'Иванов';
  initial.values.firstName = 'Иван';
  initial.values.middleName = 'Иванович';
  initial.manual = ['firstName'];
  initial.confirmed = ['middleName'];
  const facts = runFacts(initial);
  const result = await facts.accept({
    fields: ['lastName', 'firstName', 'middleName'],
    confirmed: false,
    preserveExisting: true,
    passportIds: new Set([documentId]),
    candidates: [
      textCandidate('lastName', 'ИВАНОВ'),
      textCandidate('firstName', 'ИВАН'),
      textCandidate('middleName', 'ИВАНОВИЧ'),
    ],
  });
  expect((await facts.saved()).values).toMatchObject({
    lastName: 'ИВАНОВ',
    firstName: 'Иван',
    middleName: 'Иванович',
  });
  expect(result.discrepancyFields).toEqual([]);
});

test('citizenship requires a passport citation and keeps other proposals for review', async () => {
  const inferred: Candidate = {
    ...textCandidate('citizenship', 'Российская Федерация'),
    origin: 'inference',
    explanation: 'Место рождения в России',
  };
  const excerpt = {
    documentId,
    imagePath: null,
    quote: 'Паспорт гражданина Российской Федерации',
  };
  const passport: Candidate = {
    field: 'citizenship',
    value: 'Российская Федерация',
    evidence: [excerpt],
    origin: 'document',
  };
  const incidental: Candidate = {
    ...passport,
    evidence: [{ ...excerpt, quote: 'Гражданство: Российская Федерация' }],
  };
  const accept = async (candidate: Candidate) => {
    const facts = runFacts();
    await facts.accept({
      fields: ['citizenship'],
      confirmed: false,
      candidates: [candidate],
    });
    return facts.saved();
  };
  for (const candidate of [incidental, inferred]) {
    const saved = await accept(candidate);
    expect(saved.values.citizenship).toBeNull();
    expect(saved.candidates).toEqual([candidate]);
  }
  const saved = await accept(passport);
  expect(saved.values.citizenship).toBe('Российская Федерация');
  expect(
    markSelectedCandidates(saved, fieldDefinitions, bflFactPolicy),
  ).toEqual([{ ...passport, selected: true }]);
});

test('bank debt accepts only a proposed contract type supported by its citations', async () => {
  const base = {
    name: 'ООО МКК «Синтетический Кредит»',
    contractNumber: 'A-42',
    contractDate: '2025-01-03',
    amount: '720.50',
    amountDate: '2026-11-09',
    debtStatus: 'Действует',
  };
  for (const [title, expected, adjacent = ''] of [
    ['Кредитный договор', 'Кредит'],
    ['Договор по кредитной карте', 'Кредитная карта'],
    ['Договор займа', 'Заём'],
    ['Договор', 'Кредитная карта', '\nВид договора: кредитная карта'],
    ['Договор', undefined],
    [
      'Договор',
      undefined,
      '\nДоговор по кредитной карте № B-73 от 03.01.2025\nОбщая задолженность: 150,00 руб.',
    ],
    ['Договор', undefined, '; Договор по кредитной карте № B-73 от 03.01.2025'],
    [
      'Договор',
      undefined,
      ' Договор № B-73 от 03.01.2025\nВид договора: кредитная карта',
    ],
  ] as const) {
    const facts = runFacts();
    const result = await facts.accept({
      fields: ['debts'],
      confirmed: false,
      candidates: [
        {
          field: 'debts',
          value: [{ ...base, ...(expected && { type: expected }) }],
          evidence: [
            {
              documentId,
              imagePath: null,
              quote: `${base.name}
По состоянию на 09.11.2026
${title} № A-42 от 03.01.2025${adjacent}
Общая задолженность по договору № A-42: 720,50 руб.`,
            },
          ],
        },
      ],
    });
    const debt = (await facts.saved()).values.debts;
    expect(debt).toBeArrayOfSize(1);
    if (!Array.isArray(debt)) throw new Error('Expected a saved obligation');
    expect(debt[0]?.amount).toBe('720.50');
    expect(debt[0]?.type).toBe(expected);
    expect(result.discrepancyFields).toEqual(expected ? [] : ['debts']);
  }
});

test('accepts context additions without overriding or duplicating contradictory document candidates', async () => {
  const facts = runFacts();
  const first = textCandidate('personName', 'Анна');
  const second = textCandidate('personName', 'Ирина');
  const contextOnly = {
    ...textCandidate('documentNumber', '42'),
    origin: 'context' as const,
  };
  const result = await facts.accept({
    fields: ['personName', 'documentNumber'],
    confirmed: false,
    candidates: [first, second],
    contextCandidates: [{ ...first, origin: 'context' }, contextOnly],
  });

  const saved = await facts.saved();
  expect(result).toMatchObject({
    contextAccepted: true,
    missingFields: ['personName'],
    discrepancyFields: ['personName'],
  });
  expect(
    result.proposalOutcomes.map(({ stage, status }) => [stage, status]),
  ).toEqual([
    ['extraction', 'review'],
    ['extraction', 'review'],
    ['reconciliation', 'review'],
    ['reconciliation', 'applied'],
  ]);
  expect(saved.values.personName).toBeNull();
  expect(saved.values.documentNumber).toBe('42');
  expect(saved.candidates).toEqual([first, second, contextOnly]);
});

test('one calendar day from different sources fills one fact and preserves both original citations', async () => {
  const facts = runFacts();
  const candidates = [
    textCandidate('birthDate', '30.08.2003'),
    textCandidate('birthDate', '30 августа 2003 года', otherDocumentId),
  ];
  const result = await facts.accept({
    fields: ['birthDate'],
    confirmed: false,
    candidates,
  });
  const saved = await facts.saved();
  expect(result.discrepancyFields).toEqual([]);
  expect(result.missingFields).toEqual([]);
  expect(saved.values.birthDate).toBe('30.08.2003');
  expect(
    markSelectedCandidates(saved, fieldDefinitions, bflFactPolicy),
  ).toEqual(candidates.map((candidate) => ({ ...candidate, selected: true })));
});

test('money keeps original citations for equivalent words and numbers and detects one kopeck', async () => {
  const numeric = textCandidate('debtTotal', '1 234,05', documentId);
  const written = textCandidate(
    'debtTotal',
    'одна тысяча двести тридцать четыре рубля пять копеек',
    otherDocumentId,
  );
  const facts = runFacts();
  const inputs = {
    fields: ['debtTotal'] as const,
    confirmed: false,
    preserveExisting: true,
  };
  const equivalent = await facts.accept({
    ...inputs,
    candidates: [numeric, written],
  });
  expect(equivalent.discrepancyFields).toEqual([]);
  expect((await facts.saved()).values.debtTotal).toBe('1234.05');
  expect((await facts.saved()).candidates).toEqual([numeric, written]);
  const different = await facts.accept({
    ...inputs,
    candidates: [textCandidate('debtTotal', '1234.06')],
  });
  expect(different.discrepancyFields).toEqual(['debtTotal']);
  expect((await facts.saved()).values.debtTotal).toBe('1234.05');
});

test('a new group keeps its saved facts, adds support and fills unconfirmed gaps', async () => {
  const initial = emptyFacts(fieldDefinitions);
  const oldName = textCandidate('personName', 'Анна');
  const number = textCandidate('documentNumber', '42');
  const corroboratingNumber = textCandidate(
    'documentNumber',
    '42',
    otherDocumentId,
  );
  initial.values.personName = 'Анна';
  initial.values.documentNumber = '42';
  initial.values.observations = 'Решение юриста';
  initial.manual = ['observations'];
  initial.confirmed = ['documentNumber', 'city'];
  initial.candidates = [oldName, number];
  const facts = runFacts(initial);
  const anotherName = textCandidate('personName', 'Ирина', otherDocumentId);
  const city = textCandidate('city', 'Тула', otherDocumentId);
  const result = await facts.accept({
    fields: ['personName', 'documentNumber', 'city', 'observations'],
    confirmed: false,
    preserveExisting: true,
    candidates: [anotherName, corroboratingNumber, city],
    contextCandidates: [],
  });
  const saved = await facts.saved();
  expect(result.discrepancyFields).toEqual(['personName']);
  expect(saved.values).toMatchObject({
    personName: 'Анна',
    documentNumber: '42',
    city: 'Тула',
    observations: 'Решение юриста',
  });
  expect(saved.confirmed).toEqual(['documentNumber']);
  expect(saved.candidates).toEqual([
    anotherName,
    corroboratingNumber,
    city,
    oldName,
    number,
  ]);
});

test('overflowing additions leave the previously saved sources and value intact', async () => {
  const initial = emptyFacts(fieldDefinitions);
  initial.values.personName = 'Анна';
  initial.candidates = Array.from({ length: 500 }, (_, index) => ({
    field: 'personName',
    value: 'Анна',
    evidence: [
      { documentId, imagePath: null, quote: `Анна, пункт ${String(index)}` },
    ],
  }));
  const facts = runFacts(initial);
  const addition = textCandidate('personName', 'Ирина', otherDocumentId);
  const result = await facts.accept({
    fields: ['personName'],
    confirmed: false,
    preserveExisting: true,
    candidates: [addition],
    contextCandidates: [],
  });
  expect(result.contextAccepted).toBe(false);
  expect(result.proposalOutcomes).toEqual([
    { candidate: addition, stage: 'extraction', status: 'rejected' },
  ]);
  const saved = await facts.saved();
  expect(saved.values.personName).toBe('Анна');
  expect(saved.candidates).toEqual(initial.candidates);
});

test('a different calendar day is a discrepancy, an impossible date remains an unfilled proposal', async () => {
  const facts = runFacts();
  const invalid = textCandidate('passportIssuedAt', '29 февраля 2023 года');
  const result = await facts.accept({
    fields: ['birthDate', 'passportIssuedAt'],
    confirmed: false,
    candidates: [
      textCandidate('birthDate', '30.08.2003'),
      textCandidate('birthDate', '31 августа 2003 года', otherDocumentId),
      invalid,
    ],
  });
  const saved = await facts.saved();
  expect(result.discrepancyFields).toEqual(['birthDate']);
  expect(saved.values.birthDate).toBeNull();
  expect(saved.values.passportIssuedAt).toBeNull();
  expect(
    markSelectedCandidates(saved, fieldDefinitions, bflFactPolicy),
  ).toContainEqual({
    ...invalid,
    selected: false,
  });
});

test('the command merges different obligations and returns a discrepancy for incompatible cells', async () => {
  const first = tableCandidate('Договор А', '100.00');
  const second = tableCandidate('Договор Б', '200.00');
  const facts = runFacts();
  const merged = await facts.accept({
    fields: ['debts'],
    confirmed: false,
    candidates: [first, second],
  });
  const saved = await facts.saved();
  expect(merged.missingFields).toEqual([]);
  expect(merged.discrepancyFields).toEqual([]);
  expect(saved.values.debts).toEqual([
    { name: 'Тестовый банк', basis: 'Договор А', amount: '100.00' },
    { name: 'Тестовый банк', basis: 'Договор Б', amount: '200.00' },
  ]);
  expect(
    markSelectedCandidates(saved, fieldDefinitions, bflFactPolicy).map(
      ({ selected }) => selected,
    ),
  ).toEqual([true, true]);

  const conflict = await facts.accept({
    fields: ['debts'],
    confirmed: false,
    candidates: [tableCandidate('Договор А', '999.00')],
  });
  const unresolved = await facts.saved();
  expect(conflict.missingFields).toEqual(['debts']);
  expect(conflict.discrepancyFields).toEqual(['debts']);
  expect(unresolved.values.debts).toBeNull();
  expect(unresolved.candidates).toHaveLength(3);
  expect(
    markSelectedCandidates(unresolved, fieldDefinitions, bflFactPolicy).map(
      ({ selected }) => selected,
    ),
  ).toEqual([false, false, false]);

  const cleared = runFacts({
    ...saved,
    values: { ...saved.values, debts: [] },
    manual: ['debts'],
  });
  await cleared.accept({
    fields: ['debts'],
    confirmed: false,
    candidates: [tableCandidate('Договор В', '300.00')],
  });
  expect((await cleared.saved()).values.debts).toEqual([]);
});

test('keeps inferred scalar and table values for review while saving direct evidence automatically', async () => {
  const facts = runFacts();
  const quoted = textCandidate('personName', 'Анна');
  const proposals = [
    {
      ...textCandidate('documentDate', 'Дата регистрации: 22.08.2026'),
      origin: 'inference',
      value: '2026-08-21',
      explanation: 'Документ подписан за день до регистрации.',
    },
    {
      ...tableCandidate('Договор А', '300.00'),
      origin: 'inference',
      explanation: 'Сложены платежи по одному договору.',
    },
  ] satisfies Candidate[];
  const result = await facts.accept({
    fields: ['personName', 'documentDate', 'debts'],
    confirmed: false,
    candidates: [quoted],
    contextCandidates: proposals,
  });

  const saved = await facts.saved();
  expect(result.missingFields).toEqual(['documentDate', 'debts']);
  expect(result.discrepancyFields).toEqual([]);
  expect(result.proposalOutcomes.map(({ status }) => status)).toEqual([
    'applied',
    'review',
    'review',
  ]);
  expect(saved.values.personName).toBe('Анна');
  expect(saved.values.documentDate).toBeNull();
  expect(saved.values.debts).toBeNull();
  expect(saved.candidates).toEqual([quoted, ...proposals]);
  expect(
    markSelectedCandidates(saved, fieldDefinitions, bflFactPolicy).map(
      ({ selected }) => selected,
    ),
  ).toEqual([true, false, false]);
});

test('only a partial stage keeps an unproposed field from the run', async () => {
  const initial = emptyFacts(fieldDefinitions);
  initial.values.firstName = 'Мария';
  initial.values.documentNumber = '42';
  const fields = ['firstName', 'lastName', 'personName'] as const;
  const candidates = [textCandidate('personName', 'Анна')];
  const partial = runFacts(initial);
  expect(
    await partial.accept({ fields, confirmed: false, candidates }),
  ).toMatchObject({
    contextAccepted: false,
    missingFields: ['lastName'],
    discrepancyFields: [],
  });
  const saved = await partial.saved();
  expect(saved.values.firstName).toBe('Мария');
  expect(saved.values.personName).toBe('Анна');
  expect(saved.values.documentNumber).toBeNull();

  const complete = runFacts(initial);
  expect(
    await complete.accept({
      fields,
      confirmed: false,
      candidates,
      contextCandidates: [],
    }),
  ).toMatchObject({
    contextAccepted: true,
    missingFields: ['firstName', 'lastName'],
    discrepancyFields: [],
  });
  expect((await complete.saved()).values.firstName).toBeNull();
});

test('history credits the applied document proposal separately from matching proposals', async () => {
  const facts = runFacts();
  const document = textCandidate('personName', 'Анна');
  const result = await facts.accept({
    fields: ['personName'],
    confirmed: false,
    candidates: [document],
    contextCandidates: [
      { ...document, origin: 'context' },
      { ...document, origin: 'inference', explanation: 'Совпавший вывод.' },
    ],
  });
  expect((await facts.saved()).values.personName).toBe('Анна');
  expect(result.proposalOutcomes.map(({ status }) => status)).toEqual([
    'applied',
    'matched',
    'matched',
  ]);
  const repeated = await facts.accept({
    fields: ['personName'],
    confirmed: false,
    candidates: [document],
  });
  expect(repeated.proposalOutcomes[0]?.status).toBe('retained');
});

test.each(['previous', 'context'] as const)(
  'rejects overflowing %s proposals and saves the valid extraction',
  async (source) => {
    const initial = emptyFacts(fieldDefinitions);
    initial.values.firstName = 'Мария';
    const optional = textCandidate('documentNumber', '42');
    if (source === 'previous') initial.candidates = [optional];
    const facts = runFacts(initial);
    const candidates = Array.from({ length: 500 }, (_, index) =>
      textCandidate('personName', String(index)),
    );
    const result = await facts.accept({
      fields: ['firstName', 'personName'],
      confirmed: false,
      candidates,
      contextCandidates: source === 'context' ? [optional] : [],
    });
    const saved = await facts.saved();
    expect(result).toMatchObject({
      contextAccepted: false,
      missingFields: ['personName'],
      discrepancyFields: ['personName'],
    });
    expect(saved.values.firstName).toBe('Мария');
    expect(saved.candidates).toEqual(candidates);
    expect(
      result.proposalOutcomes.filter(({ stage }) => stage === 'reconciliation'),
    ).toEqual(
      source === 'context'
        ? [{ candidate: optional, stage: 'reconciliation', status: 'rejected' }]
        : [],
    );
  },
);

test('confirmed work keeps saved values while accepting and reporting new candidates', async () => {
  const initial = emptyFacts(fieldDefinitions);
  initial.values.personName = 'Мария';
  initial.confirmed = ['personName'];
  const facts = runFacts(initial);
  const proposed = textCandidate('personName', 'Анна');
  const result = await facts.accept({
    fields: ['personName'],
    confirmed: true,
    candidates: [proposed],
  });
  expect(result.discrepancyFields).toEqual(['personName']);
  const saved = await facts.saved();
  expect(saved.values.personName).toBe('Мария');
  expect(saved.candidates).toEqual([proposed]);
});

test('context preparation only reuses document candidates for unreadable sources of this run', () => {
  const raw = textCandidate('personName', 'Анна');
  const unreadable = textCandidate('lastName', 'Иванова', otherDocumentId);
  const foreign = textCandidate(
    'firstName',
    'Мария',
    '01900000-0000-7000-8000-000000000004',
  );
  expect(
    candidatesForContext(
      [raw],
      [
        textCandidate('firstName', 'Ирина'),
        unreadable,
        foreign,
        { ...unreadable, origin: 'context' },
      ],
      [documentId, otherDocumentId],
      [documentId],
    ),
  ).toEqual([raw, unreadable]);
});

test('accepts a later documented closure while keeping conflicting active balances for review', async () => {
  let evidenceNumber = 100;
  const makeDebt = (
    contractNumber: string,
    amount: string,
    amountDate: string,
    debtStatus: string,
    wording: string,
  ): Candidate => ({
    field: 'debts',
    value: [
      {
        name: 'АО Синтетический Банк',
        contractNumber,
        contractDate: '2025-01-03',
        ...(debtStatus === 'Действует' && { amount }),
        amountDate,
        debtStatus,
      },
    ],
    evidence: [
      {
        documentId:
          ref.workId.slice(0, -3) + String(evidenceNumber++).padStart(3, '0'),
        imagePath: null,
        quote:
          'АО Синтетический Банк\nДоговор № ' +
          contractNumber +
          ' от 03.01.2025\nПо состоянию на ' +
          amountDate +
          '\n' +
          wording,
      },
    ],
  });
  const first = makeDebt(
    'ACT-1',
    '100.05',
    '08.11.2026',
    'Действует',
    'Полная задолженность 100,05 руб.',
  );
  const repeat = makeDebt(
    'ACT-1',
    '100.05',
    '09.11.2026',
    'Действует',
    'Общая задолженность 100,05 руб.',
  );
  const second = makeDebt(
    'ACT-2',
    '200.06',
    '09.11.2026',
    'Действует',
    'Общая задолженность 200,06 руб.',
  );
  const changed = makeDebt(
    'ACT-1',
    '110.07',
    '10.11.2026',
    'Действует',
    'Полная задолженность 110,07 руб.',
  );
  const closing = makeDebt(
    'ACT-2',
    '0',
    '10.11.2026',
    'Закрыт',
    'Кредитный договор закрыт.',
  );
  const repayment = makeDebt(
    'ACT-2',
    '0',
    '10.11.2026',
    'Погашен',
    'Обязательства по кредитному договору исполнены в полном объеме.',
  );
  const turnover = makeDebt(
    'ACT-3',
    '9000.10',
    '09.11.2026',
    'Действует',
    'Оборот по счёту: 9000,10 руб.',
  );
  const facts = runFacts();
  const accept = (candidates: Candidate[], preserveExisting = false) =>
    facts.accept({
      fields: ['debts'],
      confirmed: false,
      candidates,
      preserveExisting,
    });

  await accept([first, repeat, second, turnover]);
  let saved = await facts.saved();
  expect(saved.values.debts).toEqual([
    expect.objectContaining({ contractNumber: 'ACT-1', amount: '100.05' }),
    expect.objectContaining({ contractNumber: 'ACT-2', amount: '200.06' }),
  ]);
  expect(saved.candidates).toHaveLength(4);
  const beforeClosure = saved;

  const negatedRepayment = makeDebt(
    'ACT-2',
    '0',
    '10.11.2026',
    'Погашен',
    'Кредит не полностью погашен.',
  );
  const incompleteObligations = makeDebt(
    'ACT-2',
    '0',
    '10.11.2026',
    'Погашен',
    'Обязательства по кредитному договору не исполнены в полном объёме.',
  );
  const negated = runFacts(beforeClosure);
  await negated.accept({
    fields: ['debts'],
    confirmed: false,
    preserveExisting: true,
    candidates: [negatedRepayment, incompleteObligations],
  });
  const afterNegation = await negated.saved();
  expect(afterNegation.candidates).toContainEqual(negatedRepayment);
  expect(afterNegation.candidates).toContainEqual(incompleteObligations);
  expect(
    obligationAmounts(afterNegation.values.debts, null).debts,
  ).toMatchObject([
    { contractNumber: 'ACT-1', amount: '100,05' },
    { contractNumber: 'ACT-2', amount: '200,06' },
  ]);

  const repaid = runFacts(beforeClosure);
  await repaid.accept({
    fields: ['debts'],
    confirmed: false,
    preserveExisting: true,
    candidates: [repayment],
  });
  const afterRepayment = await repaid.saved();
  expect(afterRepayment.values.debts).toMatchObject([
    { contractNumber: 'ACT-1', amount: '100.05' },
    { contractNumber: 'ACT-2', debtStatus: 'Погашен' },
  ]);
  expect(
    obligationAmounts(afterRepayment.values.debts, null).debts,
  ).toMatchObject([{ contractNumber: 'ACT-1', amount: '100,05' }]);

  const result = await accept([changed, closing], true);
  saved = await facts.saved();
  expect(saved.values.debts).toEqual([
    expect.objectContaining({ contractNumber: 'ACT-1', amount: '100.05' }),
    expect.objectContaining({
      contractNumber: 'ACT-2',
      debtStatus: 'Закрыт',
    }),
  ]);
  expect(saved.candidates).toHaveLength(6);
  expect(result.discrepancyFields).toContain('debts');
  expect(obligationAmounts(saved.values.debts, null).debts).toMatchObject([
    { contractNumber: 'ACT-1', amount: '100,05' },
  ]);

  for (const review of ['manual', 'confirmed'] as const) {
    const reviewed = runFacts({ ...beforeClosure, [review]: ['debts'] });
    await reviewed.accept({
      fields: ['debts'],
      confirmed: false,
      preserveExisting: true,
      candidates: [closing],
    });
    expect((await reviewed.saved()).values.debts).toEqual(
      beforeClosure.values.debts,
    );
  }
});

test('keeps the latest documented amount of a new debt when reconciliation has no output', async () => {
  const debt = (
    contractNumber: string,
    amount: string,
    date: string,
    source: string,
  ): Candidate => ({
    field: 'debts',
    value: [
      {
        name: 'АО Синтетический Банк',
        contractNumber,
        contractDate: '03.01.2025',
        amount,
        amountDate: date,
        debtStatus: 'Действует',
      },
    ],
    evidence: [
      {
        documentId: source,
        imagePath: null,
        quote: `АО Синтетический Банк\nДоговор № ${contractNumber} от 03.01.2025\nПо состоянию на ${date}\nПолная задолженность ${amount.replace('.', ',')} руб.`,
      },
    ],
  });
  const earlier = debt('A-51', '151000.00', '28.10.2026', documentId);
  const earlierProof = earlier.evidence[0];
  if (!earlierProof) throw new Error('Expected a dated certificate');
  earlierProof.quote = earlierProof.quote.replace(
    'Договор №',
    'Кредитный договор №',
  );
  const latest = debt('A-51', '145006.47', '18.11.2026', otherDocumentId);
  const second = debt('A-52', '11500.25', '18.11.2026', otherDocumentId);
  const third = debt('A-62', '15993.53', '20.11.2026', documentId);
  const candidates = [earlier, latest, second, third];
  const facts = runFacts();
  const result = await facts.accept({
    fields: ['debts'],
    confirmed: false,
    preserveExisting: true,
    candidates,
  });
  const saved = await facts.saved();
  expect(result.contextAccepted).toBe(false);
  for (const candidate of candidates)
    expect(saved.candidates).toContainEqual(candidate);
  expect(obligationAmounts(saved.values.debts, null).debts).toMatchObject([
    { contractNumber: 'A-51', amount: '145006,47' },
    { contractNumber: 'A-52', amount: '11500,25' },
    { contractNumber: 'A-62', amount: '15993,53' },
  ]);

  const ambiguous = runFacts();
  const conflict = await ambiguous.accept({
    fields: ['debts'],
    confirmed: false,
    candidates: [
      earlier,
      latest,
      debt('A-51', '160000.00', '18.11.2026', documentId),
    ],
  });
  expect(conflict.discrepancyFields).toContain('debts');
  expect((await ambiguous.saved()).values.debts).toBeNull();

  const crossed = debt('A-51', '151000.00', '22.11.2026', documentId);
  crossed.evidence = [
    {
      documentId,
      imagePath: null,
      quote:
        earlierProof.quote +
        '\nДоговор № B-73 от 03.01.2025\nПо состоянию на 22.11.2026\nПолная задолженность 500,00 руб.',
    },
  ];
  const crossedFacts = runFacts();
  const crossedResult = await crossedFacts.accept({
    fields: ['debts'],
    confirmed: false,
    candidates: [crossed, latest],
  });
  expect(crossedResult.discrepancyFields).toContain('debts');
  expect((await crossedFacts.saved()).values.debts).toBeNull();
});

test('keeps a grouped amount with its contract and distinguishes a later numeric contract', async () => {
  const firstQuote = [
    'АО Синтетический Банк',
    'Кредитный договор № QA-51 от 23.05.2024',
    'По состоянию на 27.04.2026 общая задолженность по договору составила 696 697,99 руб.',
  ].join('\n');
  const secondQuote = [
    'Кредитный договор 696 от 16.06.2024',
    'По состоянию на 22.11.2026 общая задолженность составила 500,00 руб.',
  ].join('\n');
  const first = {
    name: 'АО Синтетический Банк',
    contractNumber: 'QA-51',
    contractDate: '23.05.2024',
    amountDate: '27.04.2026',
    amount: '696697.99',
    debtStatus: 'Действует',
  };
  const second = {
    ...first,
    contractNumber: '696',
    contractDate: '16.06.2024',
    amountDate: '22.11.2026',
    amount: '500.00',
  };
  const facts = runFacts();
  await facts.accept({
    fields: ['debts'],
    confirmed: false,
    candidates: [
      {
        field: 'debts',
        value: [first],
        evidence: [{ documentId, imagePath: null, quote: firstQuote }],
      },
      {
        field: 'debts',
        value: [second],
        evidence: [
          { documentId, imagePath: null, quote: first.name },
          { documentId, imagePath: null, quote: secondQuote },
        ],
      },
    ],
    sourceTexts: [{ documentId, text: `${firstQuote}\n${secondQuote}` }],
  });
  expect((await facts.saved()).values.debts).toEqual([first, second]);
});

test('does not use a balance from a different contract whose number is beside a decimal amount in a table', async () => {
  const name = 'АО Синтетический Банк';
  const text = [
    name,
    'Кредитный договор № QA-51 от 23.05.2024',
    '<tr><td>Кредитный договор 696</td><td>697,99 руб.</td></tr>',
    'Дата заключения договора: 16.06.2024',
    'По состоянию на 22.11.2026 общая задолженность составила 697,99 руб.',
  ].join('\n');
  const facts = runFacts();
  await facts.accept({
    fields: ['debts'],
    confirmed: false,
    candidates: [
      {
        field: 'debts',
        value: [
          {
            name,
            contractNumber: 'QA-51',
            contractDate: '23.05.2024',
            amountDate: '22.11.2026',
            amount: '697.99',
            debtStatus: 'Действует',
          },
        ],
        evidence: [{ documentId, imagePath: null, quote: text }],
      },
    ],
    sourceTexts: [{ documentId, text }],
  });
  expect((await facts.saved()).values.debts).toBeNull();
});

test('a newer certificate blocks an old balance even when its extraction produced no usable row', async () => {
  const contract = {
    name: 'АО Синтетический Банк',
    contractNumber: 'QA-VT-51',
    contractDate: '23.05.2024',
    debtStatus: 'Действует',
  };
  const amountEvidence = (date: string, amount: string) =>
    [
      'Справка о размере задолженности',
      'АО Синтетический Банк',
      `Расчёт по состоянию на ${date}.`,
      'Кредитный договор № QA-VT-51 от 23.05.2024.',
      `Полная задолженность по договору № QA-VT-51 — ${amount.replace('.', ',')} руб.`,
    ].join('\n');
  const earlier: Candidate = {
    field: 'debts',
    value: [{ ...contract, amount: '151000.00', amountDate: '28.10.2026' }],
    evidence: [
      {
        documentId,
        imagePath: null,
        quote: amountEvidence('28.10.2026', '151000.00'),
      },
    ],
  };
  const currentText =
    amountEvidence('18.11.2026', '145006.47') +
    '\nКредитный договор № QA-VT-52 от 16.06.2024.\nПолная задолженность 11 500,25 руб.';
  const current: Candidate = {
    ...earlier,
    value: [{ ...contract, amount: '145006.47', amountDate: '18.11.2026' }],
    evidence: [
      { documentId: otherDocumentId, imagePath: null, quote: currentText },
    ],
  };
  const previousSource = { documentId, text: earlier.evidence[0]?.quote ?? '' };
  const input = {
    fields: ['debts'] as const,
    confirmed: false,
    preserveExisting: true,
    sourceTexts: [
      { documentId: otherDocumentId, text: currentText },
      previousSource,
    ],
  };
  const facts = runFacts();
  const held = await facts.accept({ ...input, candidates: [earlier] });
  expect((await facts.saved()).values.debts).toBeNull();
  expect(held.missingFields).toContain('debts');
  expect(held.proposalOutcomes).toMatchObject([
    { candidate: earlier, status: 'review' },
  ]);

  const initial = emptyFacts(fieldDefinitions);
  initial.values.debts = earlier.value;
  const existing = runFacts(initial);
  await existing.accept({ ...input, candidates: [] });
  expect((await existing.saved()).values.debts).toBeNull();

  const rejected = runFacts(initial);
  await rejected.accept({
    ...input,
    candidates: [
      earlier,
      {
        ...current,
        value: [{ ...contract, amount: '999.99', amountDate: '18.11.2026' }],
      },
    ],
  });
  expect((await rejected.saved()).values.debts).toBeNull();

  const withLatest = runFacts(initial);
  await withLatest.accept({ ...input, candidates: [earlier, current] });
  expect((await withLatest.saved()).values.debts).toEqual(current.value);

  const unrelated = runFacts();
  await unrelated.accept({
    ...input,
    candidates: [earlier],
    sourceTexts: [
      {
        documentId: otherDocumentId,
        text: currentText.replaceAll('QA-VT-51', 'QA-VT-50'),
      },
      previousSource,
    ],
  });
  expect((await unrelated.saved()).values.debts).toEqual(earlier.value);

  const mixedDates = runFacts();
  await mixedDates.accept({
    ...input,
    candidates: [earlier],
    sourceTexts: [
      {
        documentId,
        text:
          amountEvidence('28.10.2026', '151000.00') +
          '\nДоговор № QA-VT-52 от 16.06.2024, по состоянию на 18.11.2026.\nПолная задолженность 11 500,25 руб.',
      },
    ],
  });
  expect((await mixedDates.saved()).values.debts).toEqual(earlier.value);

  const blocks = [
    'Справка о размере задолженности',
    contract.name,
    'Кредитный договор № QA-VT-51 от 23.05.2024.',
    'Расчёт по состоянию на 18.11.2026.',
    'Полная задолженность 145 006,47 руб.',
    'Кредитный договор № QA-VT-52 от 16.06.2024.',
    'Расчёт по состоянию на 20.11.2026.',
    'Полная задолженность 11 500,25 руб.',
  ];
  const crossed = runFacts();
  await crossed.accept({
    ...input,
    sourceTexts: [
      { documentId: otherDocumentId, text: blocks.join('\n') },
      previousSource,
    ],
    candidates: [
      earlier,
      {
        ...current,
        value: [{ ...contract, amount: '11500.25', amountDate: '18.11.2026' }],
        evidence: [
          {
            documentId: otherDocumentId,
            imagePath: null,
            quote: blocks.slice(0, 4).join('\n'),
          },
          {
            documentId: otherDocumentId,
            imagePath: null,
            quote: 'Полная задолженность 11 500,25 руб.',
          },
        ],
      },
    ],
  });
  expect((await crossed.saved()).values.debts).toBeNull();

  const noNumberSign = runFacts();
  const missingFirstAmount = blocks
    .filter((line) => !line.includes('145 006,47'))
    .join('\n')
    .replaceAll('№ ', '');
  await noNumberSign.accept({
    ...input,
    sourceTexts: [
      { documentId: otherDocumentId, text: missingFirstAmount },
      previousSource,
    ],
    candidates: [
      earlier,
      {
        ...current,
        value: [{ ...contract, amount: '11500.25', amountDate: '18.11.2026' }],
        evidence: [
          {
            documentId: otherDocumentId,
            imagePath: null,
            quote: missingFirstAmount,
          },
        ],
      },
    ],
  });
  expect((await noNumberSign.saved()).values.debts).toBeNull();
});

test('accepts a credit certificate with adjacent contract number and date fields from one evidence block', async () => {
  const row = {
    name: 'АО Синтетический Банк',
    contractNumber: 'A-42',
    contractDate: '2025-01-03',
    amount: '720.50',
    amountDate: '2026-11-09',
    debtStatus: 'Действует',
  };
  const numberLine = 'Номер договора: A-42';
  const dateLine = 'Дата заключения договора: 03.01.2025';
  const sharedLines =
    'АО Синтетический Банк\nПо состоянию на 09.11.2026\nОбщая задолженность: 720,50 руб.';
  const accept = async (quotes: string[]) => {
    const facts = runFacts();
    await facts.accept({
      fields: ['debts'],
      confirmed: false,
      candidates: [
        {
          field: 'debts',
          value: [row],
          evidence: quotes.map((quote) => ({
            documentId,
            imagePath: null,
            quote,
          })),
        },
      ],
    });
    return (await facts.saved()).values.debts;
  };

  expect(await accept([sharedLines + '\n' + numberLine, dateLine])).toBeNull();
  expect(
    await accept([
      [sharedLines, numberLine, 'Номер договора: A-43', dateLine].join('\n'),
    ]),
  ).toBeNull();
  expect(
    await accept([[sharedLines, numberLine, dateLine].join('\n')]),
  ).toEqual([row]);
});

test('fills a cited breakdown for the recorded date without replacing a lawyer’s balance or restoring an excluded row', async () => {
  const fields = fieldDefinitions
    .filter(({ key }) => key === 'debts')
    .map((field) => ({
      ...field,
      columns: [
        ...field.columns,
        { key: 'creditorRef', label: 'Связь с кредитором', maxLength: 80 },
      ],
    }));
  const proof = { documentId, revision: 1, fragmentId: 'b6' };
  const id = '01900000-0000-7000-8000-000000000004';
  const excluded = '01900000-0000-7000-8000-000000000005';
  const contract = {
    name: 'АО Синтетический Банк',
    contractNumber: 'QA-VT-51',
    contractDate: '23.05.2024',
    debtStatus: 'Действует',
    amountDate: '18.11.2026',
  };
  const balanceQuote =
    'Полная задолженность по договору № QA-VT-51 — 145 006,47 руб.';
  const quote = [
    'Справка о размере задолженности',
    'АО Синтетический Банк',
    'Расчёт по состоянию на 18.11.2026.',
    'Кредитный договор № QA-VT-51 от 23.05.2024.',
    balanceQuote,
    'Проценты — 506,47 руб.',
  ].join('\n');
  const unrelated = [
    'Справка о размере задолженности',
    'АО Синтетический Банк',
    'Расчёт по состоянию на 18.11.2026.',
    'Кредитный договор № QA-VT-53 от 23.05.2024.',
    'Полная задолженность по договору № QA-VT-53 — 2 000,00 руб.',
  ].join('\n');
  const initial = emptyFacts(fields);
  initial.values.debts = [{ ...contract, amount: '145000.00', interest: null }];
  initial.obligations = {
    debts: {
      rows: [{ id, manual: ['amount'], balanceEvidence: proof, balanceQuote }],
      history: [
        {
          id: excluded,
          actorId: 'lawyer',
          revision: 1,
          before: {
            ...contract,
            contractNumber: 'QA-VT-53',
            amount: '2000.00',
          },
          after: null,
          beforePosition: 1,
          afterPosition: null,
          beforeEvidence: null,
          afterEvidence: null,
          exclusionReason: 'Дублирует закрытый договор',
        },
      ],
    },
  };
  const prepared = (sourceRevision: number, asOf = '18.11.2026') => {
    const currentText = quote.replace('18.11.2026', asOf);
    return {
      fields: ['debts'],
      confirmed: false,
      candidates: [
        {
          field: 'debts',
          value: [
            {
              ...contract,
              amountDate: asOf,
              amount: '145006.47',
              interest: '506.47',
            },
          ],
          evidence: [{ documentId, imagePath: null, quote: currentText }],
        },
        {
          field: 'debts',
          value: [
            { ...contract, contractNumber: 'QA-VT-53', amount: '2000.00' },
          ],
          evidence: [
            { documentId: otherDocumentId, imagePath: null, quote: unrelated },
          ],
        },
      ],
      sourceTexts: [
        { documentId, revision: sourceRevision, text: currentText },
        { documentId: otherDocumentId, revision: 1, text: unrelated },
      ],
    };
  };
  for (const input of [prepared(2), prepared(1, '19.11.2026')]) {
    const facts = runFacts(initial, fields);
    await facts.accept(input);
    expect((await facts.saved()).values.debts).toEqual(initial.values.debts);
  }
  for (const [name, contractDate, inn] of [
    ['АО Другой Банк', '23.05.2024', undefined],
    [contract.name, '24.05.2024', '7702070139'],
  ] as const) {
    const changed = prepared(1);
    const changedText = quote
      .replace(contract.name, name)
      .replace(contract.contractDate, contractDate)
      .concat(inn ? '\nИНН ' + inn : '');
    const distinctCandidate: Candidate = {
      field: 'debts',
      value: [
        {
          ...contract,
          name,
          contractDate,
          ...(inn && { inn }),
          type: 'Кредит',
          amount: '145006.47',
          interest: '506.47',
        },
      ],
      evidence: [{ documentId, imagePath: null, quote: changedText }],
    };
    changed.sourceTexts[0] = { documentId, revision: 1, text: changedText };
    const separate = runFacts(
      {
        ...initial,
        values: {
          ...initial.values,
          debts: [
            {
              ...contract,
              ...(inn && { inn }),
              amount: '145000.00',
              interest: null,
            },
          ],
        },
        obligations: {
          debts: {
            rows: [
              {
                id,
                manual: ['amount'],
                balanceEvidence: proof,
                balanceQuote: 'Справка о размере задолженности',
              },
            ],
            history: [],
          },
        },
      },
      fields,
    );
    await separate.accept({
      ...changed,
      candidates: [distinctCandidate, ...changed.candidates.slice(1)],
    });
    const debts = (await separate.saved()).values.debts;
    expect(Array.isArray(debts) && debts[0]).toMatchObject({
      name: contract.name,
      contractDate: contract.contractDate,
      interest: null,
    });
    expect(Array.isArray(debts) && debts[0]).not.toHaveProperty('type');
    expect(Array.isArray(debts) && debts[1]).toMatchObject({
      name,
      contractDate,
      type: 'Кредит',
      interest: '506.47',
    });
  }

  const facts = runFacts(initial, fields);
  await facts.accept(prepared(1));
  expect((await facts.saved()).values.debts).toMatchObject([
    {
      contractNumber: 'QA-VT-51',
      amount: '145000.00',
      amountDate: '18.11.2026',
      interest: '506.47',
    },
  ]);
  expect((await facts.saved()).obligations?.debts?.history).toHaveLength(1);

  const additionalId = '01900000-0000-7000-8000-000000000006';
  const additionalText = unrelated.replaceAll('QA-VT-53', 'QA-VT-52');
  const input = prepared(1);
  input.candidates.push({
    field: 'debts',
    value: [{ ...contract, contractNumber: 'QA-VT-52', amount: '2000.00' }],
    evidence: [
      { documentId: additionalId, imagePath: null, quote: additionalText },
    ],
  });
  input.sourceTexts.push({
    documentId: additionalId,
    revision: 1,
    text: additionalText,
  });
  await facts.accept(input);
  const expanded = await facts.saved();
  expect(expanded.values.debts).toMatchObject([
    { contractNumber: 'QA-VT-51', amount: '145000.00', interest: '506.47' },
    { contractNumber: 'QA-VT-52', amount: '2000.00' },
  ]);
  const rows = expanded.obligations?.debts?.rows;
  expect(rows).toMatchObject([
    { id, manual: ['amount'], balanceEvidence: proof },
    { manual: [], balanceEvidence: null },
  ]);
  expect(rows?.[1]?.id).toBeString();
  expect(rows?.[1]?.id).not.toBe(id);
  await facts.accept(input);
  const repeated = await facts.saved();
  expect(repeated.values.debts).toEqual(expanded.values.debts);
  expect(repeated.obligations?.debts).toEqual(expanded.obligations?.debts);
});

test.each([
  'none',
  'unknown',
  'excluded',
  'legacy exclusion',
  'none after exclusion',
] as const)(
  'projects sourced contracts after saving %s as the group state',
  async (state) => {
    const fields = fieldDefinitions
      .filter(({ key }) => key === 'debts')
      .map((field) => ({
        ...field,
        columns: [
          ...field.columns,
          { key: 'creditorRef', label: 'Связь с кредитором', maxLength: 80 },
        ],
      }));
    let facts = runFacts(emptyFacts(fields), fields);
    const cells = {
      name: 'АО Синтетический Банк',
      contractDate: '23.05.2024',
      amountDate: '18.11.2026',
      debtStatus: 'Действует',
      contractNumber: 'QA-VT-51',
      amount: '2000.00',
    };
    const documents = [documentId, otherDocumentId];
    const candidates = ['QA-VT-51', 'QA-VT-52'].map((contractNumber, index) => {
      const quote = [
        'Справка о размере задолженности',
        cells.name,
        'Расчёт по состоянию на 18.11.2026.',
        'Кредитный договор № ' + contractNumber + ' от 23.05.2024.',
        'Полная задолженность по договору № ' +
          contractNumber +
          ' — 2 000,00 руб.',
      ].join('\n');
      return {
        field: 'debts',
        value: [{ ...cells, contractNumber }],
        evidence: [
          {
            documentId: documents[index] ?? documentId,
            imagePath: null,
            quote,
          },
        ],
      };
    });
    const excludedLast =
      state === 'excluded' ||
      state === 'legacy exclusion' ||
      state === 'none after exclusion';
    const explicitAbsence =
      state === 'none' || state === 'none after exclusion';
    if (excludedLast) {
      const row = { id: '01900000-0000-7000-8000-000000000004', cells };
      await facts.edit({ debts: [row] }, 1);
      await facts.edit(
        { debts: [{ ...row, exclusionReason: 'Дублирует закрытый договор' }] },
        2,
      );
      const excluded = await facts.saved();
      if (state === 'legacy exclusion')
        facts = runFacts(
          { ...excluded, values: { ...excluded.values, debts: [] } },
          fields,
        );
      else expect(excluded.values.debts).toBeNull();
      if (state === 'none after exclusion') await facts.edit({ debts: [] }, 3);
    } else {
      await facts.edit({ debts: [] }, 1);
      if (state === 'unknown') await facts.edit({ debts: null }, 2);
    }
    const input = {
      fields: ['debts'],
      confirmed: state === 'legacy exclusion',
      preserveExisting: true,
      candidates,
      sourceTexts: candidates.flatMap(({ evidence }) =>
        evidence.map(({ documentId, quote }) => ({
          documentId,
          revision: 1,
          text: quote,
        })),
      ),
    };
    await facts.accept(input);
    const accepted = await facts.saved();
    const rows = accepted.values.debts;
    expect(
      Array.isArray(rows) && rows.map(({ contractNumber }) => contractNumber),
    ).toEqual(
      explicitAbsence
        ? []
        : state === 'unknown'
          ? ['QA-VT-51', 'QA-VT-52']
          : ['QA-VT-52'],
    );
    if (excludedLast)
      expect(accepted.obligations?.debts?.history.at(-1)).toMatchObject({
        exclusionReason: 'Дублирует закрытый договор',
        before: { contractNumber: 'QA-VT-51' },
        after: null,
      });
  },
);
