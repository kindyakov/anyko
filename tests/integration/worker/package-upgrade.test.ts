import { expect, test } from 'bun:test';

import { z } from 'zod';

import {
  getWorkPackageComparison,
  queuedGenerationSchema,
} from '@anyko/contracts/works';

import { withPilotRelease } from './support/bfl-release';

const previous = 'bfl-bankruptcy-v15';
const pilot = 'bfl-bankruptcy-v16';
const comparisonUrl = `/package-comparison?targetVersion=${pilot}`;

test('a BFL package comparison renders both versions without changing the work', async () => {
  await withPilotRelease(async ({ createWork }) => {
    const work = await createWork(previous);
    const original = await work.read();
    const saved = await work.request('/fields', 'PATCH', {
      revision: original.work.revision,
      values: {
        registrationAddress: '300000, г. Тула, ул. Мира, д. 12',
        city: 'г. Тула',
      },
    });
    expect(saved.status).toBe(200);
    const before = await work.read();

    const response = await work.request(comparisonUrl);
    expect(response.status).toBe(200);
    const comparison = getWorkPackageComparison.response.schema.parse(
      await response.json(),
    );
    expect(comparison.fromVersion).toBe(previous);
    expect(comparison.toVersion).toBe(pilot);
    expect(comparison.forms.find(({ id }) => id === 'statement')?.change).toBe(
      'changed',
    );
    expect(comparison.roles.find(({ key }) => key === 'city')?.transfer).toBe(
      'review',
    );
    expect(
      comparison.requirements.find(
        ({ key }) => key === 'evidence:registrationAddress:',
      ),
    ).toEqual({
      key: 'evidence:registrationAddress:',
      change: 'added',
      before: null,
      after:
        'Адрес регистрации — Штамп регистрации в паспорте должника (нужна повторная сверка)',
    });
    const statement = comparison.result.find(({ id }) => id === 'statement');
    expect(statement?.before?.version).toBe('bfl-statement-v13');
    expect(statement?.after?.version).toBe('bfl-statement-v14');
    expect(statement?.after?.values.registrationAddress).toBe(
      '300000, г. Тула, ул. Мира, д. 12',
    );
    const after = await work.read();
    expect(after.work).toEqual(before.work);
    expect(after.facts).toEqual(before.facts);
  });
});

const token = z.object({ revision: z.number(), comparison: z.string() });

