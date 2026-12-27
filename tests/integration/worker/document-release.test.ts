import { expect, setSystemTime, test } from 'bun:test';

import { documentResponseSchema } from '@anyko/contracts/documents';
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
const initialSource = new URL(
  '../../fixtures/bfl-acceptance/active/01-passport.png',
  import.meta.url,
);
const addedSource = new URL(
  '../../fixtures/bfl-acceptance/dismissed/01-passport.png',
  import.meta.url,
);

async function waitForSource(read: () => Promise<WorkView>, id: string) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const source = (await read()).documents.find((item) => item.id === id);
    if (source?.status === 'succeeded') return;
    if (source?.status === 'failed')
      throw new Error('The control source was not prepared');
    await Bun.sleep(50);
  }
  throw new Error('The control source did not finish');
}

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
  const firstWrite = Promise.withResolvers<undefined>();
  const resume = Promise.withResolvers<undefined>();
  await withPilotRelease(
    async ({ db, reads, createWork, startWorker }) => {
      try {
        setSystemTime(new Date('2026-12-27T15:00:00Z'));
        const work = await createWork();
        await startWorker();
        const setup = await work.uploadSource(
          new File([Bun.file(initialSource)], 'original.png', {
            type: 'image/png',
          }),
        );
        expect(setup.status).toBe(202);
        const original = documentResponseSchema.parse(
          await setup.json(),
        ).document;
        await waitForSource(work.read, original.id);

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

        const key = crypto.randomUUID();
        const firstId = await releaseId(await work.release(preview, key));
        await firstWrite.promise;

        const other = await createWork();
        const reused = await other.release(await other.read(), key);
        expect(reused.status).toBe(409);
        expect(await reused.json()).toMatchObject({
          error: { code: 'IDEMPOTENCY_CONFLICT' },
        });
        expect((await other.read()).generations).toHaveLength(0);
        const concurrent = await work.request('/fields', 'PATCH', {
          revision: preview.work.revision,
          values: { registrationAddress: newAddress, documentDate: manualDate },
        });
        expect(concurrent.status).toBe(200);
        const upload = await work.uploadSource(
          new File([Bun.file(addedSource)], 'additional.png', {
            type: 'image/png',
          }),
        );
        expect(upload.status).toBe(202);
        const additional = documentResponseSchema.parse(
          await upload.json(),
        ).document;
        const withNewSource = await work.read();
        expect(
          withNewSource.documents.some(({ id }) => id === additional.id),
        ).toBe(true);
        expect(withNewSource.work.inputRevision).toBeGreaterThan(
          preview.work.inputRevision,
        );
        resume.resolve(undefined);
        await waitForSource(work.read, additional.id);

        const first = await waitForRelease(work.read, firstId);
        checkRelease(preview, first, oldAddress, '27.12.2026');
        const oldFiles = new Map<string, Uint8Array<ArrayBuffer>>();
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
        expect(reads.slice(readCount)).toHaveLength(1);
        expect(reads[readCount]).toMatch(/^generated\//u);
        expect((await work.read()).generations).toHaveLength(2);
      } finally {
        resume.resolve(undefined);
      }
    },
    {
      async beforeWrite(key) {
        if (!key.startsWith('generated/')) return;
        firstWrite.resolve(undefined);
        await resume.promise;
      },
    },
  );
});

