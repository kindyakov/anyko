import { useQuery } from '@tanstack/react-query';

import { getWorkChecklist, type WorkView } from '@anyko/contracts/works';

import { callApi } from '@/lib/api/call';

export const workChecklistKey = (workspaceId: string, workId: string) =>
  ['work-checklist', workspaceId, workId] as const;

export function useWorkChecklist(workspaceId: string, view: WorkView) {
  const workId = view.work.id;
  const query = useQuery({
    queryKey: [
      ...workChecklistKey(workspaceId, workId),
      view.documents.map(({ id, processingRevision }) => [
        id,
        processingRevision,
      ]),
    ],
    enabled: !view.cleanupPending,
    retry: false,
    staleTime: 0,
    queryFn: ({ signal }) =>
      callApi(getWorkChecklist, { params: { workspaceId, workId }, signal }),
  });
  return view.cleanupPending || query.isError ? undefined : query.data;
}
