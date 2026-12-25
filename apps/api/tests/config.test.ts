import { expect, test } from 'bun:test';

import { parseBackendEnv } from '../src/bootstrap/backend-config';
import { parseApiConfig } from '../src/bootstrap/config';

test('full Dokploy profile requires the off-host deletion journal', () => {
  const env = {
    DATABASE_URL: 'postgresql://localhost/anyko',
    S3_ENDPOINT: 'http://localhost:9000',
    S3_BUCKET: 'working',
    S3_ACCESS_KEY: 'fixture',
    S3_SECRET_KEY: 'fixture',
    LLM_CONFIG_ENCRYPTION_KEY: 'a'.repeat(64),
    AUTH_SECRET: 'a'.repeat(32),
    AUTH_BASE_URL: 'https://anyko.example.test',
    APP_ORIGIN: 'https://anyko.example.test',
  };
  expect(parseBackendEnv(env)).not.toHaveProperty('deletionJournal');
  expect(() =>
    parseBackendEnv({ ...env, ANYKO_RECOVERY_REQUIRED: 'true' }),
  ).toThrow('RECOVERY_INSTALLATION');
  expect(
    parseBackendEnv({
      ...env,
      RECOVERY_INSTALLATION: 'fixture',
      RECOVERY_JOURNAL_CAS_ATTEMPTS: '2',
      RECOVERY_JOURNAL_DEADLINE_MS: '100',
    }).deletionJournal,
  ).toMatchObject({ casAttempts: 2, deadlineMs: 100 });
  expect(() =>
    parseBackendEnv({ ...env, RECOVERY_JOURNAL_CAS_ATTEMPTS: '11' }),
  ).toThrow('RECOVERY_JOURNAL_CAS_ATTEMPTS');
});
test('rejects invalid env without including values', () => {
  expect(() => parseApiConfig({ API_PORT: 'private-fixture' })).toThrow(
    'API_PORT',
  );
  try {
    parseApiConfig({ API_PORT: 'private-fixture' });
  } catch (error) {
    expect(String(error)).not.toContain('private-fixture');
  }
  expect(parseApiConfig({ API_PORT: '3200' }).API_PORT).toBe(3200);
  expect(() => parseApiConfig({ API_PORT: '' })).toThrow();
});
