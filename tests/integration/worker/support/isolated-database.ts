import { createDatabasePool } from '@anyko/database';

export function validateLocalTestDatabaseUrl(
  value: string | undefined,
): string {
  const url = URL.parse(value ?? '');
  if (
    !url ||
    !['postgresql:', 'postgres:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    !/^\/anyko_test(?:_[a-z0-9_]+)?$/.test(url.pathname) ||
    ['host', 'hostaddr', 'database', 'dbname'].some((key) =>
      url.searchParams.has(key),
    )
  )
    throw new Error(
      'Set TEST_DATABASE_URL to a local PostgreSQL anyko_test database.',
    );
  return url.href;
}

export async function withWorkerTestDatabase<T>(
  base: string | undefined,
  suite:
    | 'bfl_acceptance'
    | 'bfl_agent_draft'
    | 'bfl_preview_date'
    | 'bfl_release'
    | 'bfl_stepwise'
    | 'checklist_isolation'
    | 'draft_recovery'
    | 'second_profile',
  run: (url: string) => Promise<T>,
): Promise<T> {
  const url = new URL(validateLocalTestDatabaseUrl(base));
  const suffix = crypto.randomUUID().replaceAll('-', '').slice(0, 12);
  const name = `anyko_test_${suite}_${suffix}`;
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
      await control.query(`DROP DATABASE "${name}"`);
    }
  } finally {
    await control.end();
  }
}
