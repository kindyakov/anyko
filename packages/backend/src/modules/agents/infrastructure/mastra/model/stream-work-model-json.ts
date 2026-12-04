import type { Agent, AgentExecutionOptions } from '@mastra/core/agent';
import type { ZodType } from 'zod';

import type { createWorkContextBudget } from './context-budget';
import { generateModelJson } from './model-json';

export function streamWorkModelJson(
  agent: Agent,
  prompt: string,
  options: {
    signal: AbortSignal;
    budget: Pick<
      ReturnType<typeof createWorkContextBudget>,
      'maxOutputTokens' | 'assertFits'
    >;
    maxModelCalls: number;
    assertCurrent(): Promise<void>;
    readLimitReached(): boolean;
    providerOptions: NonNullable<AgentExecutionOptions['providerOptions']>;
    responseSchema: ZodType;
    memory?: NonNullable<AgentExecutionOptions['memory']>;
  },
) {
  let replay: Parameters<Agent['stream']>[0] | undefined;
  return generateModelJson(
    async () => {
      const stream = await agent.stream(replay ?? prompt, {
        ...(!replay && options.memory && { memory: options.memory }),
        abortSignal: options.signal,
        maxSteps: replay ? 1 : options.maxModelCalls,
        prepareStep: async ({ stepNumber }) => {
          await options.assertCurrent();
          if (
            replay ||
            stepNumber === options.maxModelCalls - 1 ||
            options.readLimitReached()
          )
            return { toolChoice: 'none', activeTools: [] };
        },
        providerOptions: options.providerOptions,
        modelSettings: {
          maxOutputTokens: options.budget.maxOutputTokens,
          maxRetries: 1,
        },
        structuredOutput: {
          schema: options.responseSchema,
          errorStrategy: 'warn',
        },
      });
      const output = await stream.getFullOutput();
      options.budget.assertFits();
      return output;
    },
    {
      canRetry(first) {
        if (first.steps.length >= options.maxModelCalls) return false;
        // Repeat generation from the same conversation without the failed answer.
        const messages = first.messages.filter(({ role }) => role !== 'system');
        if (messages.at(-1)?.role === 'assistant') messages.pop();
        if (!messages.some(({ role }) => role === 'user')) return false;
        replay = messages;
        return true;
      },
    },
  );
}
