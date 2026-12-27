import { expect, test } from '@playwright/test';

import { pilotDocxFragments } from '../../integration/worker/support/bfl-pilot-docx';

import {
  downloadDocuments,
  openReleasePreview,
  releaseDocuments,
} from './support/bfl-release';
import {
  createPilotWork,
  openDrafts,
  openFields,
  readWork,
  saveDraft,
} from './support/bfl-work';
import { modelCalls } from './support/model-calls';

test('pilot control goes from paused preparation through a question and correction to repeat DOCX download', async ({
  page,
}, info) => {
  test.setTimeout(120000);
  const begin = Date.now();
  const count = await modelCalls(page);
  const disabled = page.waitForResponse(
    (r) => r.url().endsWith('/checklist-items') && r.status() === 200,
  );
  await page.route('**/checklist-items', (route) =>
    route.fulfill({
      json: { checklist: [], canEditChecklist: false, indicatorOnly: true },
    }),
  );
  const { endpoint } = await createPilotWork(page);
  await disabled;
  await expect(
    page.getByRole('button', { name: 'Чек-лист документов' }),
  ).toHaveCount(0);
  const work = () => readWork(page, endpoint);
  const agent = page.getByRole('button', { name: 'Агент', exact: true });
  const files = page.getByRole('tab', { name: /Файлы/u });
  const input = page.getByLabel('Файлы клиента');
  const folder = 'tests/fixtures/bfl-acceptance/';
  const ocr = 'http://127.0.0.1:3031/__e2e/ocr/';
  const duplicate = page.getByRole('button', { name: 'Загрузить отдельно' });
  await files.click();
  await expect(await page.request.post(ocr + 'hold')).toBeOK();
  try {
    await input.setInputFiles(
      [
        'active/04-bank-vtb-current.docx',
        'active/01-passport.png',
        'pilot/mixed-text-photo.pdf',
      ].map((f) => folder + f),
    );
    await page.getByRole('button', { name: 'Загрузить и заполнить' }).click();

    await expect
      .poll(async () => {
        if (await duplicate.isVisible()) await duplicate.click();
        return (await work()).runs[0]?.status;
      })
      .toBe('queued');
    await agent.click();
    await page.getByRole('button', { name: 'Остановить', exact: true }).click();
    await expect(
      page.getByText('Поручение остановлено', { exact: true }),
    ).toBeVisible();
  } finally {
    await expect(await page.request.post(ocr + 'release')).toBeOK();
  }
  await expect
    .poll(
      async () =>
        (await work()).documents.filter((d) => d.readyRevision === 1).length,
    )
    .toBe(3);
  expect(await modelCalls(page)).toBe(count);
  const started = Date.now();
  await page.getByRole('button', { name: 'Продолжить', exact: true }).click();
  await expect
    .poll(async () => (await work()).runs[0]?.status)
    .toBe('succeeded');
  const waited = Date.now() - started;
  const after = await modelCalls(page);
  expect(after).toBeGreaterThan(count);
  await page.getByRole('tab', { name: 'Журнал' }).click();
  await page
    .getByRole('button', { name: /Заполнение по файлам.*последний/u })
    .click();
  await page.getByRole('button', { name: 'Закрыть панель агента' }).click();
  await files.click();
  await input.setInputFiles(folder + 'active/05-bank-vtb-earlier.docx');
  await page.getByRole('button', { name: 'Только загрузить' }).click();
  await expect
    .poll(async () => {
      if (await duplicate.isVisible()) await duplicate.click();
      return (await work()).documents.filter((d) => d.readyRevision === 1)
        .length;
    })
    .toBe(4);
  expect(await modelCalls(page)).toBe(after);
  await page.route('**/checklist-items', (route) =>
    route.fulfill({ status: 503 }),
  );
  const failure = page.waitForResponse(
    (r) => r.url().endsWith('/checklist-items') && r.status() === 503,
  );
  await page.reload();
  await failure;
  await expect(
    page.getByRole('button', { name: 'Чек-лист документов' }),
  ).toHaveCount(0);
  await agent.click();
  await page.getByRole('tab', { name: 'Чат' }).click();
  const message = page.getByRole('textbox', { name: 'Сообщение агенту' });
  await message.fill('Можно проверить сведения работы?');
  await page.getByRole('button', { name: 'Отправить', exact: true }).click();
  await expect(
    page
      .getByText('Могу помочь проверить сведения работы.', { exact: false })
      .last(),
  ).toBeVisible();
  await expect.poll(() => modelCalls(page)).toBeGreaterThan(after);
  await page.getByRole('button', { name: 'Закрыть панель агента' }).click();
  await openDrafts(page);
  await openFields(page);
  await page
    .getByRole('textbox', { name: 'Фамилия', exact: true })
    .first()
    .fill('Петрова');
  await saveDraft(page);
  expect((await work()).facts.values.lastName).toBe('Петрова');
  const beforeRelease = await modelCalls(page);
  const release = await releaseDocuments(page, await openReleasePreview(page));
  const first = await downloadDocuments(page, release);
  const second = await downloadDocuments(page, release);
  for (const [index, bytes] of first.entries()) {
    expect(pilotDocxFragments(bytes).markdown).toContain('Петрова');
    expect(second[index]).toEqual(bytes);
  }
  expect(await modelCalls(page)).toBe(beforeRelease);
  const observations = {
    elapsedMs: Date.now() - begin,
    analysisWaitMs: waited,
    modelCalls: beforeRelease - count,
    lawyerMs: null,
    paidRub: 0,
  };
  await info.attach('pilot-observations', {
    contentType: 'application/json',
    body: JSON.stringify(observations),
  });
  console.log('BFL pilot', observations);
});
