import { useQuery } from '@tanstack/react-query';

import { getWorkDocumentDeletionImpact } from '@anyko/contracts/works';

import { callApi } from '@/lib/api/call';

export function useRemovalImpact(
  workspaceId: string,
  workId: string,
  documentId: string,
  revision: number,
) {
  return useQuery({
    queryKey: [
      'works',
      workspaceId,
      workId,
      'source-removal-impact',
      documentId,
      revision,
    ],
    queryFn: ({ signal }) =>
      callApi(getWorkDocumentDeletionImpact, {
        params: { workspaceId, workId, documentId },
        signal,
      }),
    gcTime: 0,
  });
}
