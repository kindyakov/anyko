import { z } from 'zod';

import { documentImageLimit } from '../../../platform/document-output';
import {
  analysisDiscrepancySchema,
  analysisMissingFieldSchema,
  analysisProposalFeedbackSchema,
} from '../../../profiles/analysis-discrepancy';
import { candidateSchema } from '../../../profiles/candidate';
import { fieldKeySchema } from '../../../profiles/fields';

const workStepSchema = z.object({
  id: z.uuid(),
  stage: z.enum([
    'parsing',
    'vision',
    'extraction',
    'reconciliation',
    'generation',
  ]),
  documentId: z.uuid().nullable(),
  status: z.enum(['queued', 'running', 'succeeded', 'failed', 'skipped']),
  errorCode: z.string().nullable(),
  visuals: z
    .array(
      z.object({
        path: z.string(),
        description: z.string(),
        imageIndex: z
          .number()
          .int()
          .min(0)
          .max(documentImageLimit - 1)
          .optional(),
      }),
    )
    .default([]),
});
export const workRunSchema = z.object({
  id: z.uuid(),
  documentIds: z
    .array(z.uuid())
    .nullish()
    .transform((ids) => ids ?? []),
  inputRevision: z
    .number()
    .int()
    .nullable()
    .transform((revision) => revision ?? undefined)
    .optional(),
  kind: z.enum(['analysis', 'generation']),
  status: z.enum([
    'queued',
    'running',
    'succeeded',
    'partial',
    'failed',
    'cancelled',
    'stopped',
    'waiting',
  ]),
  errorCode: z.string().nullable(),
  createdAt: z.iso.datetime(),
  steps: z.array(workStepSchema),
});
export type WorkRuns = z.infer<typeof workRunSchema>[];

const analysisCheckpointSchema = z.strictObject({
  fingerprint: z.string().min(1),
  finished: z
    .array(
      z.strictObject({
        key: z.string(),
        summary: z.string().max(2000),
        missingFields: z.array(fieldKeySchema),
      }),
    )
    .max(20),
  receipts: z
    .array(
      z.strictObject({
        id: z.string(),
        status: z.array(z.string()).max(100),
        feedback: z.array(analysisProposalFeedbackSchema).max(40).optional(),
      }),
    )
    .max(500),
  pendingCandidates: z.array(candidateSchema).max(500),
  discrepancies: z.array(analysisDiscrepancySchema).max(100),
  reviewReasons: z.array(analysisMissingFieldSchema).max(100).optional(),
  reviewModelCalls: z.number().int().nonnegative().optional(),
  reviewReads: z.number().int().nonnegative().optional(),
  reviewOutcome: z
    .strictObject({
      summary: z.string().max(2000),
      unreportedFields: z.array(fieldKeySchema),
      errorCode: z.string().optional(),
      limit: z.enum(['model_calls', 'reads']).optional(),
    })
    .optional(),
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
});
export type AnalysisCheckpoint = z.infer<typeof analysisCheckpointSchema>;

export const stepOutputSchema = z
  .object({
    version: z.literal(1),
    sourceDigest: z.string().default(''),
    stageRevision: z.string().min(1).optional(),
    visuals: z
      .array(
        z.object({
          path: z.string(),
          description: z.string().max(12000),
          imageIndex: z
            .number()
            .int()
            .min(0)
            .max(documentImageLimit - 1)
            .optional(),
        }),
      )
      .max(documentImageLimit),
    candidates: z.array(candidateSchema).max(500),
    analysisCheckpoint: analysisCheckpointSchema.optional(),
    draftOperationsCheckpoint: z.json().optional(),
    sourceCoverage: z.json().optional(),
  })
  .strict();
export type StepOutput = z.infer<typeof stepOutputSchema>;
export type CachedWorkStep =
  | { stage: 'vision'; sourceDigest: string }
  | { stage: 'extraction'; sourceDigest: string; stageRevision: string };

export const localSourceRevisionsSchema = z.array(
  z.object({ documentId: z.uuid(), revision: z.number().int().positive() }),
);
export type LocalSourceRevision = z.infer<
  typeof localSourceRevisionsSchema
>[number];

export const sourceRevisionsSchema = z.array(
  z.object({
    documentId: z.uuid(),
    revision: z.number().int().positive().nullable(),
  }),
);
export type RunSourceRevision = z.infer<typeof sourceRevisionsSchema>[number];

export interface WorkRunCommandKey {
  workspaceId: string;
  kind: 'analysis' | 'chat' | 'generation' | 'stop' | 'resume';
  key: string;
}

interface WorkRunCommandReceipt extends WorkRunCommandKey {
  workId: string;
  fingerprint: string;
  runId: string;
}

const agentWaitSchema = z.strictObject({
  question: z.string().trim().min(1).max(4000),
  remaining: z.string().trim().min(1).max(4000),
});
export type AgentWait = z.infer<typeof agentWaitSchema>;

const agentReviewSchema = z.strictObject({
  version: z.number().int().positive(),
  messages: z.array(z.string().trim().min(1).max(6000)),
  previousRevision: z.number().int().nonnegative().optional(),
});

export const agentControlSchema = z.strictObject({
  packageVersion: z.string().min(1),
  wait: agentWaitSchema.optional(),
  review: agentReviewSchema.optional(),
  materialChanges: z
    .strictObject({
      added: z.array(z.uuid()),
      recognitionUpdated: z.array(
        z.strictObject({
          documentId: z.uuid(),
          previousRevision: z.number().int().positive(),
        }),
      ),
    })
    .optional(),
  resume: z
    .strictObject({
      revision: z.number().int().nonnegative(),
      inputRevision: z.number().int().nonnegative().optional(),
      answer: z.string().trim().min(1).max(4000).optional(),
    })
    .optional(),
});
export type AgentControl = z.infer<typeof agentControlSchema>;
export interface AgentRunRef {
  workspaceId: string;
  workId: string;
  runId: string;
}

