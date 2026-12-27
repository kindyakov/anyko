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

async function createIsolatedDatabase(
  validated: string,
  suite: string,
  templateName = 'template0',
) {
  const url = new URL(validated);
  const suffix = crypto.randomUUID().replaceAll('-', '').slice(0, 12);
  const name = `anyko_test_${suite}_${suffix}`;
  url.pathname = '/postgres';
  const control = createDatabasePool(url.href);
  const drop = async () => {
    try {
      await control.query(`DROP DATABASE "${name}"`);
    } finally {
      await control.end();
    }
  };
  try {
    await control.query(`CREATE DATABASE "${name}" TEMPLATE "${templateName}"`);
  } catch (error) {
    await control.end();
    throw error;
  }
  url.pathname = `/${name}`;
  if (templateName === 'template0') {
    try {
      const migration = Bun.spawn([process.execPath, 'run', 'db:migrate'], {
        env: { ...process.env, DATABASE_URL: url.href },
        stdout: 'ignore',
        stderr: 'inherit',
      });
      if (await migration.exited)
        throw new Error(`Could not migrate the isolated ${suite} database`);
    } catch (error) {
      await drop();
      throw error;
    }
  }
  return { name, url: url.href, drop };
}

let template: { base: string; name: string } | undefined;

// Only the integration suite opts in. A direct test run still migrates from scratch.
export async function prepareWorkerTestTemplate(base: string | undefined) {
  const validated = validateLocalTestDatabaseUrl(base);
  const database = await createIsolatedDatabase(validated, 'template');
  template = { base: validated, name: database.name };
  return async () => {
    template = undefined;
    await database.drop();
  };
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
  const validated = validateLocalTestDatabaseUrl(base);
  const database = await createIsolatedDatabase(
    validated,
    suite,
    template?.base === validated ? template.name : undefined,
  );
  try {
    return await run(database.url);
  } finally {
    await database.drop();
  }
}
