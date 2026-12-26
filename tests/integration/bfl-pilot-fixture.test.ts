import { expect, test } from 'bun:test';
import { join } from 'node:path';

import { strFromU8, unzipSync } from 'fflate';
import { z } from 'zod';

const root = join(import.meta.dir, '../fixtures/bfl-acceptance');

async function paragraphs(filename: string) {
  const bytes = new Uint8Array(
    await Bun.file(join(root, filename)).arrayBuffer(),
  );
  const document = unzipSync(bytes)['word/document.xml'];
  if (!document) throw new Error('Missing document.xml');
  const xml = strFromU8(document);
  return [...xml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)].map((p) =>
    [...p[0].matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)]
      .map((text) => text[1])
      .join(''),
  );
}

test('checked bank evidence distinguishes two current contracts from closed and earlier amounts', async () => {
  const expected = z
    .object({
      source: z.string(),
      earlierSource: z.string(),
      activeContracts: z.array(
        z.object({ number: z.string(), amountRub: z.string() }),
      ),
      bankTotalRub: z.string(),
      closedContract: z.string(),
      supersededAmountRub: z.string(),
      interestBreakdown: z.null(),
    })
    .parse(await Bun.file(join(root, 'pilot/expected.json')).json());
  const current = await paragraphs(expected.source);
  const earlier = await paragraphs(expected.earlierSource);
  expect(current.slice(3, 9)).toEqual([
    'Справка № QA-5417 от 18.11.2026. Расчёт по состоянию на 18.11.2026.',
    'Кредитный договор № QA-VT-51 от 23.05.2024.',
    'Полная задолженность по кредитному договору № QA-VT-51 — 145 006,47 руб.',
    'Кредитный договор № QA-VT-52 от 16.06.2024.',
    'Полная задолженность по кредитному договору № QA-VT-52 — 11 500,25 руб.',
    'Кредитный договор № QA-VT-53 от 15.01.2024. Договор закрыт. Задолженность отсутствует.',
  ]);
  expect(earlier.join('\n')).toContain('28.10.2026');
  expect(earlier.join('\n')).toContain('151 000,00 руб.');
  expect(expected.activeContracts).toEqual([
    { number: 'QA-VT-51', amountRub: '145006.47' },
    { number: 'QA-VT-52', amountRub: '11500.25' },
  ]);
  expect(expected.bankTotalRub).toBe('156506.72');
  expect(expected.closedContract).toBe('QA-VT-53');
  expect(expected.supersededAmountRub).toBe('151000.00');
  expect(expected.interestBreakdown).toBeNull();
});

test('mixed PDF contains selectable text and a photo', async () => {
  const bytes = await Bun.file(
    join(root, 'pilot/mixed-text-photo.pdf'),
  ).arrayBuffer();
  const pdf = new TextDecoder('latin1').decode(bytes);
  expect(pdf).toStartWith('%PDF-1.4');
  expect(pdf).toContain('(Synthetic mixed document: text and photo) Tj');
  expect(pdf).toContain('/Subtype /Image');
  expect(pdf).toContain('/Photo Do');
});
