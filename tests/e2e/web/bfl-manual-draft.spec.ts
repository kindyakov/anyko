import { expect, type Page, test } from '@playwright/test';

import { workResponseSchema } from '@anyko/contracts/works';

const registration = 'Адрес регистрации';
const answer =
  'Совершались ли сделки с имуществом свыше 300 000 руб. за три года?';
const address = '300000, г. Тула, ул. Мира, д. 12';
const cash = 'Наличные денежные средства, руб.';

async function createPilotWork(page: Page) {
  const { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } = process.env;
  if (!E2E_OWNER_EMAIL || !E2E_OWNER_PASSWORD)
    throw new Error('E2E owner credentials are required');
  await page.goto('/sign-in');
  await page.getByLabel('Почта').fill(E2E_OWNER_EMAIL);
  await page.getByLabel('Пароль', { exact: true }).fill(E2E_OWNER_PASSWORD);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page).toHaveURL(/\/w\/e2e-north\/works$/u);
  await page.getByRole('button', { name: 'Новая работа' }).click();
  const dialog = page.getByRole('dialog', { name: 'Новая работа' });
  await dialog.getByLabel('Название работы').fill('Ручной черновик БФЛ');
  const pilot = dialog.getByRole('radio', {
    name: /^Банкротство гражданина \(пилот\)/u,
  });
  await pilot.click();
  await expect(pilot).toBeChecked();
  await dialog.getByRole('button', { name: 'Создать и открыть' }).click();
  await expect(page).toHaveURL(/\/w\/e2e-north\/works\/[0-9a-f-]+$/u);
  const url = new URL(page.url());
  return {
    endpoint: '/api/v1' + url.pathname.replace(/^\/w\//u, '/workspaces/'),
    origin: url.origin,
  };
}

async function openDrafts(page: Page) {
  await page.getByRole('tab', { name: /Проверка/u }).click();
  await page
    .getByRole('button', { name: 'Черновики документов', exact: true })
    .click();
}

async function openFields(page: Page) {
  await page
    .getByRole('button', { name: /Все поля и таблицы формой/u })
    .click();
}

function registrationInputs(page: Page) {
  return page.getByRole('textbox', { name: registration, exact: true });
}

function saveButton(page: Page) {
  return page
    .getByRole('region', { name: 'Несохранённые правки' })
    .getByRole('button', { name: 'Сохранить', exact: true });
}

async function saveDraft(page: Page) {
  const result = page.waitForResponse(
    (response) =>
      response.url().endsWith('/fields') &&
      response.request().method() === 'PATCH',
  );
  await saveButton(page).click();
  expect((await result).status()).toBe(200);
  await expect(saveButton(page)).toHaveCount(0);
}

async function readWork(page: Page, endpoint: string) {
  const response = await page.request.get(endpoint);
  await expect(response).toBeOK();
  return workResponseSchema.parse(await response.json());
}

async function checkSavedPreview(page: Page, endpoint: string) {
  const view = await readWork(page, endpoint);
  const date = view.fillingContext?.defaultDocumentDate;
  if (!date) throw new Error('В предпросмотре отсутствует дата заполнения');

  await page.getByRole('tab', { name: /Документы/u }).click();
  await page.getByRole('button', { name: 'Предпросмотр комплекта' }).click();
  const preview = page.getByRole('dialog', { name: 'Предпросмотр комплекта' });
  await expect(
    preview.getByText(`Сохранённая редакция ${String(view.work.revision)}`),
  ).toBeVisible();
  for (const [name, places] of [
    ['Заявление о признании гражданина банкротом', 2],
    ['Опись имущества гражданина', 1],
    ['Список кредиторов и должников гражданина', 1],
  ] as const) {
    await preview.getByRole('tab', { name, exact: true }).click();
    const paper = preview.getByRole('article', { name });
    await expect(paper.getByText(address).first()).toBeVisible();
    await expect(paper.getByText(date)).toHaveCount(places);
  }
  await expect(
    preview.getByRole('button', { name: 'Сформировать документы' }),
  ).toBeEnabled();
}

