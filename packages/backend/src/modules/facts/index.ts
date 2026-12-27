export { draftSourceFields } from './domain/draft-sources';
import type { WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';
import type { Tx } from '../../platform/transactions';
import type { FactPolicy } from '../../profiles/fact-policy';
import type {
  FieldDefinition,
  FieldKey,
  FieldValues,
} from '../../profiles/fields';

import type { RunProposals } from './application/project-run-facts';
import type { FactEvidence } from './domain/values';
import type { ObligationEdits } from './obligation-schema';
import type {
  DraftHistory,
  DraftHistoryRef,
  DraftRevisionOrigin,
  DraftRevisionStore,
} from './revisions';
import type { WorkFacts } from './schemas';

export {
  keepsDraftHistory,
  usesDraftHistory,
  type DraftRevisionOrigin,
} from './revisions';

export {
  candidatesForContext,
  selectPackageCandidates,
} from './domain/candidates';
export {
  emptyFacts,
  findFactDiscrepancies,
  markSelectedCandidates,
  refreshFactEvidence,
  type FactEvidence,
} from './domain/values';
export { projectRunFacts } from './application/project-run-facts';
export { factsSchema, type WorkFacts } from './schemas';
export { applyAgentDraftOperation } from './domain/agent-draft-operation';
export type { AgentEvidenceRef } from './agent-draft-input';
export { excludedObligationRows } from './domain/obligation-exclusions';
export { transferDraft } from './domain/transfer-draft';
export {
  filterObligationEvidence,
  obligationError,
  withObligationRows,
} from './domain/obligation-draft';
export {
  balanceEvidenceKey,
  obligationEditsSchema,
  type ObligationEdits,
} from './obligation-schema';

export interface FactsStore {
  revisions?: DraftRevisionStore;
  get(workspaceId: string, workId: string): Promise<WorkFacts>;
  save(workspaceId: string, workId: string, facts: WorkFacts): Promise<void>;
  erase(workspaceId: string, workId: string): Promise<void>;
}

export interface AnalysisFactsRef {
  workspaceId: string;
  workId: string;
}

export type AcceptRunCandidatesInput = AnalysisFactsRef &
  RunProposals & {
    revisionOrigin?: DraftRevisionOrigin;
  };

export interface AcceptedRunCandidates {
  contextAccepted: boolean;
  missingFields: FieldKey[];
  discrepancyFields: FieldKey[];
  proposalOutcomes: {
    candidate: WorkFacts['candidates'][number];
    stage: 'extraction' | 'reconciliation';
    status: 'applied' | 'matched' | 'retained' | 'review' | 'rejected';
  }[];
}

export interface EditValuesInput {
  workId: WorkId;
  values: Partial<FieldValues>;
  fields: readonly FieldDefinition[];
  revisionOrigin?: DraftRevisionOrigin;
  obligations?: {
    edits: ObligationEdits;
    revision: number;
    quotes: ReadonlyMap<string, string>;
  };
}

interface FactsCommands {
  acceptRunCandidates(
    input: AcceptRunCandidatesInput,
  ): Promise<AcceptedRunCandidates>;
  edit(
    scope: WorkspaceScope,
    input: EditValuesInput,
  ): Promise<{ before: FieldValues; after: FieldValues }>;
  confirm(
    scope: WorkspaceScope,
    input: { workId: WorkId; fields: readonly FieldDefinition[] },
  ): Promise<void>;
}
// Запросы внутренние: право или действующий запуск проверяет вызывающий сценарий.
interface FactsQueries {
  forAnalysis(
    input: AnalysisFactsRef,
    fields: readonly FieldDefinition[],
  ): Promise<WorkFacts>;
  get(
    scope: WorkspaceScope,
    workId: WorkId,
    fields: readonly FieldDefinition[],
  ): Promise<WorkFacts>;
}
// Фасад сведений. Правка и подтверждение меняют только сведения; ревизию работы меняет сценарий
// (workflows/work-review), потому что ревизия принадлежит works. Права works.edit проверяет команда.
export interface FactsPorts {
  readonly commands: FactsCommands;
  readonly queries: FactsQueries;
  readonly revisions: {
    read(
      ref: DraftHistoryRef,
      fields: readonly FieldDefinition[],
      policy: FactPolicy | undefined,
      page: number,
      pageSize: number,
      versionFields: (version: string) => readonly FieldDefinition[],
    ): Promise<DraftHistory>;
    hasHistory(ref: Omit<DraftHistoryRef, 'packageVersion'>): Promise<boolean>;
    accept(ref: DraftHistoryRef, revision: number): Promise<void>;
    publishAgent(
      ref: AnalysisFactsRef,
      before: WorkFacts,
      after: WorkFacts,
      origin: DraftRevisionOrigin,
    ): Promise<void>;
    recorded(ref: DraftHistoryRef, revision: number): Promise<boolean>;
    valuesAt(
      ref: DraftHistoryRef,
      revision: number,
    ): Promise<FieldValues | undefined>;
    transfer(
      ref: DraftHistoryRef,
      origin: DraftRevisionOrigin,
      after: WorkFacts,
    ): Promise<void>;
    restore(
      ref: DraftHistoryRef,
      origin: DraftRevisionOrigin & { restoredFrom: number },
      versionFields: (version: string) => readonly FieldDefinition[],
    ): Promise<string | null>;
    resolveQuestion(
      ref: DraftHistoryRef,
      origin: DraftRevisionOrigin,
      input: { questionId: string; action: 'keep' | 'apply' },
      fields: readonly FieldDefinition[],
    ): Promise<boolean>;
  };
  // Внутренний порт обслуживания для удаления производных данных.
  readonly internal: Pick<FactsStore, 'erase'> & {
    detachDraftSource(
      ref: DraftHistoryRef,
      documentId: string,
      packageEvidence: (version: string) => {
        fields: readonly FieldDefinition[];
        policy?: FactPolicy | undefined;
      },
    ): Promise<void>;
    purgeSourceHistory(
      workspaceId: string,
      workId: string,
      documentId: string,
    ): Promise<void>;
    removeSubmittedAttachment(
      workspaceId: string,
      workId: string,
      documentId: string,
      fields: readonly FieldDefinition[],
    ): Promise<void>;
    defaultDocumentDate(
      workspaceId: string,
      workId: string,
      date: string,
    ): Promise<void>;
    removeDocumentEvidence(
      workspaceId: string,
      workId: string,
      documentId: string,
      fields: readonly FieldDefinition[],
      factPolicy?: FactPolicy,
    ): Promise<WorkFacts>;
    refreshEvidence(
      workspaceId: string,
      workId: string,
      documentId: string,
      refresh: (evidence: FactEvidence) => FactEvidence | null,
      fields: readonly FieldDefinition[],
      factPolicy?: FactPolicy,
      invalidateDraftBasis?: boolean,
    ): Promise<WorkFacts>;
  };
}
export interface FactsModule extends FactsPorts {
  in(tx: Tx): FactsPorts;
}
