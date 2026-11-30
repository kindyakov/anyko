import type { Queue } from 'bullmq';

import type { RunJob } from '@anyko/backend/jobs';

export async function sendRunJob(
  queue: Queue,
  definition: RunJob,
  data: unknown,
  id: string,
) {
  await queue.add(definition.name, data, {
    jobId: id,
    attempts: definition.retry.attempts,
    backoff: { type: 'exponential', delay: definition.retry.backoffMs },
    removeOnComplete: 100,
    removeOnFail: 100,
  });
}