test('saves one registration address and keeps unknown, yes, no and zero distinct in a pilot draft', async ({
  page,
}) => {
  const { endpoint } = await createPilotWork(page);
  await openDrafts(page);
  const inputs = registrationInputs(page);
  await expect(inputs).toHaveCount(3);
  await expect(
    page.getByText(/зарегистрирован\p{L}* и прожива|адрес проживания/iu),
  ).toHaveCount(0);
  await inputs.first().fill(address);
  for (const input of await inputs.all())
    await expect(input).toHaveValue(address);
  await openFields(page);
  const choice = page.getByRole('combobox', { name: answer, exact: true });
  await expect(choice).toHaveText('Не установлено');
  await expect(page.getByText(/мной (не )?были совершены сделки/u)).toHaveCount(
    0,
  );
  await page.getByRole('textbox', { name: cash, exact: true }).fill('0');
  await choice.click();
  await page.getByRole('option', { name: 'Нет', exact: true }).click();
  await saveDraft(page);
  const saved = await readWork(page, endpoint);
  expect(saved.facts.values).toMatchObject({
    registrationAddress: address,
    majorTransactionsAnswer: 'no',
    cashOnHand: '0.00',
  });

  await page
    .getByRole('button', { name: 'История редакций', exact: true })
    .click();
  const history = page.getByRole('region', {
    name: 'История редакций',
    exact: true,
  });
  const comparison = history.getByRole('group', {
    name: 'Изменения черновика',
    exact: true,
  });
  await expect(comparison.getByText(address, { exact: true })).toBeVisible();
  await history
    .getByRole('button', { name: 'Принять редакцию', exact: true })
    .click();
  await expect(
    history.getByText(
      `Точка сравнения · редакция ${String(saved.work.revision)}`,
    ),
  ).toBeVisible();
  await expect(
    comparison.getByText('Изменений нет', { exact: true }),
  ).toBeVisible();

  await page.reload();
  await openDrafts(page);
  await expect(page.getByText(/мной не были совершены сделки/u)).toBeVisible();
  for (const input of await registrationInputs(page).all())
    await expect(input).toHaveValue(address);
  for (const name of [
    'Опись имущества гражданина',
    'Список кредиторов и должников гражданина',
  ]) {
    await page.getByRole('tab', { name, exact: true }).click();
    await expect(registrationInputs(page)).toHaveValue(address);
  }
  await page
    .getByRole('tab', {
      name: 'Заявление о признании гражданина банкротом',
      exact: true,
    })
    .click();
  await openFields(page);
  await expect(choice).toHaveText('Нет');
  await expect(
    page.getByRole('textbox', { name: cash, exact: true }),
  ).toHaveValue('0.00');
  await choice.click();
  await page.getByRole('option', { name: 'Да', exact: true }).click();
  await saveDraft(page);
  await expect(page.getByText(/мной были совершены сделки/u)).toBeVisible();
  expect(
    (await readWork(page, endpoint)).facts.values.majorTransactionsAnswer,
  ).toBe('yes');

  await choice.click();
  await page
    .getByRole('option', { name: 'Не установлено', exact: true })
    .click();
  await saveDraft(page);
  await expect(page.getByText(/мной (не )?были совершены сделки/u)).toHaveCount(
    0,
  );
  expect(
    (await readWork(page, endpoint)).facts.values.majorTransactionsAnswer,
  ).toBeNull();
  await checkSavedPreview(page, endpoint);
});

test('rejects unknown fields and off-catalog choices atomically', async ({
  page,
}) => {
  const { endpoint, origin } = await createPilotWork(page);
  const before = await readWork(page, endpoint);
  expect(before.package.version).toBe('bfl-bankruptcy-v16');
  for (const values of [
    { observations: 'Не предусмотрено в пакете' },
    { city: null },
    { residenceAddress: address },
    { majorTransactionsAnswer: 'y' },
  ]) {
    const response = await page.request.patch(endpoint + '/fields', {
      headers: { origin },
      data: {
        revision: before.work.revision,
        values: { registrationAddress: address, ...values },
      },
    });
    expect(response.status()).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: 'INVALID_WORK_INPUT' },
    });
  }
  const after = await readWork(page, endpoint);
  expect(after.work.revision).toBe(before.work.revision);
  expect(after.facts.values).toEqual(before.facts.values);
});

