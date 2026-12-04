import { createDatabasePool } from '@anyko/database';

export async function withWorkerTestDatabase<T>(
  base: string,
  suite: 'bfl_acceptance' | 'bfl_stepwise' | 'second_profile',
  run: (url: string) => Promise<T>,
): Promise<T> {
  const suffix = crypto.randomUUID().replaceAll('-', '').slice(0, 12);
  const name = `anyko_test_${suite}_${suffix}`;
  const url = new URL(base);
  url.pathname = '/postgres';
  const control = createDatabasePool(url.href);
  try {
    await control.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
    try {
      url.pathname = `/${name}`;
      const migration = Bun.spawn([process.execPath, 'run', 'db:migrate'], {
        env: { ...process.env, DATABASE_URL: url.href },
        stdout: 'ignore',
        stderr: 'inherit',
      });
      if (await migration.exited)
        throw new Error(`Could not migrate the isolated ${suite} database`);
      return await run(url.href);
    } finally {
      await control.query(`DROP DATABASE "${name}" WITH (FORCE)`);
    }
  } finally {
    await control.end();
  }
}
