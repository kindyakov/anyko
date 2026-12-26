import { expect } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createDatabasePool } from '@anyko/database';
import type { Logger } from '@anyko/logger';

import type { DocumentAgents } from '../../../../packages/backend/src/modules/agents';
import {
  brandFileId,
  brandGenerationId,
  type DocumentId,
} from '../../../../packages/backend/src/platform/ids';
import {
  type ApiBackend,
  createBackend,
} from '../../../../packages/backend/src/runtime';
import { memberScope } from '../../../../packages/backend/tests/support/scope';

import { integrationConfig } from './composition';

const digest = (bytes: Uint8Array) =>
  new Bun.CryptoHasher('sha256').update(bytes).digest('hex');

export async function verifyRestoredCopy({
  api,
  scope,
  workId,
  blobs,
  databaseUrl,
  redisUrl,
  logger,
  agents,
  original,
}: {
  api: ApiBackend;
  scope: ReturnType<typeof memberScope>;
  workId: Awaited<ReturnType<ApiBackend['workHttp']['intake']['createWork']>>;
  blobs: Map<string, Uint8Array>;
  databaseUrl: string;
  redisUrl: string;
  logger: Logger;
  agents: DocumentAgents;
  original: { id: DocumentId; checksum: string };
}) {
  const beforeCopy = await api.workHttp.views.get(scope, workId);
  const history = await api.workHttp.chat.list(scope, {
    workId,
    page: 1,
    pageSize: 15,
  });
  expect(beforeCopy.session).not.toBeNull();
  const checksums = new Map<string, string>();
  for (const release of beforeCopy.generations) {
    for (const file of release.files) {
      const { bytes } = await api.workHttp.generation.downloadResult(scope, {
        workId,
        generationId: brandGenerationId(release.id),
        fileId: brandFileId(file.id),
      });
      checksums.set(`${release.id}/${file.id}`, digest(bytes));
    }
  }
  expect(checksums.size).toBeGreaterThan(0);
  const copiedBlobs = new Map(
    [...blobs].map(([key, bytes]) => [key, Uint8Array.from(bytes)]),
  );
  const controlUrl = new URL(databaseUrl);
  controlUrl.pathname = '/postgres';
  const control = createDatabasePool(controlUrl.href);
  const restoreName = `anyko_test_115_restore_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const restoreUrl = new URL(databaseUrl);
  restoreUrl.pathname = `/${restoreName}`;
  const scratch = await mkdtemp(join(tmpdir(), 'anyko-bfl-copy-'));
  const dump = join(scratch, 'copy.dump');
  const executable = (name: string) =>
    process.env.ANYKO_TEST_PG_BIN
      ? join(process.env.ANYKO_TEST_PG_BIN, name)
      : name;
  const runPg = async (args: string[], connection: URL) => {
    const process = Bun.spawn(args, {
      stdout: 'ignore',
      stderr: 'inherit',
      env: {
        ...globalThis.process.env,
        PGHOST: connection.hostname,
        PGPORT: connection.port,
        PGUSER: decodeURIComponent(connection.username),
        PGPASSWORD: decodeURIComponent(connection.password),
        PGDATABASE: connection.pathname.slice(1),
      },
    });
    if (await process.exited) throw new Error('PostgreSQL copy command failed');
  };
  let created = false;
  try {
    await runPg(
      [executable('pg_dump'), '--format=custom', '--file', dump],
      new URL(databaseUrl),
    );
    await control.query(`CREATE DATABASE "${restoreName}" TEMPLATE template0`);
    created = true;
    await runPg(
      [
        executable('pg_restore'),
        '--no-owner',
        '--no-acl',
        '--dbname',
        restoreName,
        dump,
      ],
      restoreUrl,
    );
    let providerCalls = 0;
    const unavailable = () => {
      providerCalls += 1;
      throw new Error('Provider must not be called when reopening a copy');
    };
    const restoredStorage = {
      exists: (key: string) => Promise.resolve(copiedBlobs.has(key)),
      get: (key: string) => {
        const bytes = copiedBlobs.get(key);
        if (!bytes) throw new Error('Missing copied object');
        return Promise.resolve(bytes);
      },
      put: () => {
        throw new Error('Unexpected write to copy');
      },
      delete: () => {
        throw new Error('Unexpected delete from copy');
      },
    };
    const restored = createBackend(
      integrationConfig({ databaseUrl: restoreUrl.href, redisUrl }),
      {
        logger,
        role: 'api',
        dependencies: {
          storage: restoredStorage,
          agents: new Proxy(agents, {
            get: (_target, key) =>
              key === 'stop' ? () => Promise.resolve() : unavailable,
          }),
          parser: { parseDocument: unavailable, eraseAttempt: unavailable },
        },
      },
    );
    try {
      await restored.ready();
      const reopened = await restored.workHttp.views.get(scope, workId);
      expect(reopened.work).toEqual(beforeCopy.work);
      expect(reopened.session).toEqual(beforeCopy.session);
      expect(reopened.documents).toEqual(beforeCopy.documents);
      expect(
        reopened.documents.find(({ id }) => id === original.id),
      ).toMatchObject({
        filename: 'mixed-text-photo.pdf',
        status: 'succeeded',
      });
      const source = await restored.documentHttp.documents.queries.source(
        scope,
        original.id,
      );
      expect(digest(source.bytes)).toBe(original.checksum);
      expect(
        await restored.workHttp.chat.list(scope, {
          workId,
          page: 1,
          pageSize: 15,
        }),
      ).toEqual(history);
      expect(reopened.generations).toEqual(beforeCopy.generations);
      for (const release of reopened.generations) {
        for (const file of release.files) {
          const { bytes } = await restored.workHttp.generation.downloadResult(
            scope,
            {
              workId,
              generationId: brandGenerationId(release.id),
              fileId: brandFileId(file.id),
            },
          );
          const checksum = checksums.get(`${release.id}/${file.id}`);
          if (!checksum) throw new Error('Missing original checksum');
          expect(digest(bytes)).toBe(checksum);
        }
      }
      expect(providerCalls).toBe(0);
    } finally {
      await restored.stop();
    }
  } finally {
    if (created) await control.query(`DROP DATABASE "${restoreName}"`);
    await control.end();
    await rm(scratch, { recursive: true, force: true });
  }
}