test('shows both tabs’ addresses on conflict and saves the kept entry only after a choice', async ({
  page,
  context,
}) => {
  const { endpoint, origin } = await createPilotWork(page);
  const firstView = await readWork(page, endpoint);
  const other = await context.newPage();
  const live = other.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === endpoint + '/events' &&
      response.status() === 200,
  );
  await other.goto(page.url());
  await live;
  await openDrafts(other);
  const mine = '170000, г. Тверь, ул. Садовая, д. 4';
  await registrationInputs(other).first().fill(mine);
  await openDrafts(page);
  await registrationInputs(page).first().fill(address);
  await saveDraft(page);

  const stale = await other.request.patch(endpoint + '/fields', {
    headers: { origin },
    data: {
      revision: firstView.work.revision,
      values: { registrationAddress: mine },
    },
  });
  expect(stale.status()).toBe(409);
  expect(
    (await readWork(page, endpoint)).facts.values.registrationAddress,
  ).toBe(address);

  const conflict = other.getByRole('region', {
    name: 'Изменено и вами, и на сервере',
  });
  await expect(conflict.getByText(mine, { exact: true })).toBeVisible();
  await expect(conflict.getByText(address, { exact: true })).toBeVisible();
  await expect(registrationInputs(other).first()).toHaveValue(mine);
  await expect(saveButton(other)).toBeDisabled();
  await conflict.getByRole('button', { name: 'Оставить моё' }).click();
  await saveDraft(other);
  expect(
    (await readWork(page, endpoint)).facts.values.registrationAddress,
  ).toBe(mine);
});

