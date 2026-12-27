import { expect, test } from '@playwright/test';

import { createWork } from '@anyko/contracts/works';

import {
  downloadDocuments,
  openReleasePreview,
  readyDocuments,
  releaseDocuments,
} from './support/bfl-release';
import { readWork, signInAsOwner } from './support/bfl-work';
import { modelCalls } from './support/model-calls';

const previous = 'bfl-bankruptcy-v15';
const pilot = 'bfl-bankruptcy-v16';
const address = '300000, г. Тула, ул. Мира, д. 12';

test('upgrading a previous BFL package requires a choice and preserves its first DOCX release', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const calls = await modelCalls(page);
  await signInAsOwner(page);
  const origin = new URL(page.url()).origin;
  // v15 is a retained package. Set up an older work through the public API.
  const created = await page.request.post(
    '/api/v1/workspaces/e2e-north/works',
    {
      headers: { origin, 'Idempotency-Key': crypto.randomUUID() },
      data: {
        title: 'Переход с прежнего пакета БФЛ',
        packageVersion: previous,
      },
    },
  );
  expect(created.status()).toBe(201);
  const { work } = createWork.response.schema.parse(await created.json());
  const endpoint = `/api/v1/workspaces/e2e-north/works/${work.id}`;
  const values = {
    registrationAddress: address,
    city: 'г. Тула',
    debts: [
      { contractNumber: 'Д-9', name: 'Банк', amount: '1000.00' },
      { contractNumber: 'Д-10', name: 'Банк', amount: '2700.00' },
    ],
  };
  await expect(
    await page.request.patch(endpoint + '/fields', {
      headers: { origin },
      data: { revision: work.revision, values },
    }),
  ).toBeOK();
  await page.goto(`/w/e2e-north/works/${work.id}`);

  const old = await readWork(page, endpoint);
  expect(old.work.packageVersion).toBe(previous);
  await page.getByRole('tab', { name: /Документы/u }).click();
  await page
    .getByRole('button', { name: 'Сформировать черновик', exact: true })
    .click();
  const priorFiles = await downloadDocuments(page, readyDocuments(page));
  const beforeUpgrade = await readWork(page, endpoint);
  const openComparison = async () => {
    await page.getByRole('button', { name: 'Действия с работой' }).click();
    await page
      .getByRole('menuitem', { name: 'Сравнить версии пакета' })
      .click();
  };
  await openComparison();
  const comparison = page.getByRole('dialog', {
    name: 'Сравнение версий пакета',
  });
  await expect(
    comparison.getByText(`${previous} → ${pilot}`, { exact: true }),
  ).toBeVisible();
  await comparison.getByRole('button', { name: 'Перенос сведений' }).click();
  await expect(
    comparison.getByText(/Город.*значение останется в прежней редакции/u),
  ).toBeVisible();
  await expect(
    comparison.getByText(/Адрес регистрации.*сохранится/u),
  ).toBeVisible();
  await comparison.getByRole('button', { name: 'Отмена', exact: true }).click();
  expect((await readWork(page, endpoint)).work).toEqual(beforeUpgrade.work);

  await openComparison();
  await comparison
    .getByRole('button', { name: 'Перейти на выбранную версию' })
    .click();
  await expect(comparison).toBeHidden();
  const updated = await readWork(page, endpoint);
  expect(updated.work).toMatchObject({
    id: work.id,
    packageVersion: pilot,
    revision: beforeUpgrade.work.revision + 1,
    confirmedRevision: null,
  });
  expect(updated.facts.values).toMatchObject({
    registrationAddress: address,
    debts: values.debts,
  });
  expect(updated.facts.values).not.toHaveProperty('city');

  await releaseDocuments(page, await openReleasePreview(page));
  const history = readyDocuments(page);
  await history.getByRole('button', { name: /Предыдущие версии/u }).click();
  expect(
    await downloadDocuments(
      page,
      history.getByRole('list', { name: 'Предыдущие выпуски' }),
    ),
  ).toEqual(priorFiles);
  expect(await modelCalls(page)).toBe(calls);
});
