import { expect, setSystemTime, test } from 'bun:test';

import {
  queuedGenerationSchema,
  workResponseSchema,
  type WorkView,
} from '@anyko/contracts/works';

import { prepareTemplate } from '../../../packages/document-values/src/template-filling';

import { pilotDocxFragments } from './support/bfl-pilot-docx';
import { withPilotRelease } from './support/bfl-release';

const oldAddress = '300000, г. Тула, ул. Мира, д. 12';
const newAddress = '170000, г. Тверь, ул. Садовая, д. 4';
const manualDate = '15.12.2026';

async function waitForRelease(read: () => Promise<WorkView>, id: string) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const generation = (await read()).generations.find(
      (item) => item.id === id,
    );
    if (generation && generation.status !== 'queued') return generation;
    await Bun.sleep(50);
  }
  throw new Error('The release did not finish');
}

function checkRelease(
  view: WorkView,
  generation: WorkView['generations'][number],
  address: string,
  date: string,
) {
  expect(generation.status).toBe('succeeded');
  expect(generation.revision).toBe(view.work.revision);
  expect(
    generation.files.map(({ templateVersion }) => templateVersion).sort(),
  ).toEqual(view.package.documents.map(({ version }) => version).sort());
  const context = view.fillingContext;
  if (!context) throw new Error('The pilot preview is missing');
  for (const form of view.package.documents) {
    const preview = prepareTemplate(
      { ...form, fields: view.package.fields },
      view.facts.values,
      {
        ...context,
        needsReview: view.facts.needsReview,
      },
    );
    expect(preview.scalars.registrationAddress).toBe(address);
    expect(preview.scalars.documentDate).toBe(`${date} г.`);
  }
}

async function releaseId(response: Response) {
  expect(response.status).toBe(202);
  const { generationId } = queuedGenerationSchema.parse(await response.json());
  if (!generationId)
    throw new Error('The accepted response is missing its release ID');
  return generationId;
}

test('pilot releases keep the preview revision, issue each form, and download the original bytes', async () => {
  const firstWrite = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  await withPilotRelease(
    async ({ db, reads, createWork, startWorker }) => {
      try {
        setSystemTime(new Date('2026-12-27T15:00:00Z'));
        const work = await createWork();
        const before = await work.read();
        const saved = await work.request('/fields', 'PATCH', {
          revision: before.work.revision,
          values: { registrationAddress: oldAddress },
        });
        expect(saved.status).toBe(200);
        const preview = workResponseSchema.parse(await saved.json());
        expect(preview.work.confirmedRevision).toBeNull();

        const stale = await work.release(before);
        expect(stale.status).toBe(409);
        expect(await stale.json()).toMatchObject({
          error: { code: 'REVISION_CONFLICT' },
        });
        expect((await work.read()).generations).toHaveLength(0);

        const firstId = await releaseId(await work.release(preview));
        await startWorker();
        await firstWrite.promise;
        const concurrent = await work.request('/fields', 'PATCH', {
          revision: preview.work.revision,
          values: { registrationAddress: newAddress, documentDate: manualDate },
        });
        expect(concurrent.status).toBe(200);
        resume.resolve();

        const first = await waitForRelease(work.read, firstId);
        checkRelease(preview, first, oldAddress, '27.12.2026');
        const oldFiles = new Map<string, Uint8Array>();
        for (const file of first.files) {
          const response = await work.request(
            `/generations/${firstId}/files/${file.id}`,
          );
          expect(response.status).toBe(200);
          const bytes = new Uint8Array(await response.arrayBuffer());
          const text = pilotDocxFragments(bytes).markdown;
          expect(text).toContain(oldAddress);
          expect(text).toContain('27.12.2026 г.');
          expect(text).not.toContain(newAddress);
          oldFiles.set(file.id, bytes);
        }

        setSystemTime(new Date('2026-12-28T15:00:00Z'));
        const updated = await work.read();
        expect(updated.fillingContext?.referenceDate).toBe('2026-12-28');
        const secondId = await releaseId(await work.release(updated));
        const second = await waitForRelease(work.read, secondId);
        checkRelease(updated, second, newAddress, manualDate);
        for (const file of second.files) {
          const response = await work.request(
            `/generations/${secondId}/files/${file.id}`,
          );
          expect(response.status).toBe(200);
          const text = pilotDocxFragments(
            new Uint8Array(await response.arrayBuffer()),
          ).markdown;
          expect(text).toContain(newAddress);
          expect(text).toContain(`${manualDate} г.`);
        }
        expect((await work.read()).generations.map(({ id }) => id)).toEqual([
          secondId,
          firstId,
        ]);

        // A release from an older writer can have values unavailable to today's snapshot decoder.
        await db.workGeneration.update({
          where: { id: firstId },
          data: { values: 'retired encoding' },
        });
        const statement = first.files.find(({ title }) =>
          title.startsWith('Заявление'),
        );
        if (!statement) throw new Error('The statement is missing');
        const link = `/generations/${firstId}/files/${statement.id}`;
        const other = await createWork();
        const readCount = reads.length;
        expect((await work.restricted.request(link)).status).toBe(403);
        expect((await other.request(link)).status).toBe(404);
        expect(reads).toHaveLength(readCount);
        const old = await work.request(link);
        expect(old.status).toBe(200);
        expect(old.headers.get('content-disposition')).toBe(
          `attachment; filename="${statement.filename}"`,
        );
        const expected = oldFiles.get(statement.id);
        if (!expected) throw new Error('The saved statement is missing');
        expect(new Uint8Array(await old.arrayBuffer())).toEqual(expected);
        expect(reads.slice(readCount)).toEqual([
          expect.stringMatching(/^generated\//u),
        ]);
        expect((await work.read()).generations).toHaveLength(2);
      } finally {
        resume.resolve();
      }
    },
    async (key) => {
      if (!key.startsWith('generated/')) return;
      firstWrite.resolve();
      await resume.promise;
    },
  );
});
