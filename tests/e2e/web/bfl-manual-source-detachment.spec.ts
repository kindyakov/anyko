import { expect, type Page, test } from '@playwright/test';

import { bankSource, enterTwoDebts, personalDebts } from './support/bfl-debts';
import { openReleasePreview } from './support/bfl-release';
import {
  createPilotWork,
  openDrafts,
  openFields,
  readWork,
  saveButton,
  saveDraft,
} from './support/bfl-work';
import { modelCalls } from './support/model-calls';

async function startRelease(page: Page) {
  const preview = await openReleasePreview(page);
  await preview.getByRole('button', { name: 'Сформировать документы' }).click();
  await expect(preview).toBeHidden();
}

test('removes a work source from a second tab while DOCX is being written', async ({
  page,
  context,
}) => {
  const calls = await modelCalls(page);
  const { endpoint } = await createPilotWork(page);
  const filename = bankSource;
  await enterTwoDebts(page);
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
  const originalWork = await readWork(page, endpoint);
  const prepared = originalWork.documents[0];
  if (!prepared) throw new Error('Не найден подготовленный источник');
  const sourceUrl = `${endpoint}/documents/${prepared.id}/source`;
  const resultUrl = `${endpoint}/documents/${prepared.id}/result?revision=1`;
  await expect(await page.request.get(sourceUrl)).toBeOK();
  await expect(await page.request.get(resultUrl)).toBeOK();
  expect(originalWork.facts.obligations?.debts?.rows).toMatchObject([
    { balanceEvidence: { documentId: prepared.id, revision: 1 } },
    { balanceEvidence: { documentId: prepared.id, revision: 1 } },
  ]);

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
    expect((await page.request.get(resultUrl)).status()).toBe(404);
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
    expect(cleaned.facts.values.debts).toMatchObject([
      { contractNumber: 'QA-VT-51', amount: null, amountDate: null },
      { contractNumber: 'QA-VT-52', amount: null, amountDate: null },
    ]);
    expect(
      cleaned.facts.obligations?.debts?.rows.map(
        ({ balanceEvidence }) => balanceEvidence,
      ),
    ).toEqual([null, null]);
    await openDrafts(page);
    await openFields(page);
    await expect(
      personalDebts(page).group.getByRole('button', {
        name: 'Открыть основание расчёта',
      }),
    ).toHaveCount(0);
    await page.getByRole('tab', { name: /Документы/u }).click();
    await expect(downloads).toHaveCount(0);
    expect(await modelCalls(page)).toBe(calls);
  } finally {
    latePatch.resolve(undefined);
    await page.request.post(fixture + '/release');
  }
});
