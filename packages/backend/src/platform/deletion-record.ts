export type RecordDeletion = (
  kind: 'document' | 'work',
  workspaceId: string,
  id: string,
) => Promise<void>;
