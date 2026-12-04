import { expect, mock, spyOn, test } from 'bun:test';
import { rejects } from 'node:assert/strict';

import * as database from '@anyko/database';

import {
  validateLocalTestDatabaseUrl,
  withWorkerTestDatabase,
} from './isolated-database';

test.each([
  'postgresql://localhost/anyko_test',
  'postgres://127.0.0.1:5433/anyko_test_worker',
  'postgresql://[::1]/anyko_test?application_name=worker-tests',
])('accepts a local test database URL %s', (url) => {
  expect(validateLocalTestDatabaseUrl(url)).toBe(url);
});

test('requires a configured test database URL', () => {
  expect(() => validateLocalTestDatabaseUrl(undefined)).toThrow(
    'Set TEST_DATABASE_URL to a local PostgreSQL anyko_test database.',
  );
});

test.each([
  ['malformed URL', 'not a URL'],
  ['other protocol', 'https://localhost/anyko_test'],
  ['remote host', 'postgres://example.invalid/anyko_test'],
  ['wrong database name', 'postgres://localhost/anyko'],
  ['host override', 'postgres://localhost/anyko_test?host=example.invalid'],
  ['hostaddr override', 'postgres://localhost/anyko_test?hostaddr=192.0.2.1'],
  ['database override', 'postgres://localhost/anyko_test?database=anyko'],
  ['dbname override', 'postgres://localhost/anyko_test?dbname=anyko'],
])('rejects %s before creating a connection pool', async (_, url) => {
  const createPool = spyOn(database, 'createDatabasePool').mockImplementation(
    () => {
      throw new Error('Unexpected database pool creation');
    },
  );
  const run = mock(() => Promise.resolve());
  try {
    await rejects(withWorkerTestDatabase(url, 'second_profile', run), {
      message:
        'Set TEST_DATABASE_URL to a local PostgreSQL anyko_test database.',
    });
    expect(createPool).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  } finally {
    createPool.mockRestore();
  }
});
