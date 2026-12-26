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
  expect((await readWork(page, endpoint)).facts.values).toMatchObject({
    registrationAddress: address,
    majorTransactionsAnswer: 'no',
    cashOnHand: '0.00',
  });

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
