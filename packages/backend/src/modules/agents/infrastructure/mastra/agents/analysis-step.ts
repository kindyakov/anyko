import { Agent } from '@mastra/core/agent';
import type { Mastra } from '@mastra/core/mastra';
import { z } from 'zod';

import { createModelGateway, LlmError, llmError } from '@anyko/llm';

import type { DocumentAgents } from '#backend/modules/agents/index';
import { isAppError } from '#backend/platform/errors/index';
import {
  instructionSections,
  renderInstruction,
} from '#backend/profiles/instructions';

import type { findArbitrationCourt } from '../../registries/arbitration-court';
import type { findCreditor } from '../../registries/creditor-registry';
import analysisMarkdown from '../instructions/stepwise-analysis.md' with { type: 'text' };
import { createWorkContextBudget } from '../model/context-budget';
import {
  encodeModelFieldValue,
  modelFields,
  modelFieldValueInstructions,
  modelQuoteInstructions,
} from '../model/model-field-value';
import { createAnalysisEvidenceBinder } from '../tools/analysis-evidence';
import { createCourtLookupTool } from '../tools/court-lookup-tool';
import {
  authorisedCreditorQuery,
  createCreditorLookup,
  reviewCreditorCandidates,
} from '../tools/creditor-lookup-tool';
import { createProposeFactsTool } from '../tools/propose-facts';
import { createReviewTools } from '../tools/review-tools';
import { createWorkReadTools } from '../tools/work-read-tools';

const analysisInstruction = instructionSections(analysisMarkdown);

