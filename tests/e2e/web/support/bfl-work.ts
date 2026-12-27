import { expect, type Page } from '@playwright/test';

import { workResponseSchema } from '@anyko/contracts/works';

export async function signInAsOwner(page: Page) {
  const { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } = process.env;
  if (!E2E_OWNER_EMAIL || !E2E_OWNER_PASSWORD)
    throw new Error('E2E owner credentials are required');
  await page.goto('/sign-in');
  await page.getByLabel('Почта').fill(E2E_OWNER_EMAIL);
  await page.getByLabel('Пароль', { exact: true }).fill(E2E_OWNER_PASSWORD);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page).toHaveURL(/\/w\/[^/]+\/works$/u);
}

export async function createPilotWork(page: Page) {
  await signInAsOwner(page);
  return createPilotWorkFromList(page);
}

export async function createPilotWorkFromList(page: Page) {
  const worksPath = new URL(page.url()).pathname + '/';
  await page.getByRole('button', { name: 'Новая работа' }).click();
  const dialog = page.getByRole('dialog', { name: 'Новая работа' });
  await dialog.getByLabel('Название работы').fill('Ручной черновик БФЛ');
  const pilot = dialog.getByRole('radio', {
    name: /^Банкротство гражданина \(пилот\)/u,
  });
  await pilot.click();
  await expect(pilot).toBeChecked();
  await dialog.getByRole('button', { name: 'Создать и открыть' }).click();
  await expect(page).toHaveURL(
    (url) =>
      url.pathname.startsWith(worksPath) &&
      /^[0-9a-f-]+$/u.test(url.pathname.slice(worksPath.length)),
  );
  const url = new URL(page.url());
  return {
    endpoint: '/api/v1' + url.pathname.replace(/^\/w\//u, '/workspaces/'),
    origin: url.origin,
  };
}

export async function openDrafts(page: Page) {
  await page.getByRole('tab', { name: /Проверка/u }).click();
  const drafts = page.getByRole('button', {
    name: 'Черновики документов',
    exact: true,
  });
  await expect(drafts).toBeVisible();
  if ((await drafts.getAttribute('aria-expanded')) !== 'true')
    await drafts.click();
}

export async function openFields(page: Page) {
  const fields = page.getByRole('button', {
    name: /Все поля и таблицы формой/u,
  });
  await expect(fields).toBeVisible();
  if ((await fields.getAttribute('aria-expanded')) !== 'true')
    await fields.click();
}

export function saveButton(page: Page) {
  return page
    .getByRole('region', { name: 'Несохранённые правки' })
    .getByRole('button', { name: 'Сохранить', exact: true });
}

export async function saveDraft(page: Page) {
  const result = page.waitForResponse(
    (response) =>
      response.url().endsWith('/fields') &&
      response.request().method() === 'PATCH',
  );
  await saveButton(page).click();
  expect((await result).status()).toBe(200);
  await expect(saveButton(page)).toHaveCount(0);
}

export async function readWork(page: Page, endpoint: string) {
  const response = await page.request.get(endpoint);
  await expect(response).toBeOK();
  return workResponseSchema.parse(await response.json());
}
