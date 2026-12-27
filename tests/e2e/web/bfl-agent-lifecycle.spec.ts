import { readFile } from 'node:fs/promises';

import { expect, test } from '@playwright/test';

import { createPilotWork, readWork } from './support/bfl-work';
import { modelCalls } from './support/model-calls';

const ocr = 'http://127.0.0.1:3031/__e2e/ocr/';

test('a stopped pilot order survives OCR and reload until the lawyer continues it', async ({
  page,
}) => {
  const { endpoint } = await createPilotWork(page);
  const before = await modelCalls(page);
  const agent = page.getByRole('button', { name: 'Агент', exact: true });
  const resume = page.getByRole('button', { name: 'Продолжить', exact: true });
  const work = () => readWork(page, endpoint);
  await expect(await page.request.post(ocr + 'hold')).toBeOK();
  try {
    await page.getByRole('tab', { name: /Файлы/u }).click();
    await page.getByLabel('Файлы клиента').setInputFiles({
      name: 'lifecycle.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.concat([
        await readFile('tests/e2e/fixtures/source.pdf'),
        Buffer.from(`\n% ${crypto.randomUUID()}\n`),
      ]),
    });
    await page.getByRole('button', { name: 'Загрузить и заполнить' }).click();
    await expect
      .poll(async () => (await work()).runs[0]?.status)
      .toBe('queued');
    await agent.click();
    const stop = page.getByRole('button', { name: 'Остановить', exact: true });
    await expect(stop).toBeVisible();
    await stop.click();
    await expect(resume).toBeVisible();
  } finally {
    await expect(await page.request.post(ocr + 'release')).toBeOK();
  }
  await expect
    .poll(async () => (await work()).documents[0]?.readyRevision)
    .toBe(1);
  await page.reload();
  await agent.click();
  await expect(
    page.getByText('Поручение остановлено', { exact: true }),
  ).toBeVisible();
  const stopped = await work();
  expect(stopped.runs).toMatchObject([{ kind: 'analysis', status: 'stopped' }]);
  expect(await modelCalls(page)).toBe(before);
  await resume.click();
  await expect
    .poll(async () => (await work()).runs)
    .toMatchObject([
      { id: stopped.runs[0]?.id, kind: 'analysis', status: 'succeeded' },
    ]);
  expect(await modelCalls(page)).toBeGreaterThan(before);
  expect((await work()).generations).toEqual([]);
});
