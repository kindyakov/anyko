import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';

import { resumeWorkAgentRun, stopWorkAgentRun } from '@anyko/contracts/works';

import { callApi } from '@/lib/api/call';
import {
  createIdempotencyKey,
  useIdempotencyKey,
  withIdempotencyKey,
} from '@/lib/api/idempotency';
import { invalidateLiveQueries } from '@/lib/api/live-query';

type Action =
  { kind: 'stop' } | { kind: 'resume'; revision: number; answer?: string };

export function useAgentOrder(
  workspaceId: string,
  workId: string,
  runId: string,
) {
  const client = useQueryClient();
  const stopKey = useIdempotencyKey();
  const resumeAttempt = useRef<{
    revision: number;
    answer?: string;
    key: ReturnType<typeof createIdempotencyKey>;
  } | null>(null);
  const params = { workspaceId, workId, runId };
  return useMutation({
    mutationFn: async (action: Action) => {
      if (action.kind === 'stop') {
        return withIdempotencyKey(stopKey, (idempotencyKey) =>
          callApi(stopWorkAgentRun, { params, idempotencyKey }),
        );
      }
      const { revision, answer } = action;
      if (
        resumeAttempt.current?.revision !== revision ||
        resumeAttempt.current.answer !== answer
      ) {
        resumeAttempt.current = { ...action, key: createIdempotencyKey() };
      }
      return withIdempotencyKey(resumeAttempt.current.key, (idempotencyKey) =>
        callApi(resumeWorkAgentRun, {
          params,
          body: { revision, ...(answer && { answer }) },
          idempotencyKey,
        }),
      );
    },
    onSettled: () =>
      invalidateLiveQueries(
        client,
        workspaceId,
        ['work-detail', 'chat', 'history', 'runs'],
        workId,
      ),
  });
}
