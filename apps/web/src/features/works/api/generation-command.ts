import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { generateWork } from '@anyko/contracts/works';

import { callApi } from '@/lib/api/call';
import { ApiError } from '@/lib/api/errors';
import {
  createIdempotencyKey,
  withIdempotencyKey,
} from '@/lib/api/idempotency';

import { invalidateWork } from './mutations';
import { isUnsettledWorkCommand } from './work-command-outcome';

// Запуск формирования комплекта на указанной ревизии сведений: сервер отвечает постановкой в очередь.
export function useGenerateWork(workspaceId: string, workId: string) {
  const client = useQueryClient();
  const [key] = useState(() => createIdempotencyKey(isUnsettledWorkCommand));
  return useMutation({
    mutationFn: (body: { revision: number; referenceDate?: string }) =>
      withIdempotencyKey(key, (idempotencyKey) =>
        callApi(generateWork, {
          params: { workspaceId, workId },
          body,
          idempotencyKey,
        }),
      ),
    onSuccess: () => invalidateWork(client, workspaceId, workId),
    onError: (failure) => {
      if (
        failure instanceof ApiError &&
        failure.code === 'FILLING_DATE_CHANGED'
      )
        return invalidateWork(client, workspaceId, workId);
    },
  });
}
