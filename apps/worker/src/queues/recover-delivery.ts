import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

import { type JobRuntime, type WorkerQueue } from '@anyko/backend/jobs';

import { dispatchOutbox } from '../loops/dispatcher';

export async function deliverBeforeStartingConsumers(runtime: JobRuntime) {
  const connection = new Redis(runtime.redisUrl, {
    connectTimeout: 5000,
    commandTimeout: 5000,
    maxRetriesPerRequest: 1,
  });
  const queues = new Map<WorkerQueue, Queue>();
  try {
    if ((await connection.dbsize()) !== 0)
      throw new Error('RESTORE_REQUIRES_EMPTY_REDIS');
    let total = 0;
    for (;;) {
      const delivered = await dispatchOutbox(
        runtime,
        async (name, definition, data, id) => {
          let queue = queues.get(name);
          if (!queue) {
            queue = new Queue(name, { connection });
            queues.set(name, queue);
          }
          await queue.add(definition.name, data, {
            jobId: id,
            attempts: definition.retry.attempts,
            backoff: { type: 'exponential', delay: definition.retry.backoffMs },
            removeOnComplete: 100,
            removeOnFail: 100,
          });
        },
      );
      total += delivered;
      if (!delivered) return total;
    }
  } finally {
    await Promise.all([...queues.values()].map((queue) => queue.close()));
    connection.disconnect();
  }
}
