import { expect, test } from 'bun:test';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

import { useWorkChecklist } from '@/features/work-sources';
import { createQueryClient } from '@/lib/api/query-client';
import { sessionKeys } from '@/lib/api/session';

import {
  installEventSource,
  json,
  networkError,
  serveApi,
} from '../../../../test/api';
import {
  session,
  titled,
  workAddress,
  workId,
  workspaceId,
  workView,
} from '../../../../test/fixtures';

import { useChatProgress, useWorkEvents } from './events';
import { useWorkView } from './use-work-view';

function wrapperFor(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  };
}

// Сервер отдаёт текущий ответ; тест меняет его, как меняется работа на сервере.
function serveWork(initial: Response | typeof networkError) {
  let current = initial;
  const exchanges = serveApi(() => current);
  return {
    exchanges,
    respond(next: Response | typeof networkError) {
      current = next;
    },
  };
}

test('loads the work from its API v1 address in the workspace and subscribes to its events', async () => {
  const sources = installEventSource();
  const server = serveWork(json(200, workView));
  const { result } = renderHook(() => useWorkView({ workspaceId, workId }), {
    wrapper: wrapperFor(createQueryClient()),
  });
  await waitFor(() => {
    expect(result.current.view?.work.title).toBe('Работа клиента');
  });
  await waitFor(() => {
    expect(sources).toHaveLength(1);
  });
  expect(server.exchanges.map((item) => item.url)).toEqual([workAddress]);
  expect(sources[0]?.url).toBe(`${workAddress}/events?after=0`);
  expect(result.current.loadError).toBe('');
  expect(result.current.canRetry).toBe(true);
});

test('a changed event refetches the work, so the screen shows what the server now holds', async () => {
  const sources = installEventSource();
  const server = serveWork(json(200, workView));
  const { result } = renderHook(() => useWorkView({ workspaceId, workId }), {
    wrapper: wrapperFor(createQueryClient()),
  });
  await waitFor(() => {
    expect(sources).toHaveLength(1);
  });
  server.respond(json(200, titled('Новое название')));
  act(() => {
    sources[0]?.emit('changed', { kind: 'facts.changed' });
  });
  await waitFor(() => {
    expect(result.current.view?.work.title).toBe('Новое название');
  });
  expect(server.exchanges.map((item) => item.url)).toEqual([
    workAddress,
    workAddress,
  ]);
});

test('a checklist change refreshes the indicator without reloading the work', async () => {
  const sources = installEventSource();
  const checklistAddress = workAddress + '/checklist-items';
  let checklistStatus = 'missing';
  const exchanges = serveApi(({ url }) =>
    url === checklistAddress
      ? json(200, {
          checklist: [
            {
              key: 'passport',
              documentKind: 'passport',
              label: 'Паспорт',
              applicability: 'usual',
              status: checklistStatus,
              sources: [],
            },
          ],
          canEditChecklist: false,
          indicatorOnly: true,
        })
      : json(200, workView),
  );
  const { result } = renderHook(
    () => {
      useWorkView({ workspaceId, workId });
      return useWorkChecklist(workspaceId, workView);
    },
    { wrapper: wrapperFor(createQueryClient()) },
  );
  await waitFor(() => {
    expect(sources).toHaveLength(1);
    expect(result.current?.checklist[0]?.status).toBe('missing');
  });

  checklistStatus = 'found';
  act(() => {
    sources[0]?.emit('changed', { kind: 'checklist.changed' });
  });
  await waitFor(() => {
    expect(result.current?.checklist[0]?.status).toBe('found');
  });
  expect(exchanges.filter(({ url }) => url === workAddress)).toHaveLength(1);
  expect(exchanges.filter(({ url }) => url === checklistAddress)).toHaveLength(
    2,
  );
});

test('the live state follows the stream: open refetches and reports live, an error reports reconnecting', async () => {
  const sources = installEventSource();
  const server = serveWork(json(200, workView));
  const { result } = renderHook(() => useWorkView({ workspaceId, workId }), {
    wrapper: wrapperFor(createQueryClient()),
  });
  await waitFor(() => {
    expect(sources).toHaveLength(1);
  });
  expect(result.current.live).toBe('connecting');
  act(() => {
    sources[0]?.onopen?.();
  });
  await waitFor(() => {
    expect(result.current.live).toBe('live');
  });
  await waitFor(() => {
    expect(server.exchanges).toHaveLength(2);
  });
  act(() => {
    sources[0]?.onerror?.();
  });
  await waitFor(() => {
    expect(result.current.live).toBe('reconnecting');
  });
  expect(server.exchanges).toHaveLength(2);
  expect(sources).toHaveLength(1);
});

test('the stream closes when the screen leaves the work', async () => {
  const sources = installEventSource();
  serveWork(json(200, workView));
  const { unmount } = renderHook(() => useWorkView({ workspaceId, workId }), {
    wrapper: wrapperFor(createQueryClient()),
  });
  await waitFor(() => {
    expect(sources).toHaveLength(1);
  });
  unmount();
  expect(sources[0]?.closed).toBe(true);
});

test('a missing work reports not found and opens no stream', async () => {
  const sources = installEventSource();
  serveWork(json(404, {}));
  const client = createQueryClient();
  client.setQueryData(sessionKeys.all, session);
  const { result } = renderHook(() => useWorkView({ workspaceId, workId }), {
    wrapper: wrapperFor(client),
  });
  await waitFor(() => {
    expect(result.current.loadError).toBe('Работа не найдена.');
  });
  expect(result.current.view).toBeUndefined();
  expect(sources).toHaveLength(0);
  expect(client.getQueryData(sessionKeys.all)).toEqual(session);
});

