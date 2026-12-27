import { expect, test } from 'bun:test';

import { z } from 'zod';

import {
  getWorkPackageComparison,
  queuedGenerationSchema,
} from '@anyko/contracts/works';

import { withPilotRelease, withPilotReleaseCopy } from './support/bfl-release';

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

test('a restored legacy work keeps its decisions, session and previous DOCX through explicit continuation', async () => {
  await withPilotRelease(async (fixture) => {
    const work = await fixture.createWork(previous);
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
    const saved = await work.read();
    const businessDebt = { name: 'Поставщик', contractNumber: 'ИП-1' };
    // Historical arrays could come from extraction and be confirmed in bulk.
    await fixture.db.$executeRaw`
      UPDATE "WorkFacts"
      SET "payload" = jsonb_set("payload", '{values,businessDebts}', ${JSON.stringify([businessDebt])}::jsonb)
      WHERE "workspaceId" = ${fixture.workspaceId} AND "workId" = ${original.work.id}
    `;
    expect(
      (
        await work.request('/confirm', 'POST', {
          revision: saved.work.revision,
        })
      ).status,
    ).toBe(200);
    if (!saved.session) throw new Error('Missing work session');
    const sessionId = saved.session.id;
    await fixture.db.workAgentSession.update({
      where: { id: sessionId },
      data: {
        revision: 1,
        context: {
          version: 1,
          workRevision: saved.work.revision,
          inputRevision: saved.work.inputRevision,
          settingsRevision: 1,
          promptVersion: 'work-context-v1',
          summary: 'В прежней редакции сохранено два договора банка.',
          documents: [],
          missingFields: ['firstName'],
          conflictFields: [],
        },
      },
    });
    await fixture.startWorker();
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

    const legacy = await work.read();
    expect(legacy.session).toMatchObject({ id: sessionId });
    expect(legacy.facts.confirmed).toContain('firstName');
    await withPilotReleaseCopy(fixture, async (copy) => {
      const copied = copy.openWork(original.work.id);
      expect(await copied.read()).toEqual(legacy);
      const migration = await Bun.file(
        new URL(
          '../../../packages/database/prisma/migrations/202612270141_legacy_bfl_confirmation/migration.sql',
          import.meta.url,
        ),
      ).text();
      await copy.db.$executeRawUnsafe(migration);
      const migrated = await copied.read();
      expect(migrated.work).toEqual(legacy.work);
      expect(migrated.session).toEqual(legacy.session);
      expect(migrated.facts.values).toEqual(legacy.facts.values);
      expect(migrated.facts.values.firstName).toBeNull();
      expect(migrated.facts.confirmed).not.toContain('firstName');
      expect(migrated.facts.confirmed).toContain('debts');
      await copy.db.$executeRawUnsafe(migration);
      expect(await copied.read()).toEqual(migrated);
      const compare = async () => {
        const response = await copied.request(comparisonUrl);
        expect(response.status).toBe(200);
        const comparison = getWorkPackageComparison.response.schema.parse(
          await response.json(),
        );
        expect(comparison.renderings.after.needsReview).toContain(
          'businessDebts',
        );
        return token.parse(comparison);
      };
      const first = await compare();
      expect(
        (
          await copied.request('/fields', 'PATCH', {
            revision: first.revision,
            values: { lastName: 'Иванов' },
          })
        ).status,
      ).toBe(200);
      const apply = (confirmation: z.infer<typeof token>) =>
        copied.request('/upgrade', 'POST', {
          ...confirmation,
          targetVersion: pilot,
        });
      const outdated = await apply(first);
      expect(outdated.status).toBe(409);
      expect(await outdated.json()).toMatchObject({
        error: { code: 'REVISION_CONFLICT' },
      });
      expect((await copied.read()).work.packageVersion).toBe(previous);

      const latest = await compare();
      const lateRelease = await copied.release(await copied.read());
      expect(lateRelease.status).toBe(202);
      const lateGeneration = queuedGenerationSchema.parse(
        await lateRelease.json(),
      ).generationId;
      if (!lateGeneration) throw new Error('Missing queued release');
      const lateRun = await copy.db.run.findFirstOrThrow({
        where: { workId: original.work.id, generationId: lateGeneration },
      });
      const busy = await apply(latest);
      expect(busy.status).toBe(409);
      expect(await busy.json()).toMatchObject({ error: { code: 'WORK_BUSY' } });
      // Simulate cancellation of the old run before the switch.
      await copy.db.run.update({
        where: { id: lateRun.id },
        data: { status: 'cancelled' },
      });
      const acceptance = await apply(latest);
      expect(acceptance.status).toBe(200);
      const after = await copied.read();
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
      expect(after.session).toEqual(legacy.session);
      expect(after.facts.values).not.toHaveProperty('city');
      expect(after.facts.manual).toContain('registrationAddress');
      expect(after.facts.values.firstName).toBeNull();
      expect(after.facts.confirmed).not.toContain('firstName');
      expect(after.facts.values.businessDebts).toEqual([businessDebt]);
      expect(after.facts.confirmed).toContain('businessDebts');
      expect(after.facts.needsReview).toContain('businessDebts');
      expect(after.facts.obligations?.businessDebts?.rows).toEqual([
        { id: 'legacy-1', manual: [], balanceEvidence: null },
      ]);
      expect(after.facts.needsReview).toContain('debts');
      const rows = after.facts.obligations?.debts?.rows ?? [];
      expect(rows.map(({ id }) => id)).toEqual(['legacy-1', 'legacy-2']);
      for (const { manual } of rows) {
        expect(manual).toContain('contractNumber');
        expect(manual).toContain('amount');
      }
      // Reintroduce the old release with a claim whose input revision matches
      // the work, so the persisted generation package must fence publication.
      await copy.db.run.update({
        where: { id: lateRun.id },
        data: { status: 'queued', inputRevision: after.work.inputRevision },
      });
      const originalObjects = [...copy.files.keys()];
      await copy.startWorker();
      const replayed = await (async () => {
        for (let attempt = 0; attempt < 150; attempt++) {
          const release = (await copied.read()).generations.find(
            ({ id }) => id === lateGeneration,
          );
          if (release && release.status !== 'queued') return release;
          await Bun.sleep(50);
        }
        throw new Error('The previous package delivery did not finish');
      })();
      await copy.stopWorker();
      expect(replayed.status).toBe('failed');
      expect(replayed.files.every(({ status }) => status !== 'succeeded')).toBe(
        true,
      );
      expect([...copy.files.keys()]).toEqual(originalObjects);
      const readsBeforeDownload = copy.reads.length;
      const repeatedDownload = await copied.request(downloadPath);
      expect(repeatedDownload.status).toBe(200);
      expect(await repeatedDownload.arrayBuffer()).toEqual(bytes);
      expect(copy.reads.slice(readsBeforeDownload)).toHaveLength(1);
      expect(copy.reads[readsBeforeDownload]).toMatch(/^generated\//u);
      expect((await copied.release(migrated)).status).toBe(409);
      const deletion = await copied.request('', 'DELETE');
      expect(deletion.status).toBe(202);
      expect(await deletion.json()).toEqual({ status: 'deleting' });
      await copy.recoverOffline([]);
      const deleted = await copied.request('/deletion');
      expect(deleted.status).toBe(200);
      expect(await deleted.json()).toEqual({ status: 'deleted' });
      expect(
        [...copy.files.keys()].filter((key) => key.startsWith('generated/')),
      ).toEqual([]);
      expect((await copied.request(downloadPath)).status).toBe(404);
    });
    expect(await work.read()).toEqual(legacy);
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
