import { z } from 'zod';

import { provisionLocalAccess } from '@anyko/backend/access';
import { createDatabase, createDatabasePool } from '@anyko/database';

const schema = z.object({
  DATABASE_URL: z.url(),
  AUTH_SECRET: z.string().min(32),
  AUTH_BASE_URL: z.url(),
  APP_ORIGIN: z.url(),
  LOCAL_USER_EMAIL: z.email(),
  LOCAL_USER_PASSWORD: z.string().min(8),
});

function allowsWindowsDemo(config: z.infer<typeof schema>): boolean {
  if (
    process.platform !== 'win32' ||
    !process.argv.includes('--windows-local-demo') ||
    config.LOCAL_USER_EMAIL !== 'demo@anyko.local' ||
    config.LOCAL_USER_PASSWORD !== '12345678' ||
    config.AUTH_BASE_URL !== config.APP_ORIGIN
  ) {
    return false;
  }
  const origin = URL.parse(config.APP_ORIGIN);
  const database = URL.parse(config.DATABASE_URL);
  return (
    origin?.protocol === 'http:' &&
    origin.hostname === '127.0.0.1' &&
    origin.origin === config.APP_ORIGIN &&
    database?.protocol === 'postgresql:' &&
    database.hostname === '127.0.0.1' &&
    database.search === ''
  );
}

const config = schema
  .refine(
    (value) =>
      value.LOCAL_USER_PASSWORD.length >= 12 || allowsWindowsDemo(value),
  )
  .safeParse(process.env);
if (!config.success) {
  console.error('Local provisioning configuration is incomplete');
  process.exitCode = 1;
} else {
  // One-shot operator process: it owns its pool and closes it.
  const pool = createDatabasePool(config.data.DATABASE_URL);
  const db = createDatabase(pool);
  try {
    const c = config.data;
    await provisionLocalAccess({
      db,
      secret: c.AUTH_SECRET,
      baseURL: c.AUTH_BASE_URL,
      origin: c.APP_ORIGIN,
      email: c.LOCAL_USER_EMAIL,
      password: c.LOCAL_USER_PASSWORD,
    });
    console.info(
      'Local user and workspace are ready. Credentials remain in the ignored root .env.',
    );
  } catch {
    console.error('LOCAL_PROVISIONING_FAILED');
    process.exitCode = 1;
  } finally {
    await db.$disconnect();
    await pool.end();
  }
}
