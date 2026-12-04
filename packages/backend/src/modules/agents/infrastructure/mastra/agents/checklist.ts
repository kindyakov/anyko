import { Agent } from '@mastra/core/agent';
import type { Mastra } from '@mastra/core/mastra';
import { z } from 'zod';

import { createModelGateway, LlmError, llmError } from '@anyko/llm';

import { checklistSuggestionSchema } from '#backend/modules/agents/application/analysis/checklist-suggestion';
import type { DocumentAgents } from '#backend/modules/agents/index';

import { createWorkContextBudget } from '../model/context-budget';
import { streamWorkModelJson } from '../model/stream-work-model-json';
import { createWorkSourceTools } from '../tools/work-read-tools';

const responseSchema = z.strictObject({
  checkedDocumentIds: z.array(z.uuid()),
  suggestions: z.array(checklistSuggestionSchema).max(150),
});

export function createChecklistAgent(options: {
  mastra: Mastra;
  gateway: ReturnType<typeof createModelGateway>;
  streamIdleTimeoutMs: number;
  maxModelCalls: number;
  maxReads: number | undefined;
}): DocumentAgents['checkChecklist'] {
  return async (input) => {
    const policy = input.agentPolicy;
    const { signal } = input;
    const trace = options.gateway.trace(
      input.trace,
      input.modelId,
      input.connection,
    );
    try {
      await input.assertCurrent();
      const limits = await options.gateway.contextLimits(
        input.connection,
        input.modelId,
        signal,
      );
      const budget = createWorkContextBudget(limits);
      const previewLength = Math.min(
        1000,
        Math.floor(budget.pageCharacters / Math.max(1, input.documents.length)),
      );
      const documents = input.documents.map(
        ({ id, filename, images, text }) => ({
          id,
          filename,
          hasImages: images.length > 0,
          excerpt: text.slice(0, previewLength),
        }),
      );
      const seen = new Set(
        documents.filter(({ excerpt }) => excerpt.trim()).map(({ id }) => id),
      );
      const { tools, readLimitReached } = createWorkSourceTools({
        ...input,
        maxReads: options.maxReads,
        pageCharacters: budget.pageCharacters,
        listSourceMetadata: true,
        onSourcePage(documentId, text) {
          if (text.trim()) seen.add(documentId);
        },
      });
      const agent = new Agent({
        id: 'check-work-source-checklist',
        name: 'Проверка комплектности исходников',
        mastra: options.mastra,
        inputProcessors: [budget.processor],
        model: options.gateway.model(
          input.connection,
          {
            id: input.modelId,
            images: false,
            tools: true,
            structuredOutput: true,
            streamIdleTimeoutMs: options.streamIdleTimeoutMs,
          },
          undefined,
          trace,
          responseSchema,
        ),
        tools,
        instructions: policy.checklist,
      });
      const prompt = JSON.stringify({
        requirements: input.requirements,
        documents,
      });
      const result = await streamWorkModelJson(agent, prompt, {
        signal,
        budget,
        maxModelCalls: options.maxModelCalls,
        assertCurrent: () => input.assertCurrent(),
        readLimitReached,
        providerOptions: {
          [input.connection.id]: {
            strictJsonSchema: true,
            reasoning: {
              effort: input.enableReasoning ? 'medium' : 'none',
            },
          },
        },
        responseSchema,
      });
      const output = responseSchema.parse(result.value);
      const checkedIds = new Set(output.checkedDocumentIds);
      if (
        [...checkedIds].some((id) => !seen.has(id)) ||
        output.suggestions.some(({ documentId }) => !checkedIds.has(documentId))
      )
        throw new LlmError('LLM_INVALID_RESPONSE');
      return { ...output, usage: result.usage };
    } catch (error) {
      signal.throwIfAborted();
      throw llmError(error, signal);
    }
  };
}
