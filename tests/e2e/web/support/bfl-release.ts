import { readFile } from 'node:fs/promises';

import { expect, type Locator, type Page } from '@playwright/test';

export const forms = [
  'Заявление о признании гражданина банкротом',
  'Опись имущества гражданина',
  'Список кредиторов и должников гражданина',
] as const;

export async function openReleasePreview(page: Page) {
  await page.getByRole('tab', { name: /Документы/u }).click();
  await page.getByRole('button', { name: 'Предпросмотр комплекта' }).click();
  return page.getByRole('dialog', { name: 'Предпросмотр комплекта' });
}

export function readyDocuments(page: Page) {
  return page.getByRole('region', { name: 'Готовые документы' });
}

export async function releaseDocuments(page: Page, preview: Locator) {
  await preview.getByRole('button', { name: 'Сформировать документы' }).click();
  await expect(preview).toBeHidden();
  const results = readyDocuments(page);
  await expect(
    results
      .getByText('Сформировано 3 из 3', { exact: true })
      .filter({ visible: true }),
  ).toBeVisible();
  return results;
}

export async function downloadDocuments(page: Page, release: Locator) {
  await expect(
    release.getByRole('link', { name: /^Скачать DOCX:/u }),
  ).toHaveCount(3);
  const documents: Buffer[] = [];
  for (const title of forms) {
    const download = page.waitForEvent('download');
    await release
      .getByRole('link', { name: `Скачать DOCX: ${title}`, exact: true })
      .click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.docx$/u);
    documents.push(await readFile(await file.path()));
  }
  return documents;
}
