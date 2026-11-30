import { z } from 'zod';

import { provisionProductionAccess } from '@anyko/backend/access';
import {
  createDatabase,
  createDatabasePool,
  createLockPool,
  createResourceLocks,
} from '@anyko/database';

const origin = z.url({ protocol: /^https$/ });
const config = z
  .object({
    DATABASE_URL: z.url(),
    AUTH_SECRET: z.string().min(32),
    APP_ORIGIN: origin,
    ANYKO_BOOTSTRAP_EMAIL: z.email(),
    ANYKO_BOOTSTRAP_PASSWORD: z.string().min(12).max(128),
  })
  .safeParse(process.env);

if (!config.success) {
  console.error('INVALID_PRODUCTION_BOOTSTRAP_CONFIG');
  process.exitCode = 1;
} else {
  const c = config.data;
  const pool = createDatabasePool(c.DATABASE_URL);
  const lockPool = createLockPool(c.DATABASE_URL);
  const db = createDatabase(pool);
  try {
    await createResourceLocks(lockPool).run('anyko:production-bootstrap', () =>
      provisionProductionAccess({
        db,
        secret: c.AUTH_SECRET,
        baseURL: c.APP_ORIGIN,
        origin: c.APP_ORIGIN,
        email: c.ANYKO_BOOTSTRAP_EMAIL,
        password: c.ANYKO_BOOTSTRAP_PASSWORD,
      }),
    );
    console.info('Production workspace and owner are ready');
  } catch {
    console.error('PRODUCTION_BOOTSTRAP_FAILED');
    process.exitCode = 1;
  } finally {
    await db.$disconnect();
    await pool.end();
    await lockPool.end();
  }
}
