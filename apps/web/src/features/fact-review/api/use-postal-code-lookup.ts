import { useMutation } from '@tanstack/react-query';

import { getWorkPostalCode } from '@anyko/contracts/works';

import { callApi } from '@/lib/api/call';
import { useWorkspaceId } from '@/lib/api/workspace';

export function usePostalCodeLookup(workId: string, revision: number) {
  const workspaceId = useWorkspaceId();
  return useMutation({
    mutationFn: () =>
      callApi(getWorkPostalCode, {
        params: { workId, workspaceId },
        query: { revision },
      }),
  });
}
