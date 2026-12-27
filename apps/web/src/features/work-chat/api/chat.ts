import {
  infiniteQueryOptions,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';

import {
  createWorkChatMessage,
  listWorkChatMessages,
  type WorkChatEditTarget,
} from '@anyko/contracts/works';

import { callApi } from '@/lib/api/call';
import {
  createIdempotencyKey,
  withIdempotencyKey,
} from '@/lib/api/idempotency';
import { invalidateLiveQueries, liveQuery } from '@/lib/api/live-query';

const chatKey = (workspaceId: string, workId: string) =>
  ['work-chat', workspaceId, workId] as const;

export function chatMessagesQuery(workspaceId: string, workId: string) {
  return infiniteQueryOptions({
    meta: liveQuery(workspaceId, 'chat', workId),
    queryKey: chatKey(workspaceId, workId),
    initialPageParam: 1,
    queryFn: ({ signal, pageParam }) =>
      callApi(listWorkChatMessages, {
        params: { workspaceId, workId },
        query: { page: pageParam },
        signal,
      }),
    getNextPageParam: ({ page, pageSize, total }) =>
      page * pageSize < total ? page + 1 : undefined,
    gcTime: 0,
  });
}

export function useSendChatMessage(workspaceId: string, workId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      userText,
      mode,
      runId,
      editTarget,
      key,
    }: {
      userText: string;
      mode?: 'question' | 'edit';
      runId?: string;
      editTarget?: WorkChatEditTarget;
      key: ReturnType<typeof createIdempotencyKey>;
    }) =>
      withIdempotencyKey(key, (idempotencyKey) =>
        callApi(createWorkChatMessage, {
          params: { workspaceId, workId },
          body: {
            userText,
            ...(mode && { mode }),
            ...(runId && { runId }),
            ...(editTarget && { editTarget }),
          },
          idempotencyKey,
        }),
      ),
    onSettled: (_data, _error, input) =>
      input.runId
        ? invalidateLiveQueries(
            client,
            workspaceId,
            ['work-detail', 'chat', 'history', 'runs'],
            workId,
          )
        : client.invalidateQueries({ queryKey: chatKey(workspaceId, workId) }),
  });
}