test('saves two obligations of one creditor with their source fragments and keeps the history', async ({
  page,
}) => {
  const { endpoint } = await createPilotWork(page);
  const filename = '04-bank-vtb-current.docx';
  await page
    .getByLabel('Файлы клиента')
    .setInputFiles('tests/fixtures/bfl-acceptance/active/' + filename);
  await page
    .getByRole('button', { name: 'Только загрузить', exact: true })
    .click();
  await expect(
    page.getByText('Версия распознавания 1', { exact: true }),
  ).toBeVisible();
  await openDrafts(page);
  await openFields(page);
  const field = 'Кредиторы: личные обязательства';
  const group = page.getByRole('group', { name: field, exact: true });
  const col = (index: number, label: string) =>
    group
      .getByRole('listitem')
      .nth(index - 1)
      .getByRole('textbox', { name: label, exact: true });
  const select = (index: number, label: string) =>
    group.getByRole('combobox', {
      name: `${field}, строка ${String(index)}, ${label}`,
      exact: true,
    });
  const add = async (index: number, number: string, amount: string) => {
    await group.getByRole('button', { name: 'Добавить обязательство' }).click();
    await col(index, 'Кредитор / должник').fill('Банк ВТБ');
    await col(index, 'Номер договора').fill(number);
    await col(index, 'Всего, руб.').fill(amount);
    await col(index, 'Дата расчёта суммы').fill('18.11.2026');
  };
  const pickEvidence = async (index: number, match: RegExp) => {
    await select(index, 'документ для расчёта').click();
    await page.getByRole('option', { name: filename, exact: true }).click();
    await select(index, 'фрагмент документа').click();
    await page.getByRole('option', { name: match }).click();
  };
  await add(1, 'QA-VT-51', '145006,47');
  await pickEvidence(1, /145 006,47/u);
  await add(2, 'QA-VT-52', '11500,25');
  await select(2, 'связь с кредитором').click();
  await page.getByRole('option', { name: 'Банк ВТБ · QA-VT-51' }).click();
  await pickEvidence(2, /11 500,25/u);
  await add(3, 'QA-VT-53', '0');
  await group
    .getByRole('listitem')
    .filter({ hasText: 'QA-VT-53' })
    .getByRole('button', { name: 'Исключить из расчёта' })
    .click();
  await group
    .getByRole('textbox', {
      name: `${field}, строка 3, причина исключения`,
      exact: true,
    })
    .fill('Договор закрыт по справке QA-5417');
  await page
    .getByRole('group', {
      name: 'Кредиторы: предпринимательские обязательства',
      exact: true,
    })
    .getByRole('button', { name: 'Обязательств нет' })
    .click();
  await saveDraft(page);
  const initial = await readWork(page, endpoint);
  const personal = initial.facts.obligations?.debts;
  expect(personal?.rows).toHaveLength(2);
  expect(personal?.rows[0]?.balanceEvidence).toMatchObject({ revision: 1 });
  expect(personal?.rows[1]?.balanceEvidence?.fragmentId).not.toBe(
    personal?.rows[0]?.balanceEvidence?.fragmentId,
  );
  expect(initial.facts.values.debts).toMatchObject([
    {
      contractNumber: 'QA-VT-51',
      amount: '145006.47',
      amountDate: '18.11.2026',
    },
    {
      contractNumber: 'QA-VT-52',
      amount: '11500.25',
      amountDate: '18.11.2026',
    },
  ]);
  await expect(page.getByText(/156\s506,72/u).first()).toBeVisible();
  await group.getByRole('button', { name: 'Поднять строку 2' }).click();
  await col(1, 'Номер договора').fill('QA-VT-52-А');
  await select(1, 'фрагмент документа').click();
  await page.getByRole('option', { name: /Справка № QA-5417/u }).click();
  await expect(col(1, 'Дата расчёта суммы')).toHaveValue('');
  await col(1, 'Дата расчёта суммы').fill('18.11.2026');
  await col(1, 'Всего, руб.').clear();
  await expect(group.getByText('Остаток неизвестен')).toBeVisible();
  await saveDraft(page);
  const after = await readWork(page, endpoint);
  expect(after.facts.obligations?.debts?.rows.map(({ id }) => id)).toEqual(
    personal?.rows.map(({ id }) => id).reverse(),
  );
  expect(after.facts.values.debts).toMatchObject([
    { contractNumber: 'QA-VT-52-А', amount: null, amountDate: '18.11.2026' },
    {
      contractNumber: 'QA-VT-51',
      amount: '145006.47',
      amountDate: '18.11.2026',
    },
  ]);
  expect(
    after.facts.obligations?.debts?.rows[0]?.balanceEvidence?.fragmentId,
  ).not.toBe(personal?.rows[1]?.balanceEvidence?.fragmentId);
  await expect(page.getByText(/156\s506,72/u)).toHaveCount(0);
  await page.reload();
  await openDrafts(page);
  await openFields(page);
  await expect(col(1, 'Номер договора')).toHaveValue('QA-VT-52-А');
  await expect(col(2, 'Всего, руб.')).toHaveValue('145006.47');
  await group.getByRole('button', { name: 'История обязательств' }).click();
  await expect(
    group.getByText('Исключено · Договор закрыт по справке QA-5417'),
  ).toBeVisible();
  await expect(
    group.getByText('Номер договора · QA-VT-52 → QA-VT-52-А'),
  ).toBeVisible();
});

async function startRelease(page: Page) {
  await page.getByRole('tab', { name: /Документы/u }).click();
  await page.getByRole('button', { name: 'Предпросмотр комплекта' }).click();
  const preview = page.getByRole('dialog', { name: 'Предпросмотр комплекта' });
  await preview.getByRole('button', { name: 'Сформировать документы' }).click();
  await expect(preview).toBeHidden();
}

