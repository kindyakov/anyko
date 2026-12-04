import { Mastra } from '@mastra/core/mastra';
import { Memory } from '@mastra/memory';
import { PostgresStore } from '@mastra/pg';

import type { DatabasePool } from '@anyko/database';
import { createModelGateway } from '@anyko/llm';

import type { DocumentAgents } from '../..';
import { findArbitrationCourt } from '../registries/arbitration-court';
import { findCreditor } from '../registries/creditor-registry';

import { createAnalysisStepAgent } from './agents/analysis-step';
import { createChatAgent } from './agents/chat';
import { createChecklistAgent } from './agents/checklist';
import { createDescribeAgent } from './agents/describe';
import { createExtractAgent } from './agents/extract';
import { createFilledFieldReviewAgent } from './agents/filled-field-review';
import { createReconciliationAgent } from './agents/reconcile';

export function createDocumentAgents(options: {
  /** Shared pool: PostgresStore closes only pools it created itself. */
  pool: DatabasePool;
  timeoutMs?: number;
  minModelContextTokens?: number | undefined;
  analysisMaxModelCalls?: number | undefined;
  analysisMaxReads?: number | undefined;
  analysisReviewMaxReads?: number | undefined;
  chatMaxModelCalls?: number | undefined;
  reconcileMaxModelCalls?: number | undefined;
  reconcileMaxReads?: number | undefined;
  visionMaxOutputTokens?: number | undefined;
  traceDirectory?: string | undefined;
  fetch?: typeof fetch;
  fetchCourtPage?: Parameters<typeof findArbitrationCourt>[2];
  fetchCreditorPage?: Parameters<typeof findCreditor>[2];
}): DocumentAgents {
  const storage = new PostgresStore({
    id: 'anyko-agent-storage',
    pool: options.pool,
    schemaName: 'anyko_agents',
  });
  const memory = new Memory({
    storage,
    options: {
      messageHistory: { maxTokens: 12000 },
      semanticRecall: false,
      generateTitle: false,
      workingMemory: { enabled: false },
      observationalMemory: false,
    },
  });
  const gateway = createModelGateway({
    ...(options.fetch && { fetch: options.fetch }),
    ...(options.traceDirectory && { traceDirectory: options.traceDirectory }),
    ...(options.minModelContextTokens !== undefined && {
      minModelContextTokens: options.minModelContextTokens,
    }),
  });
  // SDK errors may contain request bodies; application logging records safe metadata separately.
  const mastra = new Mastra({ logger: false, storage });
  const streamIdleTimeoutMs = options.timeoutMs ?? 120000;
  const lookupCourt: typeof findArbitrationCourt = (territory, signal) =>
    findArbitrationCourt(territory, signal, options.fetchCourtPage);
  const lookupCreditor: typeof findCreditor = (query, signal) =>
    findCreditor(query, signal, options.fetchCreditorPage);
  return {
    ready: () => storage.init(),
    runAnalysisStep: createAnalysisStepAgent({
      mastra,
      gateway,
      lookupCourt,
      lookupCreditor,
      streamIdleTimeoutMs,
      maxModelCalls: options.analysisMaxModelCalls ?? 32,
      maxReads: options.analysisMaxReads,
      reviewMaxReads: options.analysisReviewMaxReads ?? 64,
    }),
    chat: createChatAgent({
      mastra,
      gateway,
      lookupCourt,
      lookupCreditor,
      timeoutMs: options.timeoutMs ?? 120000,
      maxModelCalls: options.chatMaxModelCalls ?? 8,
    }),
    checkChecklist: createChecklistAgent({
      mastra,
      gateway,
      streamIdleTimeoutMs,
      maxModelCalls: options.reconcileMaxModelCalls ?? 12,
      maxReads: options.reconcileMaxReads,
    }),
    reviewFilledFields: createFilledFieldReviewAgent({
      mastra,
      gateway,
      streamIdleTimeoutMs,
      maxModelCalls: options.reconcileMaxModelCalls ?? 12,
      maxReads: options.analysisReviewMaxReads ?? 64,
    }),
    reconcile: createReconciliationAgent({
      memory,
      mastra,
      gateway,
      lookupCourt,
      lookupCreditor,
      streamIdleTimeoutMs,
      maxModelCalls: options.reconcileMaxModelCalls ?? 12,
      maxReads: options.reconcileMaxReads,
    }),
    describe: createDescribeAgent({
      mastra,
      gateway,
      streamIdleTimeoutMs,
      visionMaxOutputTokens: options.visionMaxOutputTokens,
    }),
    extract: createExtractAgent({
      mastra,
      memory,
      gateway,
      streamIdleTimeoutMs,
    }),
    async eraseThread(threadId) {
      await memory.settled();
      await memory.deleteThread(threadId);
      await memory.settled();
    },
    async stop() {
      await memory.settled();
      await storage.close();
    },
  };
}
