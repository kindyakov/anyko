import { expect, test } from 'bun:test';

import { strFromU8, unzipSync } from 'fflate';

import { generateDocument } from '../../packages/backend/src/modules/generation';
import { readFieldValues } from '../../packages/backend/src/profiles/bfl/fields';
import { createProcessingProfiles } from '../../packages/backend/src/runtime/processing-profiles';
import {
  requirePackage,
  templateBytes,
} from '../../packages/backend/src/runtime/template-assets';
import { prepareTemplate } from '../../packages/document-values/src/template-filling';
import providerFixtures from '../fixtures/bfl-acceptance/provider-fixtures.json';

const referenceDate = '2026-11-21';
const identity = Object.fromEntries(
  providerFixtures.dismissed.candidates
    .filter(({ field }) =>
      ['firstName', 'lastName', 'middleName', 'citizenship'].includes(field),
    )
    .map(({ field, value }) => [field, value]),
);
const facts = readFieldValues({
  ...identity,
  documentDate: '21.11.2026',
  inn: null,
  previousNames: 'ФИО не менялись.',
  realEstate: [
    {
      category: 'квартира',
      description: 'Квартира в тестовом доме А',
      identifier: '00:00:0000000:87',
      ownership: 'Долевая',
      area: '33,1',
    },
    {
      category: 'квартира',
      description: 'Квартира в тестовом доме Б',
      ownership: 'Индивидуальная',
      area: '42,8',
    },
  ],
  vehicles: null,
  cashOnHand: '21000.00',
  debts: [
    {
      name: 'АО "ТЕСТОВЫЙ БАНК"',
      type: 'Кредит',
      contractNumber: 'TEST-87',
      contractDate: '01.03.2025',
      amount: '12000.50',
    },
  ],
  businessDebts: [],
});

test('statement filling uses the explicit reference date when the draft has no filing date', () => {
  const pack = requirePackage('bfl-bankruptcy-v14');
  const document = pack.documents.find(({ id }) => id === 'statement');
  if (!document) throw new Error('Missing statement');
  const values = {
    ...facts,
    documentDate: null,
    employmentHistory: [
      { employer: 'ООО Пример', date: '01.11.2026', event: 'Приём' },
      { employer: 'ООО Пример', date: '25.11.2026', event: 'Увольнение' },
    ],
  };
  const definition = { fields: pack.fields, ...document };
  expect(
    prepareTemplate(definition, values, { referenceDate }).scalars
      .employmentDetails,
  ).toContain('осуществляю трудовую деятельность в ООО Пример');
  expect(
    prepareTemplate(definition, values, { referenceDate: '2026-11-30' }).scalars
      .employmentDetails,
  ).toBe('В настоящее время не осуществляю трудовую деятельность.');
});

function paragraphText(xml: string): string[] {
  return [...xml.matchAll(/<w:p(?:\s[^>]*)?>.*?<\/w:p>/gsu)].map(
    ([paragraph]) =>
      [
        ...paragraph.matchAll(
          /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:(br|tab)(?:\s[^>]*)?\/>/gu,
        ),
      ]
        .map(
          ([, text, separator]) => text ?? (separator === 'tab' ? '\t' : '\n'),
        )
        .join(''),
  );
}

function docxTextAndTables(bytes: Uint8Array): string {
  const part = unzipSync(bytes)['word/document.xml'];
  if (!part) throw new Error('Missing word/document.xml');
  const xml = strFromU8(part);
  return [
    ...xml.matchAll(
      /<w:tbl(?:\s[^>]*)?>.*?<\/w:tbl>|<w:p(?:\s[^>]*)?>.*?<\/w:p>/gsu,
    ),
  ]
    .flatMap(([block]) => {
      if (!block.startsWith('<w:tbl'))
        return paragraphText(block)
          .map((text) => text.trimEnd())
          .filter(Boolean);
      const rows = [...block.matchAll(/<w:tr(?:\s[^>]*)?>.*?<\/w:tr>/gsu)].map(
        ([row]) =>
          [...row.matchAll(/<w:tc(?:\s[^>]*)?>.*?<\/w:tc>/gsu)]
            .map(([cell]) => {
              const span = /<w:gridSpan w:val="(\d+)"\s*\/>/u.exec(cell)?.[1];
              const merge = /<w:vMerge(?: w:val="([^"]+)")?\s*\/>/u.exec(cell);
              const text = paragraphText(cell).join('\n');
              return [
                ...(span ? [`span=${span}`] : []),
                ...(merge ? [`merge=${merge[1] ?? 'continue'}`] : []),
                JSON.stringify(text),
              ].join(' ');
            })
            .join(' | '),
      );
      return ['<table>', ...rows, '</table>'];
    })
    .join('\n');
}

