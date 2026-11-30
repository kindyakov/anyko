import { sourceFormatFromKey } from '../modules/documents';

type RecoveryPorts = {
  prepareRuns: (offlineOcr: (key: string) => boolean) => Promise<{
    deliveries: number;
    held: { workspaceId: string; runId: string; kind: string }[];
  }>;
  recoverWork: (workspaceId: string, id: string) => Promise<unknown>;
  withDocumentDeletion: (
    workspaceId: string,
    id: string,
    apply: (deletion: {
      workIds: string[];
      cancel: (workId: string) => Promise<unknown>;
      request: () => Promise<unknown>;
    }) => Promise<void>,
  ) => Promise<unknown>;
  pending: () => Promise<number>;
  cleanupWorks: () => Promise<void>;
  deleteDocuments: () => Promise<void>;
  holdUploadGroups: () => Promise<
    { workspaceId: string; workId: string; groupId: string }[]
  >;
};

export type DeletionRecord = [number, 'work' | 'document', string, string];

export function recoverOffline(ports: RecoveryPorts) {
  return async (records: DeletionRecord[]) => {
    // The operator has fenced runtime writers, including dispatcher and consumer.
    const result = await ports.prepareRuns((key) => {
      const format = sourceFormatFromKey(key);
      return format === 'pdf' || format === 'docx';
    });
    for (const [, kind, workspaceId, id] of records) {
      if (kind === 'work') await ports.recoverWork(workspaceId, id);
      else
        await ports.withDocumentDeletion(workspaceId, id, async (deletion) => {
          // A restored generation for an erased input is no longer eligible.
          for (const workId of deletion.workIds) await deletion.cancel(workId);
          await deletion.request();
        });
    }
    let remaining = await ports.pending();
    while (remaining) {
      await ports.cleanupWorks();
      await ports.deleteDocuments();
      await ports.cleanupWorks();
      const next = await ports.pending();
      if (next >= remaining) throw new Error('RESTORE_ERASURE_PENDING');
      remaining = next;
    }
    // A group pending in the snapshot could have started a paid analysis later.
    const heldUploadGroups = await ports.holdUploadGroups();
    return { ...result, heldUploadGroups };
  };
}
