import type { AgentDraftTarget } from '../../profiles/agent-draft-target';
import type { AgentPolicy } from '../../profiles/agent-policy';
import type {
  AnalysisDiscrepancy,
  AnalysisMissingField,
  AnalysisProposalFeedback,
} from '../../profiles/analysis-discrepancy';
import type { AnalysisGoal } from '../../profiles/analysis-plan';
import type { FieldDefinition, FieldKey } from '../../profiles/fields';

import type { AgentSessionContext, WorkFacts, WorkReadFacts } from './schemas';
export type { FieldDefinition, AgentSessionContext, WorkFacts };
import type {
  ModelConnection,
  ModelTraceContext,
  ProviderCallObserver,
} from '@anyko/llm';

import type { Tx } from '../../platform/transactions';

import type {
  AgentChatMessage,
  AgentFieldChange,
  AgentFieldWrite,
  ChatCitation,
  ChatMode,
  ChatSourceReader,
} from './application/chat';
export { fieldWriteTool } from './application/chat';
export type {
  ChatMode,
  ChatOriginalRead,
  ChatSourceFragment,
  ChatSourceReader,
} from './application/chat';
import type { ChatDelta } from './application/chat-progress';
export {
  chatProgressSchema,
  type ChatDelta,
  type ChatProgress,
  type ChatProgressFeed,
} from './application/chat-progress';
import type { AgentToolEvent } from './application/history';
import type {
  MaterialLocation,
  MaterialType,
  ObservedMaterialFinding,
} from './application/material-findings';
import type { AgentSessionStore } from './application/session';
import type { DraftSourceCoverage } from './application/source-coverage';
export type { DraftSourceCoverage } from './application/source-coverage';
export {
  parseMaterialFindings,
  type MaterialLocation,
  type MaterialType,
  type ObservedMaterialFinding,
} from './application/material-findings';

interface AgentDocument {
  id: string;
  text: string;
  visuals: { path: string; description: string }[];
}
interface AgentUsage {
  inputTokens: number | null;
  outputTokens: number | null;
}
export interface WorkReadContext {
  fields: FieldDefinition[];
  facts: WorkReadFacts;
  currentFacts?(): Promise<WorkReadFacts>;
  candidates: WorkFacts['candidates'];
  assertCurrent(): Promise<void>;
  readSource(documentId: string, imagePath: string | null): Promise<string>;
  traceTool?(event: AgentToolEvent): Promise<void>;
}
export type AnalysisStepInput = WorkReadContext & {
  observe?: ProviderCallObserver;
  trace?: ModelTraceContext;
  connection: ModelConnection;
  modelId: string;
  enableReasoning?: boolean;
  step: AnalysisGoal;
  policy: AgentPolicy;
  sessionId: string;
  previousSummary: string | null;
  completedSteps: readonly { key: string; summary: string }[];
  review?: {
    fields: readonly FieldKey[];
    reasons: readonly AnalysisMissingField[];
    fieldInstructions: readonly {
      fields: readonly string[];
      instructions: string;
    }[];
    remainingFields(): readonly FieldKey[];
    uncoveredFields(): readonly FieldKey[];
    modelCallsUsed(): number;
    startModelCall(): Promise<void>;
    reserveRead(limit: number): Promise<boolean>;
    recordReasons(
      id: string,
      reasons: AnalysisMissingField[],
    ): Promise<string[]>;
  };
  unreadableSources?: readonly { filename: string; errorCode: string }[];
  draftQuestions?: true;
  materialTypes?: readonly MaterialType[];
  documents: {
    id: string;
    filename: string;
    images: string[];
    materialLocations?: readonly MaterialLocation[];
    materialRaster?: boolean;
  }[];
  signal: AbortSignal;
  proposeFacts(
    id: string,
    proposals: { candidate: WorkFacts['candidates'][number]; index: number }[],
    statuses: string[],
    fields: readonly FieldKey[],
  ): Promise<{ statuses: string[]; feedback: AnalysisProposalFeedback[] }>;
  reportDiscrepancy(
    id: string,
    discrepancy: AnalysisDiscrepancy,
  ): Promise<string>;
};
// Bump when the visual instructions change the context passed to extraction.
export const visionPromptRevision = 4;
export { analysisPolicyRevisionInput } from './infrastructure/analysis-policy';

