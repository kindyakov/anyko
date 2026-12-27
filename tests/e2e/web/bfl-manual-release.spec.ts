import { expect, test } from '@playwright/test';

import { pilotDocxFragments } from '../../integration/worker/support/bfl-pilot-docx';

import { enterTwoDebts, personalDebts } from './support/bfl-debts';
import {
  downloadDocuments,
  forms,
  openReleasePreview,
  readyDocuments,
  releaseDocuments,
} from './support/bfl-release';
import {
  createPilotWorkFromList,
  openDrafts,
  openFields,
  readWork,
  saveDraft,
  signInAsOwner,
} from './support/bfl-work';
import { modelCalls } from './support/model-calls';

const registration = '300000, г. Тула, ул. Мира, д. 12';
const correctedAmount = '12 000,35';
const unknownTransactions = /мной (не )?были совершены сделки/iu;

function docxText(bytes: Buffer) {
  return pilotDocxFragments(bytes).markdown.replaceAll('\u00a0', ' ');
}

test('releases all three saved forms with a correction to the second debt while the optional indicator fails', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const beforeModelCalls = await modelCalls(page);
  await page.route('**/checklist-items', (route) =>
    route.fulfill({ status: 503 }),
  );
  const indicatorFailure = page.waitForResponse(
    (response) =>
      response.url().endsWith('/checklist-items') && response.status() === 503,
  );
  await signInAsOwner(page);
  await page.goto('/w/e2e-standalone/settings/connections');
  await expect(page.getByText('Не настроено', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: /^Работы/u }).click();
  await expect(page).toHaveURL(/\/w\/e2e-standalone\/works$/u);
  const { endpoint } = await createPilotWorkFromList(page);
  const workUrl = page.url();
  await indicatorFailure;
  await expect(
    page.getByRole('button', { name: 'Чек-лист документов' }),
  ).toHaveCount(0);

  await enterTwoDebts(page);
  await page
    .getByRole('textbox', { name: 'Адрес регистрации', exact: true })
    .first()
    .fill(registration);
  await page
    .getByRole('group', {
      name: 'Кредиторы: предпринимательские обязательства',
      exact: true,
    })
    .getByRole('button', { name: 'Обязательств нет' })
    .click();
  const { col, group } = personalDebts(page);
  await expect(col(1, 'Проценты, руб.')).toHaveValue('');
  await expect(col(2, 'Проценты, руб.')).toHaveValue('');
  await saveDraft(page);
  const initial = await readWork(page, endpoint);
  const firstResults = await releaseDocuments(
    page,
    await openReleasePreview(page),
  );
  const initialDocs = await downloadDocuments(page, firstResults);
  const [initialStatement, , initialCreditors] = initialDocs.map(docxText);
  expect(initialStatement).toMatch(/156\s*506,72/u);
  expect(initialCreditors).toMatch(
    /QA-VT-51[\s\S]*145\s*006,47[\s\S]*QA-VT-52[\s\S]*11\s*500,25/u,
  );
  expect(initial.facts.values.debts).toHaveLength(2);
  if (!Array.isArray(initial.facts.values.debts))
    throw new Error('В черновике не сохранены два договора');
  expect(
    initial.facts.values.debts.map(({ interest }) => interest ?? null),
  ).toEqual([null, null]);

  await openDrafts(page);
  await openFields(page);
  await col(2, 'Всего, руб.').fill('12000,35');
  await saveDraft(page);

  const corrected = await readWork(page, endpoint);
  const previousDebts = initial.facts.obligations?.debts?.rows;
  const correctedDebts = corrected.facts.obligations?.debts?.rows;
  expect(correctedDebts).toHaveLength(2);
  expect(correctedDebts?.[0]).toEqual(previousDebts?.[0]);
  expect(correctedDebts?.[1]).toMatchObject({
    id: previousDebts?.[1]?.id,
    balanceEvidence: previousDebts?.[1]?.balanceEvidence,
  });
  expect(corrected.facts.values.debts).toMatchObject([
    {
      contractNumber: 'QA-VT-51',
      amount: '145006.47',
      amountDate: '18.11.2026',
    },
    {
      contractNumber: 'QA-VT-52',
      amount: '12000.35',
      amountDate: '18.11.2026',
    },
  ]);
  expect(corrected.facts.values.majorTransactionsAnswer).toBeNull();
  expect(corrected.facts.values.businessDebts).toEqual([]);
  expect(corrected.work.confirmedRevision).toBeNull();

  await group.getByRole('button', { name: 'История обязательств' }).click();
  await expect(
    group.getByText('Всего, руб. · 11500.25 → 12000.35', { exact: true }),
  ).toBeVisible();

  const preview = await openReleasePreview(page);
  await expect(
    preview.getByText(
      `Сохранённая редакция ${String(corrected.work.revision)}`,
    ),
  ).toBeVisible();
  const date = corrected.fillingContext?.defaultDocumentDate;
  if (!date) throw new Error('В предпросмотре отсутствует дата заполнения');
  for (const title of forms) {
    await preview.getByRole('tab', { name: title, exact: true }).click();
    const paper = preview.getByRole('article', { name: title, exact: true });
    await expect(paper.getByText(registration).first()).toBeVisible();
    await expect(paper.getByText(date).first()).toBeVisible();
    if (title === forms[0]) {
      await expect(
        paper.getByText(/QA-VT-52.*подтверждение: \[не заполнено\]/u),
      ).toBeVisible();
      await expect(paper.getByText(/157\s*006,82/u).first()).toBeVisible();
      await expect(paper.getByText(unknownTransactions)).toHaveCount(0);
    }
    if (title === forms[2]) {
      await expect(paper.getByText(/QA-VT-51/u).first()).toBeVisible();
      await expect(paper.getByText(/QA-VT-52/u).first()).toBeVisible();
      await expect(
        paper.getByText(correctedAmount, { exact: true }),
      ).toBeVisible();
    }
  }

  const results = await releaseDocuments(page, preview);
  await expect(
    results.getByText(
      new RegExp(`^версия сведений ${String(corrected.work.revision)} ·`, 'u'),
    ),
  ).toBeVisible();
  const revisedDocs = await downloadDocuments(page, results);
  const [statement, inventory, creditors] = revisedDocs.map(docxText);
  for (const doc of [statement, inventory, creditors]) {
    expect(doc).toContain(registration);
    expect(doc).toContain(date);
  }
  expect(statement).toMatch(/157\s*006,82/u);
  expect(statement).not.toMatch(unknownTransactions);
  expect(creditors).toMatch(
    /QA-VT-51[\s\S]*145\s*006,47[\s\S]*QA-VT-52[\s\S]*12\s*000,35/u,
  );
  expect(creditors).not.toMatch(/11\s*500,25/u);
  expect(revisedDocs).not.toEqual(initialDocs);

  await page.getByRole('button', { name: 'Выйти' }).click();
  await expect(page).toHaveURL(/\/sign-in/u);
  await signInAsOwner(page);
  await page.goto(workUrl);
  await page.getByRole('tab', { name: /Документы/u }).click();
  const afterSignIn = readyDocuments(page);
  expect(await downloadDocuments(page, afterSignIn)).toEqual(revisedDocs);
  await afterSignIn.getByRole('button', { name: /Предыдущие версии/u }).click();
  expect(
    await downloadDocuments(
      page,
      afterSignIn.getByRole('list', { name: 'Предыдущие выпуски' }),
    ),
  ).toEqual(initialDocs);
  expect((await readWork(page, endpoint)).generations).toHaveLength(2);
  expect(await modelCalls(page)).toBe(beforeModelCalls);
});
