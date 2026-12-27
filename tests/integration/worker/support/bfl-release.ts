import { expect, setSystemTime } from 'bun:test';

import { workResponseSchema, type WorkView } from '@anyko/contracts/works';
import {
  createDatabase,
  createDatabasePool,
  type Database,
} from '@anyko/database';
import { createLogger } from '@anyko/logger';
import { startJobWorker } from '@anyko/worker/queues';

import type { SourceStorage } from '../../../../packages/backend/src/modules/documents';
import { createBackend } from '../../../../packages/backend/src/runtime';
import { publishRegisteredPackages } from '../../../../packages/backend/src/runtime/publish-packages';
import { memberScope } from '../../../../packages/backend/tests/support/scope';

import { integrationConfig } from './composition';
import { withWorkerTestDatabase } from './isolated-database';
import { withRestoredWorkerDatabase } from './restored-database';
import { fixtureWorkApp } from './work-app';

function workClient(
  app: ReturnType<typeof fixtureWorkApp>,
  url: string,
  origin: string,
) {
  function request(path: string, method = 'GET', body?: unknown, key?: string) {
    return app.handle(
      new Request(`${url}${path}`, {
        method,
        headers: {
          origin,
          ...(body !== undefined && { 'content-type': 'application/json' }),
          ...(key && { 'idempotency-key': key }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      }),
    );
  }
  return {
    request,
    read: async () => {
      const response = await request('');
      expect(response.status).toBe(200);
      return workResponseSchema.parse(await response.json());
    },
    uploadSource: (file: File) => {
      const body = new FormData();
      body.append('file', file);
      return app.handle(
        new Request(`${url}/documents`, {
          method: 'POST',
          headers: { origin, 'idempotency-key': crypto.randomUUID() },
          body,
        }),
      );
    },
    release(preview: WorkView, key = crypto.randomUUID()) {
      return request(
        '/generate',
        'POST',
        {
          revision: preview.work.revision,
          referenceDate: preview.fillingContext?.referenceDate,
        },
        key,
      );
    },
  };
}

interface StorageHooks {
  beforeWrite?: (key: string) => Promise<void>;
  beforeRead?: (key: string) => Uint8Array | undefined;
  publish?: (db: Database) => Promise<unknown>;
}

export async function withPilotRelease(
  run: (fixture: Awaited<ReturnType<typeof pilotWork>>) => Promise<void>,
  hooks: StorageHooks = {},
) {
  await withWorkerTestDatabase(
    process.env.TEST_DATABASE_URL,
    'bfl_release',
    async (databaseUrl) => {
      const fixture = await pilotWork(databaseUrl, hooks);
      try {
        await run(fixture);
      } finally {
        await fixture.stop();
      }
    },
  );
}

export async function withPilotReleaseCopy(
  original: Awaited<ReturnType<typeof pilotWork>>,
  run: (copy: Awaited<ReturnType<typeof pilotWork>>) => Promise<void>,
) {
  await withRestoredWorkerDatabase(
    original.databaseUrl,
    async (databaseUrl) => {
      const copy = await pilotWork(
        databaseUrl,
        {},
        {
          workspaceId: original.workspaceId,
          userId: original.userId,
          files: new Map(
            [...original.files].map(([key, bytes]) => [
              key,
              Uint8Array.from(bytes),
            ]),
          ),
        },
      );
      try {
        await run(copy);
      } finally {
        await copy.stop();
      }
    },
  );
}

async function pilotWork(
  databaseUrl: string,
  {
    beforeRead,
    beforeWrite,
    publish = publishRegisteredPackages,
  }: StorageHooks,
  restored?: {
    workspaceId: string;
    userId: string;
    files: Map<string, Uint8Array>;
  },
) {
  const redisUrl = process.env.TEST_REDIS_URL;
  if (!redisUrl) throw new Error('TEST_REDIS_URL required');
  const pool = createDatabasePool(databaseUrl);
  const db = createDatabase(pool);
  const logger = createLogger(
    {
      service: 'api',
      environment: 'test',
      release: 'bfl-release',
      level: 'error',
    },
    { write: () => {} },
  );
  const reads: string[] = [];
  const files = restored?.files ?? new Map<string, Uint8Array>();
  const storage: SourceStorage = {
    exists: (key) => Promise.resolve(files.has(key)),
    get: (key) => {
      reads.push(key);
      const bytes = beforeRead?.(key) ?? files.get(key);
      if (!bytes) throw new Error('MISSING_OBJECT');
      return Promise.resolve(bytes);
    },
    put: async (key, bytes) => {
      await beforeWrite?.(key);
      files.set(key, bytes);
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
            markdown: 'Контрольный источник.',
            processorVersion: 'fixture',
          }),
        eraseAttempt: () => Promise.resolve(),
      },
    },
  });
  let jobs: Awaited<ReturnType<typeof startJobWorker>> | undefined;
  async function stop() {
    setSystemTime();
    await jobs?.stop();
    await worker.stop();
    await api.stop();
    await db.$disconnect();
    await pool.end();
  }
  try {
    if (!restored) await publish(db);
    await api.ready();
    const workspaceId = restored?.workspaceId ?? crypto.randomUUID();
    const userId = restored?.userId ?? crypto.randomUUID();
    if (!restored) {
      await db.anykoWorkspace.create({
        data: { id: workspaceId, name: 'Проверка выпуска БФЛ' },
      });
      await db.user.create({
        data: {
          id: userId,
          name: 'Fixture',
          email: 'release@example.test',
          emailVerified: true,
        },
      });
      await db.membership.create({
        data: { userId, workspaceId, role: 'owner' },
      });
    }
    const scope = memberScope(workspaceId, userId);
    const openWork = (workId: string) => {
      const url = `http://localhost/api/v1/workspaces/${workspaceId}/works/${workId}`;
      const app = fixtureWorkApp(api, logger, workspaceId, userId);
      const restricted = fixtureWorkApp(api, logger, workspaceId, userId, [
        'works.generate',
      ]);
      return {
        ...workClient(app, url, api.workHttp.origin),
        restricted: workClient(restricted, url, api.workHttp.origin),
      };
    };
    return {
      databaseUrl,
      workspaceId,
      userId,
      db,
      files,
      reads,
      openWork,
      createWork: async (packageVersion = 'bfl-bankruptcy-v16') =>
        openWork(
          await api.workHttp.intake.createWork(scope, {
            packageVersion,
            title: 'Проверка выпуска БФЛ',
          }),
        ),
      startWorker: async () => {
        await worker.ready();
        jobs = await startJobWorker(worker.jobs, {
          prefix: `bfl-release-${crypto.randomUUID()}`,
        });
      },
      stopWorker: async () => {
        await jobs?.stop();
        jobs = undefined;
      },
      reconcile: () => worker.jobs.reconcile(),
      recoverOffline: worker.recoverOffline,
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