export interface DocumentAgents {
  reviewFilledFields?: (
    input: WorkReadContext & {
      instructions: string;
      observe?: ProviderCallObserver;
      trace?: ModelTraceContext;
      connection: ModelConnection;
      modelId: string;
      enableReasoning?: boolean;
      documents: { id: string; filename: string; images: string[] }[];
      signal: AbortSignal;
    },
  ) => Promise<{
    checks: {
      field: string;
      status: 'matches' | 'mismatch' | 'unverified';
      explanation?: string;
      evidence?: {
        documentId: string;
        imagePath: string | null;
        quote: string;
      }[];
    }[];
    usage: AgentUsage;
  }>;
  runAnalysisStep?: (input: AnalysisStepInput) => Promise<{
    summary: string;
    usage: AgentUsage;
    reviewLimit?: 'model_calls' | 'reads';
    materialFindings?: unknown;
  }>;
  ready(): Promise<void>;
  describe(input: {
    observe?: ProviderCallObserver;
    trace?: ModelTraceContext;
    connection: ModelConnection;
    modelId: string;
    disableReasoning?: boolean;
    resource: string;
    threadId: string;
    assertCurrent?(): Promise<void>;
    bytes: Uint8Array;
    mediaType: string;
    purpose?: 'transcription';
    question?: string;
    signal: AbortSignal;
  }): Promise<{ description: string; usage: AgentUsage }>;
  extract(input: {
    observe?: ProviderCallObserver;
    trace?: ModelTraceContext;
    onRejectedEvidence?(
      rejections: readonly { field: FieldKey; count: number }[],
    ): void;
    fields: FieldDefinition[];
    policy: AgentPolicy;
    connection: ModelConnection;
    modelId: string;
    enableReasoning?: boolean;
    resource: string;
    threadId: string;
    assertCurrent?(): Promise<void>;
    document: AgentDocument;
    signal: AbortSignal;
  }): Promise<{ candidates: WorkFacts['candidates']; usage: AgentUsage }>;
  reconcile(input: {
    observe?: ProviderCallObserver;
    trace?: ModelTraceContext;
    traceTool?(event: AgentToolEvent): Promise<void>;
    connection: ModelConnection;
    modelId: string;
    enableReasoning?: boolean;
    resource: string;
    threadId: string;
    sessionId: string;
    workRevision: number;
    previousContext: AgentSessionContext | null;
    fields: FieldDefinition[];
    policy: AgentPolicy;
    facts: WorkFacts;
    candidates: WorkFacts['candidates'];
    materialTypes?: readonly MaterialType[];
    documents: {
      id: string;
      filename: string;
      digest: string;
      images: string[];
      materialLocations?: readonly MaterialLocation[];
      materialRaster?: boolean;
    }[];
    signal: AbortSignal;
    assertCurrent(): Promise<void>;
    readSource(documentId: string, imagePath: string | null): Promise<string>;
  }): Promise<{
    summary: string;
    candidates: WorkFacts['candidates'];
    usage: AgentUsage;
    materialFindings?: unknown;
  }>;
  chat(
    input: Omit<WorkReadContext, 'candidates'> & {
      observe?: ProviderCallObserver;
      trace?: ModelTraceContext;
      connection: ModelConnection;
      modelId: string;
      enableReasoning?: boolean;
      previousContext: AgentSessionContext | null;
      documents: { id: string; filename: string; revision?: number }[];
      listSourceImages(documentId: string): Promise<string[]>;
      messages: AgentChatMessage[];
      userText: string;
      mode: ChatMode;
      sourceReader?: ChatSourceReader;
      policy: AgentPolicy;
      signal: AbortSignal;
      onDelta?: (delta: ChatDelta) => void;
      appliedFields: AgentFieldChange['field'][];
      draftOperations?: {
        mode: 'fill' | 'edit';
        sourceCoverage?: DraftSourceCoverage;
        materialChanges?: {
          added: readonly string[];
          recognitionUpdated: readonly {
            documentId: string;
            previousRevision: number;
          }[];
        };
        readExcludedObligations?: (field: 'debts' | 'businessDebts') => Promise<
          readonly {
            id: string;
            cells: Record<string, string | null>;
            reason: string;
          }[]
        >;
        target?: AgentDraftTarget;
        continuation?: { question: string; remaining: string; answer: string };
        review?: {
          messages: readonly string[];
          changes: readonly {
            field: string;
            before: unknown;
            after: unknown;
          }[];
          previousProposals?: readonly { field: string; value: unknown }[];
        };
        accept(
          calls: readonly { toolCallId: string; input: string }[],
        ): Promise<void>;
        recovered?: readonly {
          toolCallId: string;
          input: unknown;
          outcome: {
            position: number;
            status: 'applied' | 'rejected' | 'unchanged';
            fields?: string[] | undefined;
            field?: string | undefined;
            errorCode?: string | undefined;
            proposalRejection?: string | undefined;
            createdRows?: Record<string, string> | undefined;
          };
        }[];
        rows: Readonly<Record<string, readonly string[]>>;
        unreadable?: readonly string[];
        materialTypes?: readonly MaterialType[];
        foundMaterial?(report: ObservedMaterialFinding): void;
        outcome(toolCallId: string):
          | {
              status: 'applied' | 'rejected' | 'unchanged';
              errorCode?: string | undefined;
              field?: string | undefined;
              rowId?: string | undefined;
              proposalRejection?: string | undefined;
              createdRows?: Record<string, string> | undefined;
            }
          | undefined;
      };
      manualFields?: readonly FieldKey[];
      writeField(
        args: AgentFieldWrite,
        toolCallId: string,
        signal: AbortSignal,
      ): Promise<AgentFieldChange | { errorCode: string }>;
    },
  ): Promise<{
    answer: string;
    reasoning?: string;
    citations?: ChatCitation[];
    wait?: { question: string; remaining: string };
    usage: AgentUsage;
  }>;
  eraseThread(threadId: string): Promise<void>;
  stop(): Promise<void>;
}

// Фасад агентов: сессия работы (контекст и согласование кандидатов) для процессов. Внешние вызовы
// модели (DocumentAgents выше) идут через порт вне UnitOfWork и не входят в фасад транзакции.
export interface AgentsPorts {
  // Внутренние операции сессии: право проверяет процесс, который их вызывает.
  readonly internal: AgentSessionStore;
}
export interface AgentsModule extends AgentsPorts {
  readonly model: DocumentAgents;
  in(tx: Tx): AgentsPorts;
}