export interface WorkRunSnapshot {
  id: string;
  attempts: number;
  actorId?: string;
  workspaceId: string;
  workId: string;
  kind: 'analysis' | 'generation' | 'chat';
  inputRevision: number;
  automaticUpload?: boolean;
  agentControl?: AgentControl;
  documentIds: string[];
  localSourceRevisions?: LocalSourceRevision[];
  sourceRevisions?: RunSourceRevision[];
  settingsRevision: number | null;
  generationId: string | null;
  correlationId: string;
}
export interface ClaimedWorkRun {
  snapshot: WorkRunSnapshot;
  attemptToken: string;
}

export interface WorkStepInput {
  stage:
    | 'parsing'
    | 'vision'
    | 'extraction'
    | 'reconciliation'
    | 'generation'
    | 'source-coverage';
  documentId?: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'skipped';
  errorCode?: string;
  usage?: { inputTokens: number | null; outputTokens: number | null };
  output?: StepOutput;
}

export interface WorkRunOutcome {
  status: 'succeeded' | 'partial' | 'failed' | 'cancelled' | 'waiting';
  errorCode?: string;
  agentControl?: AgentControl;
}
export interface WorkProcessingStore {
  commandReceipt(key: WorkRunCommandKey): Promise<
    | (WorkRunCommandReceipt & {
        runAvailable: boolean;
        generationId: string | null;
      })
    | null
  >;
  rememberCommand(receipt: WorkRunCommandReceipt): Promise<boolean>;
  getAgentRun(ref: AgentRunRef): Promise<{
    id: string;
    status:
      | 'queued'
      | 'running'
      | 'waiting'
      | 'stopped'
      | 'succeeded'
      | 'partial'
      | 'failed'
      | 'cancelled';
    kind: 'work.analysis' | 'work.chat';
    documentIds: string[];
    sourceRevisions: RunSourceRevision[];
    settingsRevision: number | null;
    actorId: string;
    agentControl?: AgentControl;
  } | null>;
  agentRuns(
    workspaceId: string,
    workId: string,
  ): Promise<
    Array<{
      id: string;
      status: 'queued' | 'running' | 'waiting' | 'stopped';
      kind: 'analysis' | 'chat';
      waitingForSources: boolean;
      wait?: AgentWait;
    }>
  >;
  agentClarifications(
    workspaceId: string,
    workId: string,
    runIds: string[],
  ): Promise<Map<string, string[]>>;
  stopAgentRun(ref: AgentRunRef, agentControl: AgentControl): Promise<boolean>;
  reviewAgentRun(
    ref: AgentRunRef,
    agentControl: AgentControl,
  ): Promise<boolean>;
  resumeAgentRun(
    ref: AgentRunRef,
    agentControl: AgentControl,
  ): Promise<boolean>;
  analyzedSources(
    workspaceId: string,
    workId: string,
  ): Promise<RunSourceRevision[]>;
  waitingAnalyses(): Promise<
    Pick<
      WorkRunSnapshot,
      'id' | 'workspaceId' | 'workId' | 'documentIds' | 'sourceRevisions'
    >[]
  >;
  releaseAnalysis(
    workspaceId: string,
    runId: string,
    sourceRevisions: RunSourceRevision[],
  ): Promise<boolean>;
  start(
    input: Omit<WorkRunSnapshot, 'attempts'> & {
      actorId: string;
      waitForSources?: boolean;
      modelSnapshot: { vision: string; extraction: string };
    },
  ): Promise<void>;
  claim: (
    workspaceId: string,
    runId: string,
    attemptToken: string,
    leaseUntil: Date,
  ) => Promise<ClaimedWorkRun | null>;
  active(workspaceId: string, workId: string, kind?: 'chat'): Promise<boolean>;
  activeChatId(workspaceId: string, workId: string): Promise<string | null>;
  valid(run: ClaimedWorkRun): Promise<boolean>;
  fence(run: ClaimedWorkRun): Promise<void>;
  finish(run: ClaimedWorkRun, outcome: WorkRunOutcome): Promise<boolean>;
  step(run: ClaimedWorkRun, input: WorkStepInput): Promise<void>;
  analysisCheckpoint(run: WorkRunSnapshot): Promise<StepOutput | null>;
  cached(
    run: WorkRunSnapshot,
    documentId: string,
    key: CachedWorkStep,
  ): Promise<StepOutput | null>;
  sourceVisuals(
    workspaceId: string,
    workId: string,
    documentId: string,
    sourceDigest: string,
  ): Promise<StepOutput['visuals']>;
  sourceCoverage(
    workspaceId: string,
    workId: string,
    runId?: string,
  ): Promise<NonNullable<StepOutput['sourceCoverage']>[]>;
  list(workspaceId: string, workId: string): Promise<WorkRuns>;
  cancel: (workspaceId: string, workId: string) => Promise<void>;
  erase: (workspaceId: string, workId: string) => Promise<void>;
  thread: (
    workspaceId: string,
    workId: string,
    threadId: string,
  ) => Promise<void>;
  threads: (workspaceId: string, workId: string) => Promise<string[]>;
  eraseThreads: (workspaceId: string, workId: string) => Promise<void>;
}
