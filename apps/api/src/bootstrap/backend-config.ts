import { z } from 'zod';

const schema = z
  .object({
    ANYKO_RECOVERY_REQUIRED: z.enum(['true', 'false']).optional(),
    DATABASE_URL: z.url(),
    DATABASE_LISTEN_URL: z.url().optional(),
    RECOVERY_INSTALLATION: z.string().optional(),
    RECOVERY_JOURNAL_CAS_ATTEMPTS: z.coerce
      .number()
      .int()
      .min(1)
      .max(10)
      .default(5),
    RECOVERY_JOURNAL_DEADLINE_MS: z.coerce
      .number()
      .int()
      .min(100)
      .max(10000)
      .default(3000),
    RECOVERY_S3_ENDPOINT: z.string().optional(),
    RECOVERY_S3_BUCKET: z.string().optional(),
    RECOVERY_S3_ACCESS_KEY: z.string().optional(),
    RECOVERY_S3_SECRET_KEY: z.string().optional(),
    S3_ENDPOINT: z.url(),
    S3_BUCKET: z.string().min(1),
    S3_ACCESS_KEY: z.string().min(1),
    S3_SECRET_KEY: z.string().min(1),
    LLM_CONFIG_ENCRYPTION_KEY: z.string().regex(/^[a-f\d]{64}$/i),
    AUTH_SECRET: z.string().min(32),
    AUTH_BASE_URL: z.url(),
    APP_ORIGIN: z.url(),
    POCHTA_API_TOKEN: z.string().trim().min(1).optional(),
    POCHTA_USER_KEY: z.string().trim().min(1).optional(),
    POCHTA_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .positive()
      .max(30000)
      .default(5000),
    REDIS_URL: z
      .url()
      .refine((value) => /^rediss?:\/\//.test(value))
      .optional(),
  })
  .refine(
    (value) =>
      value.ANYKO_RECOVERY_REQUIRED !== 'true' || !!value.RECOVERY_INSTALLATION,
    { path: ['RECOVERY_INSTALLATION'] },
  );

/** Maps full-mode environment to the `BackendConfig` sections; values are not echoed. */
export function parseBackendEnv(env: unknown) {
  const parsed = schema.safeParse(env);
  if (!parsed.success)
    throw new Error(
      `INVALID_BACKEND_ENV: ${[...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))].join(', ')}`,
    );
  const value = parsed.data;
  return {
    database: {
      url: value.DATABASE_URL,
      ...(value.DATABASE_LISTEN_URL && {
        listenUrl: value.DATABASE_LISTEN_URL,
      }),
    },
    storage: {
      endpoint: value.S3_ENDPOINT,
      bucket: value.S3_BUCKET,
      accessKeyId: value.S3_ACCESS_KEY,
      secretAccessKey: value.S3_SECRET_KEY,
    },
    ...(value.RECOVERY_INSTALLATION && {
      deletionJournal: {
        installation: value.RECOVERY_INSTALLATION,
        casAttempts: value.RECOVERY_JOURNAL_CAS_ATTEMPTS,
        deadlineMs: value.RECOVERY_JOURNAL_DEADLINE_MS,
        endpoint: value.RECOVERY_S3_ENDPOINT ?? '',
        bucket: value.RECOVERY_S3_BUCKET ?? '',
        accessKeyId: value.RECOVERY_S3_ACCESS_KEY ?? '',
        secretAccessKey: value.RECOVERY_S3_SECRET_KEY ?? '',
      },
    }),
    works: {
      encryptionKey: value.LLM_CONFIG_ENCRYPTION_KEY,
      chatRedisUrl: value.REDIS_URL,
    },
    ...(value.POCHTA_API_TOKEN &&
      value.POCHTA_USER_KEY && {
        postalCode: {
          token: value.POCHTA_API_TOKEN,
          userKey: value.POCHTA_USER_KEY,
          timeoutMs: value.POCHTA_TIMEOUT_MS,
        },
      }),
    auth: {
      secret: value.AUTH_SECRET,
      baseUrl: value.AUTH_BASE_URL,
      origin: value.APP_ORIGIN,
    },
  };
}
