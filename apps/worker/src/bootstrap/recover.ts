import { createBackend, deletionRecords } from '@anyko/backend/runtime';
import { createLogger } from '@anyko/logger';

import { deliverBeforeStartingConsumers } from '../queues/recover-delivery';

import { parseBackendEnv } from './backend-config';
import { parseWorkerConfig } from './config';

const config = parseWorkerConfig(process.env);
const records = deletionRecords.parse(JSON.parse(await Bun.stdin.text()));
const backend = createBackend(
  parseBackendEnv(process.env, {
    redisUrl: config.REDIS_URL,
    shutdownTimeoutMs: config.SHUTDOWN_TIMEOUT_MS,
  }),
  {
    role: 'worker',
    packageCatalog: 'published',
    logger: createLogger(
      {
        service: 'worker',
        environment: config.NODE_ENV,
        release: config.RELEASE,
        level: 'error',
      },
      process.stderr,
    ),
  },
);
try {
  await backend.ready();
  const result = await backend.recoverOffline(records);
  const queued = await deliverBeforeStartingConsumers(backend.jobs);
  console.log(JSON.stringify({ ...result, queued }));
} finally {
  await backend.stop();
}
