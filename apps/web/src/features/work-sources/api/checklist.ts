import { useQuery } from '@tanstack/react-query';

import { getWorkChecklist, type WorkView } from '@anyko/contracts/works';

import { callApi } from '@/lib/api/call';
import { liveQuery } from '@/lib/api/live-query';

export const workChecklistKey = (workspaceId: string, workId: string) =>
  ['work-checklist', workspaceId, workId] as const;

export function useWorkChecklist(workspaceId: string, view: WorkView) {
  const workId = view.work.id;
  const lastAnalysis = view.runs.find(
    ({ kind, status }) =>
      kind === 'analysis' && status !== 'queued' && status !== 'running',
  );
  const query = useQuery({
    queryKey: [
      ...workChecklistKey(workspaceId, workId),
      view.work.inputRevision,
      view.session?.revision ?? null,
      lastAnalysis?.id ?? null,
      view.documents.map(({ id, processingRevision }) => [
        id,
        processingRevision,
      ]),
    ],
    enabled: !view.cleanupPending,
    meta: liveQuery(workspaceId, 'checklist', workId),
    retry: false,
    staleTime: 0,
    queryFn: ({ signal }) =>
      callApi(getWorkChecklist, { params: { workspaceId, workId }, signal }),
  });
  return view.cleanupPending || query.isError ? undefined : query.data;
}
