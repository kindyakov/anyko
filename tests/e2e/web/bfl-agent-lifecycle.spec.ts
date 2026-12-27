import { readFile } from 'node:fs/promises';

import { expect, test } from '@playwright/test';

import { createPilotWork, readWork } from './support/bfl-work';
import { modelCalls } from './support/model-calls';

const ocr = 'http://127.0.0.1:3031/__e2e/ocr/';

async function clientFiles(count: number, catalog: 'complete' | 'missing') {
  const pdf = await readFile('tests/e2e/fixtures/source.pdf');
  return Array.from({ length: count }, () => {
    const id = crypto.randomUUID();
    return {
      name: `bfl-${catalog}-${id}.pdf`,
      mimeType: 'application/pdf',
      buffer: Buffer.concat([pdf, Buffer.from(`\n% ${id}\n`)]),
    };
  });
}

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
    await page
      .getByLabel('Файлы клиента')
      .setInputFiles(await clientFiles(1, 'missing'));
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

test('adding two files keeps the first five until an explicit review', async ({
  page,
}) => {
  const { endpoint } = await createPilotWork(page);
  const work = () => readWork(page, endpoint);
  const files = page.getByRole('tab', { name: /Файлы/u });
  const upload = page.getByLabel('Файлы клиента');
  await files.click();
  await upload.setInputFiles(await clientFiles(5, 'complete'));
  await page.getByRole('button', { name: 'Загрузить и заполнить' }).click();
  await expect
    .poll(async () => (await work()).runs[0]?.status)
    .toBe('succeeded');
  const initial = await work();
  const first = initial.runs[0];
  expect(first?.documentIds).toHaveLength(5);
  expect(
    initial.sourceCoverage?.filter(
      (file) =>
        !file.incompleteCatalog && file.pages[0]?.status === 'delivered',
    ),
  ).toHaveLength(5);
  const calls = await modelCalls(page);
  await files.click();
  await upload.setInputFiles(await clientFiles(2, 'missing'));
  await page.getByRole('button', { name: 'Только загрузить' }).click();
  await expect
    .poll(
      async () =>
        (await work()).documents.filter(
          (document) => document.readyRevision === 1,
        ).length,
    )
    .toBe(7);
  await page.reload();
  await files.click();
  expect((await work()).runs).toMatchObject([
    { id: first?.id, documentIds: first?.documentIds },
  ]);
  expect(await modelCalls(page)).toBe(calls);
  await expect(page.getByText('Обработано 5, ещё 2 не учтены')).toBeVisible();
  const request = page.waitForRequest(
    (req) => req.method() === 'POST' && req.url().endsWith('/analyze'),
  );
  await page.getByRole('button', { name: 'Учесть новые' }).click();
  expect((await request).postDataJSON()).toMatchObject({
    intent: 'include-new',
  });
  await expect
    .poll(async () => (await work()).runs.map((run) => run.status))
    .toEqual(['succeeded', 'succeeded']);
  const reviewed = await work();
  expect(reviewed.runs[0]?.documentIds).toHaveLength(7);
  expect(reviewed.runs[1]?.id).toBe(first?.id);
  expect(await modelCalls(page)).toBeGreaterThan(calls);
  await files.click();
  await expect(page.getByText('Охват неполный у файлов: 2.')).toBeVisible();
});
