import type { FieldKey, FieldValue } from '../../profiles/fields';

import type { WorkFacts } from './schemas';

type DraftEvidence = WorkFacts['candidates'][number]['evidence'];
type DraftFieldChange = {
  field: FieldKey;
  before: FieldValue;
  after: FieldValue;
  beforeEvidence: DraftEvidence;
  afterEvidence: DraftEvidence;
  beforeQuestions: number;
  afterQuestions: number;
};

export interface DraftHistory {
  baselineRevision: number | null;
  changes: DraftFieldChange[];
  total: number;
  items: {
    revision: number;
    previousRevision: number;
    createdAt: string;
    actorId: string;
    authorKind: DraftRevisionOrigin['authorKind'];
    restoredFrom: number | null;
    packageVersion: string;
    previousPackageVersion: string | null;
    changes: DraftFieldChange[];
  }[];
}

export interface DraftRevisionOrigin {
  readonly previousRevision: number;
  readonly previousPackageVersion?: string | undefined;
  readonly packageVersion: string;
  readonly authorKind: 'lawyer' | 'agent';
  readonly actorId: string;
  readonly restoredFrom?: number | undefined;
}

type DraftRevision = DraftRevisionOrigin & {
  revision: number;
  createdAt: string;
  before: WorkFacts;
  after: WorkFacts;
};

export interface DraftHistoryRef {
  workspaceId: string;
  workId: string;
  packageVersion: string;
}

export interface DraftRevisionStore {
  record(
    ref: DraftHistoryRef,
    origin: DraftRevisionOrigin,
    before: WorkFacts,
    after: WorkFacts,
  ): Promise<void>;
  comparison(
    ref: DraftHistoryRef,
  ): Promise<{ revision: number; facts: WorkFacts } | null>;
  accept(
    ref: DraftHistoryRef,
    revision: number,
    facts: WorkFacts,
  ): Promise<void>;
  hasHistory(ref: Omit<DraftHistoryRef, 'packageVersion'>): Promise<boolean>;
  list(
    ref: Omit<DraftHistoryRef, 'packageVersion'>,
    page: number,
    pageSize: number,
  ): Promise<{ items: DraftRevision[]; total: number }>;
  find(
    ref: Omit<DraftHistoryRef, 'packageVersion'>,
    revision: number,
  ): Promise<{ facts: WorkFacts; packageVersion: string } | null>;
  recorded(ref: DraftHistoryRef, revision: number): Promise<boolean>;
  rewriteSource(
    ref: Omit<DraftHistoryRef, 'packageVersion'>,
    documentId: string,
    refresh: (facts: WorkFacts, packageVersion: string) => WorkFacts,
  ): Promise<void>;
  purgeSource(
    ref: Omit<DraftHistoryRef, 'packageVersion'>,
    documentId: string,
  ): Promise<void>;
}

export function usesDraftHistory(packageVersion: string) {
  return packageVersion === 'bfl-bankruptcy-v16';
}

export async function keepsDraftHistory(
  store: Pick<DraftRevisionStore, 'hasHistory'>,
  { workspaceId, workId, packageVersion }: DraftHistoryRef,
) {
  return (
    usesDraftHistory(packageVersion) ||
    store.hasHistory({ workspaceId, workId })
  );
}
