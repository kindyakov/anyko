import { readFile } from 'node:fs/promises';

import { expect, test } from '@playwright/test';

import { bankSource, enterTwoDebts, personalDebts } from './support/bfl-debts';
import { createPilotWork, saveDraft } from './support/bfl-work';
import { modelCalls } from './support/model-calls';

const backend = 'http://127.0.0.1:3031';

for (const width of [1440, 390]) {
  test(`returns from the source to the edited obligation and keeps input during OCR at ${String(width)}px`, async ({
    page,
    context,
  }) => {
    const calls = await modelCalls(page);
    await page.setViewportSize({ width, height: 900 });
    const { endpoint } = await createPilotWork(page);
    const workUrl = page.url();
    await enterTwoDebts(page);
    await saveDraft(page);
    const { col, group } = personalDebts(page);
    const amount = col(2, 'Всего, руб.');
    const second = group.getByRole('listitem').filter({ hasText: 'QA-VT-52' });
    await amount.fill('12000,35');
    await second
      .getByRole('button', { name: 'Открыть основание расчёта' })
      .click();
    const source = page.getByRole('dialog', { name: bankSource });
    await expect(source.getByRole('blockquote')).toContainText('11 500,25');
    await page.keyboard.press('Escape');
    await expect(amount).toBeFocused();
    await expect(amount).toHaveValue('12000,35');

    await page.getByRole('tab', { name: /Файлы/u }).click();
    await expect(
      page.getByRole('button', { name: `Просмотреть ${bankSource}` }),
    ).toBeVisible();
    await page.getByRole('tab', { name: /Документы/u }).click();
    await expect(
      page.getByRole('button', { name: 'Предпросмотр комплекта' }),
    ).toBeVisible();
    await page.getByRole('tab', { name: /Проверка/u }).click();
    await expect(amount).toBeFocused();
    await expect(amount).toHaveValue('12000,35');

    const other = await context.newPage();
    await other.goto(workUrl);
    await expect(
      await other.request.post(backend + '/__e2e/ocr/hold'),
    ).toBeOK();
    try {
      const ocrSource = `bfl-refresh-${crypto.randomUUID()}.pdf`;
      await other.getByRole('tab', { name: /Файлы/u }).click();
      await other.getByLabel('Файлы клиента').setInputFiles({
        name: ocrSource,
        mimeType: 'application/pdf',
        buffer: Buffer.concat([
          await readFile('tests/e2e/fixtures/source.pdf'),
          Buffer.from(`\n% ${ocrSource}\n`),
        ]),
      });
      await other
        .getByRole('button', { name: 'Только загрузить', exact: true })
        .click();
      await expect(
        other.getByRole('button', { name: `Просмотреть ${ocrSource}` }),
      ).toBeVisible();
      await amount.press('End');
      await amount.press('Backspace');
      const updated = page.waitForResponse(async (response) => {
        if (new URL(response.url()).pathname !== endpoint || !response.ok())
          return false;
        const work = (await response.json()) as {
          documents: { filename: string; readyRevision: number | null }[];
        };
        return work.documents.some(
          ({ filename, readyRevision }) =>
            filename === ocrSource && readyRevision === 1,
        );
      });
      await expect(
        await other.request.post(backend + '/__e2e/ocr/release'),
      ).toBeOK();
      await updated;
      await expect(amount).toBeFocused();
      await expect(amount).toHaveValue('12000,3');
      expect(await modelCalls(page)).toBe(calls);
    } finally {
      await expect(
        await other.request.post(backend + '/__e2e/ocr/release'),
      ).toBeOK();
      await other.close();
    }
  });
}
