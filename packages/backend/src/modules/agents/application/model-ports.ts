import type {
  ModelConnection,
  ModelTraceContext,
  ProviderCallObserver,
} from '@anyko/llm';

import type { AgentPolicy } from '#backend/profiles/agent-policy';
import type {
  AnalysisDiscrepancy,
  AnalysisMissingField,
  AnalysisProposalFeedback,
} from '#backend/profiles/analysis-discrepancy';
import type { AnalysisGoal } from '#backend/profiles/analysis-plan';
import type { FactPolicy } from '#backend/profiles/fact-policy';
import type { FieldDefinition, FieldKey } from '#backend/profiles/field-values';

import type { ChecklistSuggestion } from './analysis/checklist-suggestion';
import type {
  AgentChatMessage,
  AgentChecklistChange,
  AgentChecklistWrite,
  AgentFieldChange,
  AgentFieldWrite,
} from './chat/contracts';
import type { ChatDelta } from './chat/progress';
import type { AgentToolEvent } from './history/contracts';
import type { AgentSessionContext, WorkFacts } from './session/schemas';

interface AgentDocument {
  id: string;
  text: string;
  visuals: { path: string; description: string }[];
}
interface AgentUsage {
  inputTokens: number | null;
  outputTokens: number | null;
}
export interface WorkReadContext extends WorkSourceReader {
  factPolicy: FactPolicy;
  fields: readonly FieldDefinition[];
  facts: WorkFacts;
  currentFacts?(): Promise<WorkFacts>;
  candidates: WorkFacts['candidates'];
}
export interface WorkSourceReader {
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
  documents: { id: string; filename: string; images: string[] }[];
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
export const extractionPromptRevision = 8;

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
    signal: AbortSignal;
  }): Promise<{ description: string; usage: AgentUsage }>;
  extract(input: {
    factPolicy: FactPolicy;
    agentPolicy: AgentPolicy;
    observe?: ProviderCallObserver;
    trace?: ModelTraceContext;
    onRejectedEvidence?(
      rejections: readonly { field: FieldKey; count: number }[],
    ): void;
    fields: readonly FieldDefinition[];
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
    factPolicy: FactPolicy;
    agentPolicy: AgentPolicy;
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
    facts: WorkFacts;
    candidates: WorkFacts['candidates'];
    documents: {
      id: string;
      filename: string;
      digest: string;
      images: string[];
    }[];
    signal: AbortSignal;
    assertCurrent(): Promise<void>;
    readSource(documentId: string, imagePath: string | null): Promise<string>;
  }): Promise<{
    summary: string;
    candidates: WorkFacts['candidates'];
    usage: AgentUsage;
  }>;
  checkChecklist(
    input: WorkSourceReader & {
      agentPolicy: AgentPolicy;
      trace?: ModelTraceContext;
      connection: ModelConnection;
      modelId: string;
      enableReasoning?: boolean;
      requirements: readonly {
        key: string;
        label: string;
        documentKind: string;
        applicability: 'usual' | 'conditional';
      }[];
      documents: {
        id: string;
        filename: string;
        images: string[];
        text: string;
      }[];
      signal: AbortSignal;
    },
  ): Promise<{
    checkedDocumentIds: string[];
    suggestions: ChecklistSuggestion[];
    usage: AgentUsage;
  }>;
  chat(
    input: Omit<WorkReadContext, 'candidates'> & {
      agentPolicy: AgentPolicy;
      observe?: ProviderCallObserver;
      trace?: ModelTraceContext;
      connection: ModelConnection;
      modelId: string;
      enableReasoning?: boolean;
      previousContext: AgentSessionContext | null;
      documents: { id: string; filename: string }[];
      listSourceImages(documentId: string): Promise<string[]>;
      messages: AgentChatMessage[];
      userText: string;
      signal: AbortSignal;
      onDelta?: (delta: ChatDelta) => void;
      appliedFields: AgentFieldChange['field'][];
      checklist?: {
        requirements: readonly { key: string; label: string }[];
        sources: { id: string; filename: string }[];
        applied: AgentChecklistChange[];
        write(
          args: AgentChecklistWrite,
          toolCallId: string,
          signal: AbortSignal,
        ): Promise<AgentChecklistChange | { errorCode: string }>;
      };
      writeField(
        args: AgentFieldWrite,
        toolCallId: string,
        signal: AbortSignal,
      ): Promise<AgentFieldChange | { errorCode: string }>;
    },
  ): Promise<{ answer: string; reasoning?: string; usage: AgentUsage }>;
  eraseThread(threadId: string): Promise<void>;
  stop(): Promise<void>;
}
