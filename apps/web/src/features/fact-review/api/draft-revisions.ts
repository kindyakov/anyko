import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';

import {
  confirmWork,
  draftRevisionPageSize,
  listDraftRevisions,
  resolveDraftQuestion,
  restoreDraftRevision,
  type WorkView,
} from '@anyko/contracts/works';

import { invalidateWork } from '@/features/works';
import { callApi } from '@/lib/api/call';
import { useWorkspaceId } from '@/lib/api/workspace';

const prefix = (workspaceId: string, workId: string) =>
  ['draft-revisions', workspaceId, workId] as const;

function draftHistoryOptions(
  workspaceId: string,
  view: WorkView,
  page: number,
) {
  const workId = view.work.id;
  return queryOptions({
    queryKey: [...prefix(workspaceId, workId), view.cursor, page],
    queryFn: ({ signal }) =>
      callApi(listDraftRevisions, {
        params: { workspaceId, workId },
        query: { page, pageSize: draftRevisionPageSize },
        signal,
      }),
    gcTime: 0,
    enabled: !view.cleanupPending,
  });
}

export function useDraftHistory(view: WorkView, page: number) {
  return useQuery(draftHistoryOptions(useWorkspaceId(), view, page));
}

type RevisionAction =
  | { kind: 'accept' }
  | { kind: 'restore'; targetRevision: number }
  | { kind: 'question'; questionId: string; action: 'keep' | 'apply' };

export function useDraftAction({ id: workId, revision }: WorkView['work']) {
  const workspaceId = useWorkspaceId();
  const client = useQueryClient();
  const params = { workspaceId, workId };
  return useMutation({
    mutationFn: async (action: RevisionAction) => {
      const body = { revision };
      if (action.kind === 'accept') {
        await callApi(confirmWork, { params, body });
      } else if (action.kind === 'restore') {
        await callApi(restoreDraftRevision, {
          params: { ...params, draftRevisionId: action.targetRevision },
          body,
        });
      } else {
        await callApi(resolveDraftQuestion, {
          params: { ...params, questionId: action.questionId },
          body: { ...body, action: action.action },
        });
      }
    },
    onSettled: async () => {
      await Promise.all([
        invalidateWork(client, workspaceId, workId),
        client.invalidateQueries({ queryKey: prefix(workspaceId, workId) }),
      ]);
    },
  });
}
