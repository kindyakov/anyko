import { expect, setSystemTime, test } from 'bun:test';

import { workResponseSchema } from '@anyko/contracts/works';
import { createDatabase, createDatabasePool } from '@anyko/database';
import { createLogger } from '@anyko/logger';
import { startJobWorker } from '@anyko/worker/queues';

import type { SourceStorage } from '../../../packages/backend/src/modules/documents';
import { fingerprintInput } from '../../../packages/backend/src/modules/idempotency';
import { brandDocumentId } from '../../../packages/backend/src/platform/ids';
import { createBackend } from '../../../packages/backend/src/runtime';
import { publishRegisteredPackages } from '../../../packages/backend/src/runtime/publish-packages';
import { memberScope } from '../../../packages/backend/tests/support/scope';

import { pilotDocxFragments } from './support/bfl-pilot-docx';
import { integrationConfig } from './support/composition';
import { withWorkerTestDatabase } from './support/isolated-database';
import { fixtureWorkApp } from './support/work-app';

test('a stale preview must be refreshed before the first release fixes its filing date', () =>
  withWorkerTestDatabase(
    process.env.TEST_DATABASE_URL,
    'bfl_preview_date',
    async (databaseUrl) => {
      const redisUrl = process.env.TEST_REDIS_URL;
      if (!redisUrl) throw new Error('TEST_REDIS_URL required');
      const pool = createDatabasePool(databaseUrl);
      const db = createDatabase(pool);
      const logger = createLogger(
        {
          service: 'api',
          environment: 'test',
          release: 'bfl-preview-date',
          level: 'error',
        },
        { write: () => {} },
      );
      const files = new Map<string, Uint8Array>();
      const storage: SourceStorage = {
        exists: (key) => Promise.resolve(files.has(key)),
        get: (key) => {
          const bytes = files.get(key);
          if (!bytes) throw new Error('MISSING_OBJECT');
          return Promise.resolve(bytes);
        },
        put: (key, bytes) => {
          files.set(key, bytes);
          return Promise.resolve();
        },
        delete: (key) => {
          files.delete(key);
          return Promise.resolve();
        },
      };
      const config = integrationConfig({ databaseUrl, redisUrl });
      const api = createBackend(config, {
        logger,
        role: 'api',
        packageCatalog: 'published',
        dependencies: { storage },
      });
      const worker = createBackend(config, {
        logger,
        role: 'worker',
        packageCatalog: 'published',
        dependencies: {
          storage,
          parser: {
            parseDocument: () =>
              Promise.resolve({
                markdown: 'Синтетический источник',
                processorVersion: 'test',
                images: [],
              }),
            eraseAttempt: () => Promise.resolve(),
          },
        },
      });
      let jobs: Awaited<ReturnType<typeof startJobWorker>> | undefined;
      try {
        await publishRegisteredPackages(db);
        await api.ready();
        const workspaceId = crypto.randomUUID();
        const userId = crypto.randomUUID();
        await db.anykoWorkspace.create({
          data: { id: workspaceId, name: 'Проверка даты БФЛ' },
        });
        await db.user.create({
          data: {
            id: userId,
            name: 'Fixture',
            email: 'preview-date@example.test',
            emailVerified: true,
          },
        });
        await db.membership.create({
          data: { userId, workspaceId, role: 'owner' },
        });
        const scope = memberScope(workspaceId, userId);
        const workId = await api.workHttp.intake.createWork(scope, {
          packageVersion: 'bfl-bankruptcy-v16',
          title: 'Проверка даты БФЛ',
        });
        const app = fixtureWorkApp(api, logger, workspaceId, userId);
        const url = `http://localhost/api/v1/workspaces/${workspaceId}/works/${workId}`;
        const read = async () => {
          const response = await app.handle(new Request(url));
          expect(response.status).toBe(200);
          return workResponseSchema.parse(await response.json());
        };
        const release = (
          revision: number,
          referenceDate: string,
          key = crypto.randomUUID(),
          handler = app,
        ) =>
          handler.handle(
            new Request(`${url}/generate`, {
              method: 'POST',
              headers: {
                origin: api.workHttp.origin,
                'content-type': 'application/json',
                'idempotency-key': key,
              },
              body: JSON.stringify({ revision, referenceDate }),
            }),
          );

        setSystemTime(new Date('2026-12-27T20:59:55Z'));
        const beforeMidnight = await read();
        expect(beforeMidnight.fillingContext).toEqual({
          referenceDate: '2026-12-27',
          defaultDocumentDate: '27.12.2026',
        });

        setSystemTime(new Date('2026-12-27T21:00:05Z'));
        const stale = await release(beforeMidnight.work.revision, '2026-12-27');
        expect(stale.status).toBe(409);
        expect(await stale.json()).toMatchObject({
          error: { code: 'FILLING_DATE_CHANGED' },
        });
        const updated = await read();
        expect(updated.generations).toHaveLength(0);
        expect(updated.fillingContext).toEqual({
          referenceDate: '2026-12-28',
          defaultDocumentDate: '28.12.2026',
        });
        const key = crypto.randomUUID();
        const firstResponse = await release(
          updated.work.revision,
          '2026-12-28',
          key,
        );
        expect(firstResponse.status).toBe(202);
        await firstResponse.body?.cancel();

        const legacyKey = crypto.randomUUID();
        const legacyBody = {
          revision: updated.work.revision,
          referenceDate: '2026-12-28',
        };
        const legacyCommand =
          'POST /workspaces/:workspaceId/works/:workId/generate';
        await db.idempotencyKey.create({
          data: {
            workspaceId,
            key: legacyKey,
            command: legacyCommand,
            fingerprint: await fingerprintInput({
              params: { workspaceId, workId },
              body: legacyBody,
            }),
            token: crypto.randomUUID(),
            state: 'completed',
            status: 202,
            body: JSON.stringify({ status: 'queued' }),
            expiresAt: new Date('2026-12-31T00:00:00Z'),
            lockedUntil: new Date(),
          },
        });

        setSystemTime(new Date('2026-12-28T21:00:05Z'));
        const legacyReplay = await release(
          legacyBody.revision,
          legacyBody.referenceDate,
          legacyKey,
        );
        expect(legacyReplay.status).toBe(202);
        expect(await legacyReplay.json()).toEqual({ status: 'queued' });
        const accepted = await read();
        expect(accepted.generations).toHaveLength(1);
        const replay = await release(updated.work.revision, '2026-12-28', key);
        expect(replay.status).toBe(202);
        expect(await replay.json()).toEqual({
          status: 'queued',
          generationId: accepted.generations[0]?.id,
        });
        expect(
          (await release(updated.work.revision, '2026-12-29', key)).status,
        ).toBe(409);
        const reader = fixtureWorkApp(api, logger, workspaceId, userId, [
          'works.read',
        ]);
        expect(
          (await release(updated.work.revision, '2026-12-28', key, reader))
            .status,
        ).toBe(403);
        expect((await read()).generations).toHaveLength(1);
        expect(accepted.work.revision).toBe(updated.work.revision);
        expect(accepted.facts.values.documentDate).toBeNull();
        expect(accepted.fillingContext).toEqual({
          referenceDate: '2026-12-29',
          defaultDocumentDate: '28.12.2026',
        });

        setSystemTime();
        await worker.ready();
        jobs = await startJobWorker(worker.jobs, {
          prefix: `bfl-preview-${crypto.randomUUID()}`,
        });
        const checkReleasedDate = async () => {
          let generation = (await read()).generations[0];
          for (
            let attempt = 0;
            attempt < 150 && generation?.status === 'queued';
            attempt++
          ) {
            await Bun.sleep(50);
            generation = (await read()).generations[0];
          }
          expect(generation?.status).toBe('succeeded');
          if (!generation) throw new Error('Missing generated package');
          expect(generation.files).toHaveLength(3);
          for (const file of generation.files) {
            const response = await app.handle(
              new Request(
                `${url}/generations/${generation.id}/files/${file.id}`,
              ),
            );
            expect(response.status).toBe(200);
            const { markdown } = pilotDocxFragments(
              new Uint8Array(await response.arrayBuffer()),
            );
            expect(markdown).toContain('28.12.2026 г.');
            expect(markdown).not.toContain('29.12.2026 г.');
          }
        };
        await checkReleasedDate();

        const document = await api.workHttp.intake.uploadDocument(scope, {
          workId,
          filename: 'source.pdf',
          bytes: new TextEncoder().encode('%PDF-1.7\n% synthetic'),
          correlationId: crypto.randomUUID(),
          requestKey: crypto.randomUUID(),
        });
        await api.workHttp.intake.removeDocument(scope, {
          workId,
          documentId: brandDocumentId(document.id),
          revision: (await read()).work.revision,
        });
        let afterDetach = await read();
        for (
          let attempt = 0;
          attempt < 150 && afterDetach.cleanupPending;
          attempt++
        ) {
          await Bun.sleep(50);
          afterDetach = await read();
        }
        expect(afterDetach.cleanupPending).toBe(false);
        expect(afterDetach.generations).toHaveLength(0);
        setSystemTime(new Date('2026-12-28T21:00:05Z'));
        afterDetach = await read();
        expect(afterDetach.fillingContext).toEqual({
          referenceDate: '2026-12-29',
          defaultDocumentDate: '28.12.2026',
        });
        expect(afterDetach.facts.values.documentDate).toBeNull();
        const latest = await release(afterDetach.work.revision, '2026-12-29');
        expect(latest.status).toBe(202);
        await latest.body?.cancel();
        setSystemTime();
        await checkReleasedDate();
      } finally {
        setSystemTime();
        await jobs?.stop();
        await worker.stop();
        await api.stop();
        await db.$disconnect();
        await pool.end();
      }
    },
  ));