test('a malformed work ID is not found without a request or event stream, even on retry', async () => {
  const sources = installEventSource();
  const server = serveWork(json(200, workView));
  const { result } = renderHook(
    () => useWorkView({ workspaceId, workId: 'abc' }),
    {
      wrapper: wrapperFor(createQueryClient()),
    },
  );
  expect(result.current.loadError).toBe('Работа не найдена.');
  expect(result.current.view).toBeUndefined();
  expect(result.current.canRetry).toBe(false);
  await act(async () => {
    await result.current.refetch();
  });
  expect(server.exchanges).toHaveLength(0);
  expect(sources).toHaveLength(0);
});

test('a failed request other than not found reports a retryable load error', async () => {
  installEventSource();
  serveWork(networkError);
  const { result } = renderHook(() => useWorkView({ workspaceId, workId }), {
    wrapper: wrapperFor(createQueryClient()),
  });
  await waitFor(() => {
    expect(result.current.loadError).toBe(
      'Не удалось открыть карточку работы. Повторите попытку.',
    );
  });
});

test('an internal failure shows the failed action and its request ID', async () => {
  installEventSource();
  const requestId = crypto.randomUUID();
  serveWork(
    Response.json(
      { error: { code: 'INTERNAL_ERROR', requestId } },
      {
        status: 500,
        headers: { 'x-request-id': requestId },
      },
    ),
  );
  const { result } = renderHook(() => useWorkView({ workspaceId, workId }), {
    wrapper: wrapperFor(createQueryClient()),
  });
  await waitFor(() => {
    expect(result.current.loadError).toBe(
      `Не удалось открыть карточку работы. Повторите попытку. Код обращения: ${requestId}.`,
    );
  });
});

test('an unauthorized work request expires the session once and shows no load error', async () => {
  const sources = installEventSource();
  serveWork(json(401, {}));
  const client = createQueryClient();
  client.setQueryData(sessionKeys.all, session);
  const { result } = renderHook(() => useWorkView({ workspaceId, workId }), {
    wrapper: wrapperFor(client),
  });
  await waitFor(() => {
    expect(client.getQueryData(sessionKeys.all)).toBeNull();
  });
  expect(result.current.loadError).toBe('');
  expect(result.current.view).toBeUndefined();
  expect(sources).toHaveLength(0);
});

test('erasing sources clears visible chat deltas while keeping the observer subscribed', async () => {
  const sources = installEventSource();
  const { result } = renderHook(
    () => {
      useWorkEvents(workspaceId, workId, '0');
      return useChatProgress(workspaceId, workId);
    },
    { wrapper: wrapperFor(createQueryClient()) },
  );
  await waitFor(() => {
    expect(sources).toHaveLength(1);
  });
  const frame = {
    runId: crypto.randomUUID(),
    attempt: 1,
    sequence: 1,
    reasoning: '',
  };
  act(() => {
    sources[0]?.emit('chat-progress', { ...frame, text: 'erased draft' });
  });
  await waitFor(() => {
    expect(result.current?.[0]?.text).toBe('erased draft');
  });
  act(() => {
    sources[0]?.emit('changed', { kind: 'sources.erased' });
  });
  await waitFor(() => {
    expect(result.current).toEqual([]);
  });
  act(() => {
    sources[0]?.emit('chat-progress', {
      ...frame,
      runId: crypto.randomUUID(),
      text: 'new draft',
    });
  });
  await waitFor(() => {
    expect(result.current?.[0]?.text).toBe('new draft');
  });
});

test('the work disappears from the screen after a remote deletion returns 404', async () => {
  const sources = installEventSource();
  const server = serveWork(json(200, workView));
  const { result } = renderHook(() => useWorkView({ workspaceId, workId }), {
    wrapper: wrapperFor(createQueryClient()),
  });
  await waitFor(() => {
    expect(result.current.view?.work.title).toBe('Работа клиента');
    expect(sources).toHaveLength(1);
  });
  server.respond(json(404, { error: { code: 'NOT_FOUND' } }));
  act(() => {
    sources[0]?.emit('changed', { kind: 'work.deleting' });
  });
  await waitFor(() => {
    expect(result.current.view).toBeUndefined();
    expect(result.current.loadError).toBe('Работа не найдена.');
  });
});

test('source cleanup preserves the open work view until its next GET completes', async () => {
  const sources = installEventSource();
  const pending = Promise.withResolvers<Response>();
  let count = 0;
  serveApi(() => (++count === 1 ? json(200, workView) : pending.promise));
  const { result } = renderHook(() => useWorkView({ workspaceId, workId }), {
    wrapper: wrapperFor(createQueryClient()),
  });
  await waitFor(() => {
    expect(result.current.view?.work.title).toBe('Работа клиента');
  });
  act(() => {
    sources[0]?.emit('changed', { kind: 'sources.deleting' });
  });
  await waitFor(() => {
    expect(count).toBe(2);
  });
  expect(result.current.view?.work.title).toBe('Работа клиента');
  pending.resolve(json(200, titled('Работа обновлена')));
  await waitFor(() => {
    expect(result.current.view?.work.title).toBe('Работа обновлена');
  });
});