test('an explicit current comparison keeps decisions and the previous release in the same work', async () => {
  await withPilotRelease(async ({ createWork, startWorker, reads }) => {
    const work = await createWork(previous);
    const original = await work.read();
    const address = '300000, г. Тула, ул. Мира, д. 12';
    const debts = [
      { contractNumber: 'Д-9', name: 'Банк', amount: '1000.00' },
      { contractNumber: 'Д-10', name: 'Банк', amount: '2700.00' },
    ];
    expect(
      (
        await work.request('/fields', 'PATCH', {
          revision: original.work.revision,
          values: { registrationAddress: address, city: 'г. Тула', debts },
        })
      ).status,
    ).toBe(200);
    await startWorker();
    const releaseResponse = await work.release(await work.read());
    expect(releaseResponse.status).toBe(202);
    const { generationId } = queuedGenerationSchema.parse(
      await releaseResponse.json(),
    );
    const generation = await (async () => {
      for (let attempt = 0; attempt < 150; attempt++) {
        const item = (await work.read()).generations.find(
          ({ id }) => id === generationId,
        );
        if (item && item.status !== 'queued') return item;
        await Bun.sleep(50);
      }
      throw new Error('The previous release did not finish');
    })();
    expect(generation.status).toBe('succeeded');
    const file = generation.files[0];
    if (!file) throw new Error('Missing released file');
    const downloadPath = `/generations/${generation.id}/files/${file.id}`;
    const initialDownload = await work.request(downloadPath);
    expect(initialDownload.status).toBe(200);
    const bytes = await initialDownload.arrayBuffer();

    const compare = async () => {
      const response = await work.request(comparisonUrl);
      expect(response.status).toBe(200);
      return token.parse(await response.json());
    };
    const first = await compare();
    expect(
      (
        await work.request('/fields', 'PATCH', {
          revision: first.revision,
          values: { lastName: 'Иванов' },
        })
      ).status,
    ).toBe(200);
    const apply = (confirmation: z.infer<typeof token>) =>
      work.request('/upgrade', 'POST', {
        ...confirmation,
        targetVersion: pilot,
      });
    const outdated = await apply(first);
    expect(outdated.status).toBe(409);
    expect(await outdated.json()).toMatchObject({
      error: { code: 'REVISION_CONFLICT' },
    });
    expect((await work.read()).work.packageVersion).toBe(previous);

    const latest = await compare();
    const acceptance = await apply(latest);
    expect(acceptance.status).toBe(200);
    const after = await work.read();
    expect(after.work).toMatchObject({
      id: original.work.id,
      revision: latest.revision + 1,
      packageVersion: pilot,
      confirmedRevision: null,
    });
    expect(after.facts.values).toMatchObject({
      registrationAddress: address,
      lastName: 'Иванов',
      debts,
    });
    expect(after.facts.values).not.toHaveProperty('city');
    expect(after.facts.manual).toContain('registrationAddress');
    const rows = after.facts.obligations?.debts?.rows ?? [];
    expect(rows.map(({ id }) => id)).toEqual(['legacy-1', 'legacy-2']);
    for (const { manual } of rows) {
      expect(manual).toContain('contractNumber');
      expect(manual).toContain('amount');
    }
    expect(after.generations).toHaveLength(1);
    const readsBeforeDownload = reads.length;
    const repeatedDownload = await work.request(downloadPath);
    expect(repeatedDownload.status).toBe(200);
    expect(await repeatedDownload.arrayBuffer()).toEqual(bytes);
    expect(reads.slice(readsBeforeDownload)).toHaveLength(1);
    expect(reads[readsBeforeDownload]).toMatch(/^generated\//u);
  });
});

test('if recording the new revision fails, the package and decisions stay intact; the old revision can be restored after retry', async () => {
  await withPilotRelease(async ({ db, createWork }) => {
    const work = await createWork(previous);
    const original = await work.read();
    expect(
      (
        await work.request('/fields', 'PATCH', {
          revision: original.work.revision,
          values: { registrationAddress: 'Тула', city: 'Тула' },
        })
      ).status,
    ).toBe(200);
    const before = await work.read();
    const response = await work.request(comparisonUrl);
    expect(response.status).toBe(200);
    const confirmation = token.parse(await response.json());
    const apply = () =>
      work.request('/upgrade', 'POST', {
        ...confirmation,
        targetVersion: pilot,
      });

    // Reject the revision insert after the work row has been updated.
    await db.$executeRaw`ALTER TABLE "WorkFactRevision" ADD CONSTRAINT fixture_revision_unavailable CHECK ("packageVersion" <> 'bfl-bankruptcy-v16')`;
    expect((await apply()).status).toBe(500);
    const afterFailure = await work.read();
    expect(afterFailure.work).toEqual(before.work);
    expect(afterFailure.facts).toEqual(before.facts);
    await db.$executeRaw`ALTER TABLE "WorkFactRevision" DROP CONSTRAINT fixture_revision_unavailable`;

    expect((await apply()).status).toBe(200);
    const upgraded = await work.read();
    const history = await work.request('/draft-revisions');
    expect(history.status).toBe(200);
    expect(await history.json()).toMatchObject({
      items: [
        {
          revision: upgraded.work.revision,
          previousRevision: before.work.revision,
          packageVersion: pilot,
          previousPackageVersion: previous,
        },
      ],
    });
    const restore = await work.request(
      `/draft-revisions/${String(before.work.revision)}/restore`,
      'POST',
      {
        revision: upgraded.work.revision,
      },
    );
    expect(restore.status).toBe(200);
    const restored = await work.read();
    expect(restored.work).toMatchObject({
      id: original.work.id,
      revision: upgraded.work.revision + 1,
      packageVersion: previous,
    });
    expect(restored.facts.values).toMatchObject({
      registrationAddress: 'Тула',
      city: 'Тула',
    });
    const retainedHistory = await work.request('/draft-revisions');
    expect(retainedHistory.status).toBe(200);
    expect(await retainedHistory.json()).toMatchObject({
      total: 2,
      items: [
        {
          packageVersion: previous,
          previousPackageVersion: pilot,
          restoredFrom: before.work.revision,
        },
        { packageVersion: pilot, previousPackageVersion: previous },
      ],
    });
  });
});
