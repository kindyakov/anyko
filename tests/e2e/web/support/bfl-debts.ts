import { expect, type Locator, type Page } from '@playwright/test';

import { openDrafts, openFields } from './bfl-work';

export const bankSource = '04-bank-vtb-current.docx';

export async function uploadBankSource(page: Page) {
  await page
    .getByLabel('Файлы клиента')
    .setInputFiles('tests/fixtures/bfl-acceptance/active/' + bankSource);
  await page
    .getByRole('button', { name: 'Только загрузить', exact: true })
    .click();
  const ready = page.getByText('Версия распознавания 1', { exact: true });
  await finishUpload(page, ready);
  await expect(ready).toBeVisible();
}

export async function finishUpload(page: Page, received: Locator) {
  const match = page.getByRole('dialog', { name: 'Такой файл уже есть' });
  await expect(match.or(received).first()).toBeVisible();
  if (await match.isVisible())
    await match.getByRole('button', { name: 'Загрузить отдельно' }).click();
}

export function personalDebts(page: Page) {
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
  return { field, group, col, select, add };
}

export async function enterTwoDebts(page: Page) {
  await uploadBankSource(page);
  await openDrafts(page);
  await openFields(page);
  const { add, select } = personalDebts(page);
  const pickEvidence = async (index: number, match: RegExp) => {
    await select(index, 'документ для расчёта').click();
    await page.getByRole('option', { name: bankSource, exact: true }).click();
    await select(index, 'фрагмент документа').click();
    await page.getByRole('option', { name: match }).click();
  };
  await add(1, 'QA-VT-51', '145006,47');
  await pickEvidence(1, /145 006,47/u);
  await add(2, 'QA-VT-52', '11500,25');
  await select(2, 'связь с кредитором').click();
  await page.getByRole('option', { name: 'Банк ВТБ · QA-VT-51' }).click();
  await pickEvidence(2, /11 500,25/u);
}