test('the BFL pilot previews the same filing date in all four places filled in the real forms', () => {
  const resolved =
    createProcessingProfiles(false).resolve('bfl-bankruptcy-v16');
  const context = {
    referenceDate: '2026-12-27',
    defaultDocumentDate: '27.12.2026',
  };
  const expectedPlaces: Record<string, number> = {
    statement: 2,
    inventory: 1,
    creditors: 1,
  };
  for (const form of resolved.description.documents) {
    for (const amountDate of ['01.03.2025', '12.02.2025']) {
      const values = {
        ...facts,
        documentDate: null,
        debts: [
          {
            name: 'Тестовый банк',
            contractNumber: 'DATE-01',
            contractDate: '11.01.2025',
            amountDate,
            amount: '12000.50',
          },
        ],
      };
      const preview = prepareTemplate(
        { ...form, fields: resolved.description.fields },
        values,
        context,
      );
      expect(preview.scalars.documentDate).toBe('27.12.2026 г.');
      const text = docxTextAndTables(
        generateDocument(
          resolved.templateBytes(form.version),
          resolved.templateData(values, form, context),
        ),
      );
      expect(text.match(/27\.12\.2026 г\./gu)).toHaveLength(
        expectedPlaces[form.id] ?? 0,
      );
    }
  }
});

test('the BFL pilot fills registration in all three forms and leaves unknown transactions unanswered', () => {
  const resolved =
    createProcessingProfiles(false).resolve('bfl-bankruptcy-v16');
  const address = '000000, г. Пример, ул. Синтетическая, д. 71';
  const values = { ...facts, registrationAddress: address };
  for (const document of resolved.description.documents) {
    const render = (answer: string | null) =>
      docxTextAndTables(
        generateDocument(
          resolved.templateBytes(document.version),
          resolved.templateData(
            { ...values, majorTransactionsAnswer: answer },
            document,
            referenceDate,
          ),
        ),
      );
    const unknown = render(null);
    expect(unknown).toContain(address);
    expect(unknown).not.toContain('и прожива');
    if (document.id === 'statement') {
      expect(unknown).not.toContain('мной не были совершены сделки');
      expect(render('no')).toContain('мной не были совершены сделки');
      expect(render('yes')).toContain('мной были совершены сделки');
    }
  }
});

test('the BFL pilot groups only explicitly linked creditors and keeps every recorded contract', () => {
  const resolved =
    createProcessingProfiles(false).resolve('bfl-bankruptcy-v16');
  const values = {
    ...facts,
    debts: [
      {
        name: 'АО «Банк Пример»',
        creditorRef: 'bank-a',
        contractNumber: 'LINK-01',
        amount: '1000.50',
      },
      {
        name: 'АО «Банк Пример»',
        creditorRef: 'bank-a',
        contractNumber: 'LINK-02',
        amount: '2000.75',
      },
      {
        name: 'АО «Банк Пример»',
        contractNumber: 'SEPARATE-01',
        amount: '4000.00',
      },
    ],
  };
  const render = (id: string, input: typeof values) => {
    const form = resolved.description.documents.find(
      (document) => document.id === id,
    );
    if (!form) throw new Error(`Missing ${id}`);
    return docxTextAndTables(
      generateDocument(
        resolved.templateBytes(form.version),
        resolved.templateData(input, form, referenceDate),
      ),
    );
  };
  const statement = render('statement', values);
  const groups = statement
    .split('\n')
    .filter((line) =>
      line
        .trimStart()
        .startsWith('Неспособность удовлетворить требования кредитора'),
    );
  expect(groups).toHaveLength(2);
  expect(groups[0]).toMatch(/LINK-01.*LINK-02/u);
  expect(groups[1]).toContain('SEPARATE-01');
  const creditors = render('creditors', values);
  const contracts = creditors
    .split('\n')
    .filter((line) => /LINK-|SEPARATE-/u.test(line));
  expect(contracts).toHaveLength(3);
  expect(contracts[0]).toContain('LINK-01');
  expect(contracts[1]).toContain('LINK-02');
  expect(contracts[2]).toContain('SEPARATE-01');
  expect(creditors).toContain('Итого по договорам: 7 001,25 руб.');
  const partial = {
    ...values,
    debts: values.debts.map((row) =>
      row.contractNumber === 'LINK-02' ? { ...row, amount: '' } : row,
    ),
  };
  expect(render('creditors', partial)).toContain(
    'Итого по договорам: ______________ руб.',
  );
});