test('removes a work source from a second tab while DOCX is being written', async ({
  page,
  context,
}) => {
  const { endpoint } = await createPilotWork(page);
  const filename = '04-bank-vtb-current.docx';
  await page
    .getByLabel('Файлы клиента')
    .setInputFiles('tests/fixtures/bfl-acceptance/active/' + filename);
  await page
    .getByRole('button', { name: 'Только загрузить', exact: true })
    .click();
  await expect(
    page.getByText('Версия распознавания 1', { exact: true }),
  ).toBeVisible();

  await openDrafts(page);
  await openFields(page);
  const saved = '+7 495 000-01-02';
  const phone = page
    .getByRole('textbox', { name: 'Контакты СРО', exact: true })
    .first();
  await phone.fill(saved);
  await saveDraft(page);
  await startRelease(page);
  const downloads = page.getByRole('link', { name: /^Скачать DOCX:/u });
  await expect(downloads).toHaveCount(3);
  const oldLink = await downloads.first().getAttribute('href');
  if (!oldLink) throw new Error('В первой вкладке отсутствует ссылка выпуска');
  const original = await page.request.get(oldLink);
  await expect(original).toBeOK();
  expect((await original.body()).subarray(0, 2).toString()).toBe('PK');
  const prepared = (await readWork(page, endpoint)).documents[0];
  if (!prepared) throw new Error('Не найден подготовленный источник');
  const sourceUrl = `${endpoint}/documents/${prepared.id}/source`;
  await expect(await page.request.get(sourceUrl)).toBeOK();

  const other = await context.newPage();
  const live = other.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === endpoint + '/events' &&
      response.status() === 200,
  );
  await other.goto(page.url());
  await live;
  const fixture = 'http://127.0.0.1:3031/__e2e/generation';
  await expect(await page.request.post(fixture + '/hold')).toBeOK();
  const latePatch = Promise.withResolvers<undefined>();
  const patchWaiting = Promise.withResolvers<undefined>();
  try {
    await startRelease(page);
    await expect
      .poll(async () => {
        const response = await page.request.get(fixture + '/held');
        const body: unknown = await response.json();
        return body;
      })
      .toEqual({ entered: true });

    await openDrafts(page);
    await openFields(page);
    await phone.fill('+7 495 000-03-04');
    await page.route('**/fields', async (route) => {
      if (route.request().method() === 'PATCH') {
        patchWaiting.resolve(undefined);
        await latePatch.promise;
      }
      await route.continue();
    });
    const lateResult = page.waitForResponse(
      (response) =>
        response.url().endsWith('/fields') &&
        response.request().method() === 'PATCH',
    );
    await saveButton(page).click();
    await patchWaiting.promise;

    await other.getByRole('tab', { name: /Файлы/u }).click();
    const remove = other.getByRole('button', {
      name: `Убрать ${filename} из работы`,
    });
    await remove.click();
    const confirmation = other.getByRole('alertdialog', {
      name: `Убрать «${filename}» из работы?`,
    });
    await expect(
      confirmation.getByText(/Текущая сборка остановится/u),
    ).toBeVisible();
    await expect(
      confirmation.getByText(/сохранятся в каталоге/u),
    ).toBeVisible();
    await confirmation.getByRole('button', { name: 'Отмена' }).click();
    await expect(await page.request.get(oldLink)).toBeOK();
    await remove.click();
    await confirmation
      .getByRole('button', { name: 'Убрать из работы' })
      .click();
    await expect(remove).toBeHidden();

    expect((await page.request.get(oldLink)).status()).toBe(409);
    expect((await page.request.get(sourceUrl)).status()).toBe(404);
    await expect(await page.request.post(fixture + '/release')).toBeOK();
    await expect
      .poll(async () => (await readWork(page, endpoint)).cleanupPending)
      .toBe(false);
    expect((await page.request.get(oldLink)).status()).toBe(404);

    latePatch.resolve(undefined);
    const rejected = await lateResult;
    expect(rejected.status()).toBe(409);
    expect(await rejected.json()).toMatchObject({
      error: { code: 'REVISION_CONFLICT' },
    });
    const cleaned = await readWork(page, endpoint);
    expect(cleaned.generations).toEqual([]);
    expect(cleaned.facts.values.sroContacts).toBe(saved);
    await page.getByRole('tab', { name: /Документы/u }).click();
    await expect(downloads).toHaveCount(0);
  } finally {
    latePatch.resolve(undefined);
    await page.request.post(fixture + '/release');
  }
});