test.each([
  { fault: 'unavailable', errorCode: 'TEMPLATE_READ_FAILED' },
  { fault: 'corrupted', errorCode: 'TEMPLATE_CHECKSUM_MISMATCH' },
])(
  'the other forms remain downloadable when the inventory template is $fault',
  async ({ fault, errorCode }) => {
    let inventoryAvailable = false;
    await withPilotRelease(
      async ({ createWork, reads, startWorker }) => {
        setSystemTime(new Date('2026-12-27T15:00:00Z'));
        const work = await createWork();
        const saved = await work.request('/fields', 'PATCH', {
          revision: (await work.read()).work.revision,
          values: { registrationAddress: oldAddress },
        });
        expect(saved.status).toBe(200);
        const preview = await work.read();
        const firstId = await releaseId(await work.release(preview));
        await startWorker();

        const first = await waitForRelease(work.read, firstId);
        expect(first.status).toBe('partial');
        expect(
          first.files.map(({ filename, status }) => [filename, status]),
        ).toEqual([
          ['creditors.docx', 'succeeded'],
          ['inventory.docx', 'failed'],
          ['statement.docx', 'succeeded'],
        ]);
        const inventory = first.files.find(
          ({ filename }) => filename === 'inventory.docx',
        );
        expect(inventory).toMatchObject({
          templateVersion: 'bfl-inventory-v4',
          errorCode,
        });
        expect(
          reads.filter((key) => key.startsWith('templates/')).sort(),
        ).toEqual(
          preview.package.documents
            .map(
              ({ version, checksum }) =>
                `templates/${version}/${checksum}.docx`,
            )
            .sort(),
        );
        const output = new Map<string, Uint8Array<ArrayBuffer>>();
        for (const file of first.files) {
          const response = await work.request(
            `/generations/${firstId}/files/${file.id}`,
          );
          if (file.status === 'failed') {
            expect(response.status).toBe(409);
            continue;
          }
          expect(response.status).toBe(200);
          const bytes = new Uint8Array(await response.arrayBuffer());
          expect(pilotDocxFragments(bytes).markdown).toContain(oldAddress);
          output.set(file.id, bytes);
        }

        inventoryAvailable = true;
        setSystemTime(new Date('2026-12-28T15:00:00Z'));
        const updated = await work.request('/fields', 'PATCH', {
          revision: (await work.read()).work.revision,
          values: { registrationAddress: newAddress },
        });
        expect(updated.status).toBe(200);
        const secondId = await releaseId(await work.release(await work.read()));
        const second = await waitForRelease(work.read, secondId);
        expect(second.status).toBe('succeeded');
        expect(second.files).toHaveLength(3);
        for (const { id } of second.files) {
          expect(first.files.some((file) => file.id === id)).toBe(false);
          const response = await work.request(
            `/generations/${secondId}/files/${id}`,
          );
          expect(response.status).toBe(200);
          const text = pilotDocxFragments(
            new Uint8Array(await response.arrayBuffer()),
          ).markdown;
          expect(text).toContain(newAddress);
          expect(text).not.toContain(oldAddress);
        }

        expect((await work.read()).generations).toEqual([second, first]);
        for (const [fileId, bytes] of output) {
          const response = await work.request(
            `/generations/${firstId}/files/${fileId}`,
          );
          expect(response.status).toBe(200);
          expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
        }
      },
      {
        beforeRead(key) {
          if (
            !inventoryAvailable &&
            key.startsWith('templates/bfl-inventory-v4/')
          ) {
            if (fault === 'unavailable') throw new Error('MISSING_OBJECT');
            return new Uint8Array([0, 1, 2]);
          }
          return undefined;
        },
      },
    );
  },
);

test('redelivery after an interrupted release keeps the first file and renders only pending forms', async () => {
  const secondWrite = Promise.withResolvers<undefined>();
  const resume = Promise.withResolvers<undefined>();
  let generatedWrites = 0;
  await withPilotRelease(
    async ({ reads, createWork, startWorker, reconcile }) => {
      try {
        setSystemTime(new Date('2026-12-27T15:00:00Z'));
        const work = await createWork();
        const generationId = await releaseId(
          await work.release(await work.read()),
        );
        await startWorker();
        await secondWrite.promise;
        const running = (await work.read()).generations[0];
        expect(running).toMatchObject({ id: generationId, status: 'queued' });
        const saved = running?.files.filter(
          ({ status }) => status === 'succeeded',
        );
        expect(saved).toHaveLength(1);
        const firstFile = saved?.[0];
        if (!firstFile) throw new Error('The first form was not published');
        const href = `/generations/${generationId}/files/${firstFile.id}`;
        const first = await work.request(href);
        expect(first.status).toBe(200);
        const bytes = new Uint8Array(await first.arrayBuffer());

        setSystemTime(new Date('2026-12-27T15:31:00Z'));
        await reconcile();
        expect((await work.read()).runs[0]?.status).toBe('queued');
        resume.resolve(undefined);

        const completed = await waitForRelease(work.read, generationId);
        expect(completed.status).toBe('succeeded');
        expect(completed.files.map(({ status }) => status)).toEqual([
          'succeeded',
          'succeeded',
          'succeeded',
        ]);
        expect(
          reads.filter((key) =>
            key.startsWith(`templates/${firstFile.templateVersion}/`),
          ),
        ).toHaveLength(1);
        expect(generatedWrites).toBe(4);
        const retained = await work.request(href);
        expect(retained.status).toBe(200);
        expect(new Uint8Array(await retained.arrayBuffer())).toEqual(bytes);
        expect((await work.read()).generations).toHaveLength(1);
      } finally {
        resume.resolve(undefined);
      }
    },
    {
      async beforeWrite(key) {
        if (key.startsWith('generated/') && ++generatedWrites === 2) {
          secondWrite.resolve(undefined);
          await resume.promise;
        }
      },
    },
  );
});