test('all pilot forms preserve their source styles and populate long multi-row samples', () => {
  const profiles = createProcessingProfiles(false);
  const pilot = profiles.resolve('bfl-bankruptcy-v16');
  const previous = profiles.resolve('bfl-bankruptcy-v15');
  const values = {
    ...facts,
    registrationAddress:
      '000000, муниципальный округ Тестовый, населённый пункт Синтетический, улица Проверочная, дом 32, строение 15, квартира 104',
    debts: Array.from({ length: 42 }, (_, index) => ({
      name: `Тестовый кредитор ${String(index + 1).padStart(2, '0')}`,
      amount: '100.00',
      contractNumber: `CHECK-${String(index + 1).padStart(2, '0')}`,
    })),
    realEstate: Array.from({ length: 34 }, (_, index) => ({
      category: 'квартира',
      description: `Контрольная квартира ${String(index + 1).padStart(2, '0')}`,
      address: 'улица Синтетическая, дом 1',
    })),
  };
  for (const form of pilot.description.documents) {
    const earlier = previous.description.documents.find(
      ({ id }) => id === form.id,
    );
    if (!earlier) throw new Error(`Missing reference for ${form.id}`);
    const preview = prepareTemplate(
      { ...form, fields: pilot.description.fields },
      values,
      { referenceDate },
    );
    expect(preview.scalars.registrationAddress).toBe(
      values.registrationAddress,
    );
    expect(preview.scalars.inn).toBe('[не заполнено]');
    const baseline = unzipSync(previous.templateBytes(earlier.version));
    const source = pilot.templateBytes(form.version);
    const filled = generateDocument(
      source,
      pilot.templateData(values, form, referenceDate),
    );
    const parts = unzipSync(filled);
    for (const path of [
      'word/styles.xml',
      'word/numbering.xml',
      'word/theme/theme1.xml',
    ]) {
      expect(parts[path]).toEqual(baseline[path]);
    }
    const text = docxTextAndTables(filled);
    expect(text).toContain(values.registrationAddress);
    expect(text).not.toMatch(/\{[a-zA-Z#/]\w*\}/u);
    if (form.id === 'inventory') {
      expect(text).toContain('Опись имущества гражданина');
      expect(
        text.split('\n').filter((line) => /Контрольная квартира/u.test(line)),
      ).toHaveLength(34);
    } else {
      expect(
        text.split('\n').filter((line) => /CHECK-\d{2}/u.test(line)),
      ).toHaveLength(42);
    }
    if (form.id === 'creditors') {
      expect(preview.scalars.debtTotal).toBe('4 200,00');
      expect(
        preview.repeating.debts?.map(
          ({ basis }) => basis?.match(/CHECK-\d{2}/u)?.[0],
        ),
      ).toEqual(values.debts.map(({ contractNumber }) => contractNumber));
      expect(
        [...text.matchAll(/CHECK-\d{2}/gu)].map(([number]) => number),
      ).toEqual(values.debts.map(({ contractNumber }) => contractNumber));
      expect(text).toContain('Итого по договорам: 4 200,00 руб.');
    }
    if (form.id === 'statement')
      expect(text).toContain(
        'О ПРИЗНАНИИ ГРАЖДАНИНА НЕСОСТОЯТЕЛЬНЫМ (БАНКРОТОМ)',
      );
  }
});

test('v13 keeps the v12 form text and grid and adds the recorded cadastral number', () => {
  const profiles = createProcessingProfiles(false);
  const archived = profiles.resolve('bfl-bankruptcy-v12');
  const cadastral = profiles.resolve('bfl-bankruptcy-v13');
  const render = (resolved: typeof archived, id: string) => {
    const document = resolved.description.documents.find(
      (item) => item.id === id,
    );
    if (!document) throw new Error(`Missing ${id}`);
    return docxTextAndTables(
      generateDocument(
        resolved.templateBytes(document.version),
        resolved.templateData(facts, document, referenceDate),
      ),
    );
  };
  for (const id of ['statement', 'creditors'])
    expect(render(cadastral, id)).toBe(render(archived, id));
  const inventory = render(archived, 'inventory');
  expect(inventory).toContain('Квартира в тестовом доме А');
  expect(render(cadastral, 'inventory')).toBe(
    inventory.replace(
      'Квартира в тестовом доме А',
      'Квартира в тестовом доме А, кадастровый номер 00:00:0000000:87',
    ),
  );
});

for (const version of ['bfl-bankruptcy-v12', 'bfl-bankruptcy-v14']) {
  const resolved = createProcessingProfiles(false).resolve(version);
  const pack = resolved.description;
  for (const id of ['statement', 'inventory', 'creditors']) {
    const document = pack.documents.find((item) => item.id === id);
    if (!document) throw new Error(`Missing ${version} ${id}`);
    test(`${version} ${id} keeps the reference DOCX text and tables`, () => {
      const bytes = generateDocument(
        templateBytes(document.version),
        // These reference snapshots exercise the shared filling function
        // with direct substitutions. The acceptance goldens exercise
        // the full catalog bindings through the worker.
        resolved.templateData(
          facts,
          { ...document, placeholders: [] },
          referenceDate,
        ),
      );
      expect(docxTextAndTables(bytes)).toMatchSnapshot();
    });
  }

  test(`${version} keeps the values of computed preview slots`, () => {
    function preview(id: string) {
      const document = pack.documents.find((item) => item.id === id);
      if (!document) throw new Error(`Missing ${version} ${id}`);
      return prepareTemplate({ ...document, fields: pack.fields }, facts, {
        referenceDate,
      });
    }

    const statement = preview('statement');
    expect(statement.scalars.debtTotal).toBe('12 000,50');
    expect(statement.scalars.debtorAddress).toBe('[не заполнено]');

    const inventory = preview('inventory');
    expect(inventory.repeating.apartments).toMatchObject([
      {
        rowNumber: '1',
        description:
          version === 'bfl-bankruptcy-v12'
            ? 'Квартира в тестовом доме А'
            : 'Квартира в тестовом доме А, кадастровый номер 00:00:0000000:87',
        ownership: 'Долевая',
        area: '33,1',
      },
      {
        rowNumber: '2',
        description: 'Квартира в тестовом доме Б',
        ownership: 'Индивидуальная',
        area: '42,8',
      },
    ]);
    expect(inventory.repeating.cars).toMatchObject([
      { rowNumber: '-', description: '[не заполнено]' },
    ]);
    expect(inventory.repeating.houses).toMatchObject([
      { rowNumber: '-', description: '-' },
    ]);
    expect(inventory.repeating.cash).toMatchObject([
      { description: 'Наличные денежные средства', amount: '21 000,00 руб.' },
    ]);

    const creditors = preview('creditors');
    expect(creditors.repeating.debts).toMatchObject([
      {
        name: 'АО «Тестовый Банк»',
        amount: '12 000,50',
        basis:
          'по кредитному договору № TEST-87 от 01.03.2025 г. в размере 12 000,50 руб., подтверждение: [не заполнено]',
      },
    ]);
    expect(creditors.repeating.businessDebts).toMatchObject([
      { rowNumber: '-', name: '-', type: '-', amount: '-' },
    ]);
  });
}