export function createAnalysisStepAgent(options: {
  mastra: Mastra;
  gateway: ReturnType<typeof createModelGateway>;
  lookupCourt: typeof findArbitrationCourt;
  lookupCreditor: typeof findCreditor;
  streamIdleTimeoutMs: number;
  maxModelCalls: number;
  maxReads?: number | undefined;
  reviewMaxReads: number;
}): NonNullable<DocumentAgents['runAnalysisStep']> {
  return async (input) => {
    const { signal, step, factPolicy } = input;
    const trace = options.gateway.trace(
      input.trace,
      input.modelId,
      input.connection,
    );
    try {
      const limits = await options.gateway.contextLimits(
        input.connection,
        input.modelId,
        signal,
      );
      const budget = createWorkContextBudget(limits);
      const available = modelFields(input.fields, factPolicy);
      const review = input.review;
      const writable = new Set(review?.fields ?? step.fields);
      const fields = available.filter(({ key }) => writable.has(key));
      const evidence = createAnalysisEvidenceBinder(input);
      const read = createWorkReadTools({
        ...input,
        pageCharacters: budget.pageCharacters,
        maxReads: review ? options.reviewMaxReads : options.maxReads,
        ...(review && {
          reserveRead: (limit: number) => review.reserveRead(limit),
        }),
        listSourceMetadata: true,
        encodeValue: encodeModelFieldValue,
      });
      const court = createCourtLookupTool({
        ...input,
        fields: step.lookups?.includes('court') ? fields : [],
        lookupCourt: options.lookupCourt,
      });
      const creditor = createCreditorLookup({
        ...input,
        fields: step.lookups?.includes('creditor')
          ? input.fields.filter(({ key }) => step.fields.includes(key))
          : [],
        lookupCreditor: options.lookupCreditor,
        authorisedQuery: (query) => authorisedCreditorQuery(input, query),
      });
      const proposeFacts = createProposeFactsTool(input, {
        fields,
        factPolicy,
        evidence,
        court,
      });
      const {
        recordMissingFields,
        reportDiscrepancy,
        finishReview,
        isComplete,
      } = createReviewTools(input, {
        fields,
        available,
        factPolicy,
        bindEvidence: evidence.bindEvidence,
      });
      const agent = new Agent({
        id: 'stepwise-work-analysis',
        name: 'Агент работы',
        mastra: options.mastra,
        inputProcessors: [budget.processor],
        model: options.gateway.model(
          input.connection,
          {
            id: input.modelId,
            images: false,
            tools: true,
            structuredOutput: false,
            streamIdleTimeoutMs: options.streamIdleTimeoutMs,
          },
          input.observe,
          trace,
        ),
        tools: {
          ...read.tools,
          ...(review
            ? {
                reportDiscrepancy,
                finishReview,
                ...(fields.length && { proposeFacts, recordMissingFields }),
              }
            : { proposeFacts, ...court.tools, ...creditor.tools }),
        },
        instructions: renderInstruction(analysisInstruction('system'), {
          fieldValues: modelFieldValueInstructions,
          quotes: modelQuoteInstructions,
        }),
      });
      let conversation: Parameters<Agent['stream']>[0] = JSON.stringify({
        sessionId: input.sessionId,
        step: { ...step, fields },
        documents: input.documents.map(({ id, filename, images }) => ({
          id,
          filename,
          hasImages: images.length > 0,
        })),
        previousSummary: input.previousSummary,
        completedSteps: input.completedSteps,
        ...(review && {
          review: {
            fields,
            fieldInstructions: review.fieldInstructions,
            recordedReasons: review.reasons,
            unreadableSources: input.unreadableSources ?? [],
          },
        }),
      });
      let summary = '';
      let inputTokens: number | null = null;
      let outputTokens: number | null = null;
      let reviewLimit: 'model_calls' | 'reads' | undefined;
      for (;;) {
        const remaining =
          options.maxModelCalls - (review?.modelCallsUsed() ?? 0);
        if (remaining <= 0) {
          reviewLimit = 'model_calls';
          break;
        }
        const stream: Awaited<ReturnType<Agent['stream']>> = await agent.stream(
          conversation,
          {
            abortSignal: signal,
            maxSteps: remaining,
            prepareStep: async () => {
              await input.assertCurrent();
              await review?.startModelCall();
            },
            providerOptions: options.gateway.reasoningOptions(
              input.connection,
              input.enableReasoning === false ? 'medium' : 'high',
            ),
            modelSettings: {
              maxOutputTokens: budget.maxOutputTokens,
              maxRetries: 1,
            },
          },
        );
        const result = await stream.getFullOutput();
        budget.assertFits();
        if (result.error) throw result.error;
        if (result.finishReason === 'length')
          throw new LlmError('LLM_COMPLETION_LIMIT');
        if (result.totalUsage.inputTokens !== undefined)
          inputTokens = (inputTokens ?? 0) + result.totalUsage.inputTokens;
        if (result.totalUsage.outputTokens !== undefined)
          outputTokens = (outputTokens ?? 0) + result.totalUsage.outputTokens;
        const text = result.text.trim().slice(0, 2000);
        if (text) summary = text;
        if (!review) {
          if (result.finishReason === 'tool-calls')
            throw new LlmError('LLM_STEP_LIMIT');
          if (result.finishReason !== 'stop')
            throw new LlmError('LLM_INVALID_RESPONSE');
          summary = z.string().min(1).parse(summary);
          break;
        }
        if (read.readLimitExceeded()) {
          reviewLimit = 'reads';
          break;
        }
        const fieldsToCover = review.uncoveredFields();
        if (
          fieldsToCover.length === 0 &&
          (isComplete() || result.finishReason === 'stop')
        )
          break;
        if (
          result.finishReason !== 'stop' &&
          result.finishReason !== 'tool-calls'
        )
          throw new LlmError('LLM_INVALID_RESPONSE');
        if (review.modelCallsUsed() >= options.maxModelCalls) {
          reviewLimit = 'model_calls';
          break;
        }
        conversation = [
          ...result.messages.filter(({ role }) => role !== 'system'),
          {
            role: 'user',
            content: JSON.stringify({
              event: 'review.close_rejected',
              fields: fieldsToCover,
              instruction: analysisInstruction('review-retry'),
            }),
          },
        ];
      }
      if (!summary)
        summary = reviewLimit
          ? 'Сверка остановлена по лимиту.'
          : 'Сверка завершена.';
      if (step.lookups?.includes('creditor')) {
        const facts = (await input.currentFacts?.()) ?? input.facts;
        const verified = await reviewCreditorCandidates(
          { ...input, facts },
          creditor,
          evidence.hasEvidence,
        );
        if (verified.candidates.length)
          await input.proposeFacts(
            'verified-creditors',
            verified.candidates.map((candidate) => ({ candidate, index: -1 })),
            [],
            [],
          );
      }
      await trace?.parsed({
        status: 'accepted',
        summary,
        ...(reviewLimit && { reviewLimit }),
      });
      return {
        summary,
        usage: { inputTokens, outputTokens },
        ...(reviewLimit && { reviewLimit }),
      };
    } catch (error) {
      await trace?.failed();
      if (isAppError(error)) throw error;
      throw llmError(error, signal);
    }
  };
}
