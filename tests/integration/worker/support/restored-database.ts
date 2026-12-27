import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createDatabasePool } from '@anyko/database';

import { validateLocalTestDatabaseUrl } from './isolated-database';

export async function withRestoredWorkerDatabase(
  databaseUrl: string,
  run: (restoredUrl: string) => Promise<void>,
) {
  const source = new URL(validateLocalTestDatabaseUrl(databaseUrl));
  const controlUrl = new URL('/postgres', source);
  const control = createDatabasePool(controlUrl.href);
  const name = `anyko_test_restore_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const restored = new URL(`/${name}`, source);
  const scratch = await mkdtemp(join(tmpdir(), 'anyko-bfl-copy-'));
  const dump = join(scratch, 'copy.dump');
  const runPg = async (command: string, args: string[], connection: URL) => {
    const binary = process.env.ANYKO_TEST_PG_BIN
      ? join(process.env.ANYKO_TEST_PG_BIN, command)
      : command;
    const child = Bun.spawn([binary, ...args], {
      stdout: 'ignore',
      stderr: 'inherit',
      env: {
        ...process.env,
        PGHOST: connection.hostname,
        PGPORT: connection.port,
        PGUSER: decodeURIComponent(connection.username),
        PGPASSWORD: decodeURIComponent(connection.password),
        PGDATABASE: connection.pathname.slice(1),
      },
    });
    if (await child.exited) throw new Error(`${command} failed`);
  };
  let created = false;
  try {
    await runPg('pg_dump', ['--format=custom', '--file', dump], source);
    await control.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
    created = true;
    await runPg(
      'pg_restore',
      ['--no-owner', '--no-acl', '--dbname', name, dump],
      restored,
    );
    await run(restored.href);
  } finally {
    try {
      if (created) await control.query(`DROP DATABASE "${name}"`);
    } finally {
      await control.end();
      await rm(dump, { force: true });
      await rmdir(scratch);
    }
  }
}
