'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import {
  getWorkPackageComparison,
  type PackageComparison,
  upgradeWorkPackage,
} from '@anyko/contracts/works';

import { invalidateWork } from '@/features/works';
import { callApi } from '@/lib/api/call';
import { useWorkspaceId } from '@/lib/api/workspace';

export function usePackageUpgrade(workId: string, targetVersion: string) {
  const workspaceId = useWorkspaceId();
  const client = useQueryClient();
  const params = { workspaceId, workId };
  const comparison = useQuery({
    queryKey: ['package-comparison', workspaceId, workId, targetVersion],
    queryFn: ({ signal }) =>
      callApi(getWorkPackageComparison, {
        params,
        query: { targetVersion },
        signal,
      }),
    staleTime: Infinity,
    gcTime: 0,
    enabled: Boolean(targetVersion),
  });
  const upgrade = useMutation({
    mutationFn: ({ revision, comparison, toVersion }: PackageComparison) =>
      callApi(upgradeWorkPackage, {
        params,
        body: { revision, comparison, targetVersion: toVersion },
      }),
    onSuccess: () => invalidateWork(client, workspaceId, workId),
  });
  return {
    comparison,
    upgrade,
    refresh: async () => {
      upgrade.reset();
      await Promise.all([
        invalidateWork(client, workspaceId, workId),
        comparison.refetch(),
      ]);
    },
  };
}
