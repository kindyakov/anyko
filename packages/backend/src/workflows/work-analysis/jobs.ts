import { z } from 'zod';

import type { ExecutionScope } from '../../modules/processing';
import { defineJob, type RunPolicy } from '../../platform/jobs';

export function workAnalysisJob(
  execute: (
    scope: ExecutionScope,
    signal: AbortSignal,
    connection: RunPolicy['connection'],
    deadline?: number,
  ) => Promise<void>,
) {
  const connection = 'required';
  return defineJob({
    kind: 'run',
    connection,
    maxRunAttempts: null,
    redeliverQueued: true,
    name: 'work.analysis',
    version: 1,
    queue: 'llm',
    payload: z.object({}).strict(),
    timeoutMs: 1_500_000,
    retry: { attempts: 1, backoffMs: 0 },
    handler: (scope, _payload, signal, deadline) =>
      execute(scope, signal, connection, deadline),
  });
}
