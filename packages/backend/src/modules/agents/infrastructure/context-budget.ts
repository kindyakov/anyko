import { TripWire } from '@mastra/core/agent';
import {
  type ProcessLLMRequestArgs,
  type Processor,
  TokenLimiterProcessor,
} from '@mastra/core/processors';

import { LlmError, type ModelContextLimits } from '@anyko/llm';

const fallback = {
  context: 16384,
  prompt: 12288,
  completion: null,
} satisfies ModelContextLimits;
const schemaReserveTokens = 2048;
const minimumEstimatedPromptTokens = 1024;
const promptEstimateMargin = 0.85;

type Prompt = ProcessLLMRequestArgs['prompt'];

function latestToolCalls(prompt: Prompt, current: Prompt[number]) {
  const currentIndex = prompt.indexOf(current);
  for (let index = prompt.length - 1; index > currentIndex; index--) {
    const message = prompt[index];
    if (message?.role !== 'assistant') continue;
    const calls = message.content.filter((part) => part.type === 'tool-call');
    if (calls.length) return { message, index, calls };
  }
  return null;
}

function* smallerToolBatches<T>(calls: T[]) {
  if (calls.length < 2) return;
  for (
    let count = Math.floor(calls.length / 2);
    count > 1;
    count = Math.floor(count / 2)
  )
    yield calls.slice(0, count);

  // Results can differ substantially in size, including the last page of a source.
  for (const call of calls) yield [call];
}

function savedToolResult(name: string) {
  return name === 'applyDraftOperations' || name === 'recordSourceResult';
}

export function createWorkContextBudget(
  limits: ModelContextLimits | null,
  options: {
    preserveSourceWithoutMetadata?: boolean;
    recoveredToolCalls?: readonly string[];
    continueDraft?(current: string): Promise<string>;
  } = {},
) {
  const { prompt, completion } = limits ?? fallback;
  const context = limits?.context ?? fallback.context;
  const maxOutputTokens = completion ?? 64000;
  // Tool schemas and structured output are sent outside the message list.
  // If reserving the full ceiling would leave no usable prompt, the provider
  // must share its window between input and actual generation.
  const estimatePromptTokens = (window: number) =>
    Math.floor(
      (Math.min(prompt, window) - schemaReserveTokens) * promptEstimateMargin,
    );
  const reservedPromptTokens = estimatePromptTokens(context - maxOutputTokens);
  const promptTokens =
    reservedPromptTokens >= minimumEstimatedPromptTokens
      ? reservedPromptTokens
      : estimatePromptTokens(context);
  // Mastra estimates message tokens independently of the provider tokenizer.
  if (promptTokens < minimumEstimatedPromptTokens)
    throw new LlmError('LLM_REQUEST_REJECTED');
  const limiter = new TokenLimiterProcessor(promptTokens);
  let rejected = false;
  let recoveredToolCalls = options.recoveredToolCalls;
  let draftWindow: { start: number; anchor: Prompt[number] } | undefined;
  const reject = (): never => {
    rejected = true;
    throw new LlmError('LLM_REQUEST_REJECTED');
  };
  const processor = {
    id: 'work-context-budget',
    async processLLMRequest(args) {
      // Without route metadata, leave input validation to the provider.
      if (!limits && options.preserveSourceWithoutMetadata) return;
      const initial = [...args.prompt]
        .reverse()
        .find((message) => message.role === 'user');
      if (!initial) return reject();
      let current = draftWindow?.anchor ?? initial;
      const windowPrompt = (start: number) => [
        ...args.prompt.filter(({ role }) => role === 'system'),
        current,
        ...args.prompt.slice(start),
      ];
      let prompt = draftWindow ? windowPrompt(draftWindow.start) : args.prompt;

      // Mastra selects recent messages first. Reserve the current request before older turns
      // and tool results, then emit retained messages in their original order.
      const limit = async (prompt: Prompt) => {
        const prioritized = prompt.filter((message) => message !== current);
        prioritized.push(current);
        const result = await limiter
          .processLLMRequest({
            ...args,
            prompt: prioritized,
          })
          .catch((error: unknown) => {
            if (error instanceof TripWire) return reject();
            throw error;
          });
        const retained = new Set(result?.prompt ?? prioritized);
        if (!retained.has(current)) return reject();
        return retained;
      };
      let retained = await limit(prompt);
      if (options.continueDraft && retained.size < prompt.length) {
        const latest = latestToolCalls(args.prompt, initial);
        if (latest) {
          const content = initial.content
            .flatMap((part) => (part.type === 'text' ? [part.text] : []))
            .join('');
          current = {
            ...initial,
            content: [
              { type: 'text', text: await options.continueDraft(content) },
            ],
          };
          draftWindow = { start: latest.index, anchor: current };
          prompt = windowPrompt(latest.index);
          retained = await limit(prompt);
        }
      }
      if (recoveredToolCalls) {
        const toolResults = new Set(
          [...retained].flatMap((message) =>
            message.role === 'tool'
              ? message.content.map(({ toolCallId }) => toolCallId)
              : [],
          ),
        );
        if (!recoveredToolCalls.every((id) => toolResults.has(id)))
          return reject();
        recoveredToolCalls = undefined;
      }
      const latest = latestToolCalls(prompt, current);
      if (!latest || retained.has(latest.message))
        return {
          prompt: prompt.filter((message) => retained.has(message)),
        };

      // Mastra keeps a parallel batch as one group. If it cannot fit, keep a
      // smaller batch of complete calls/results in the provider request only.
      const saved = options.continueDraft
        ? latest.calls.filter(({ toolName }) => savedToolResult(toolName))
        : [];
      const savedIds = new Set(saved.map(({ toolCallId }) => toolCallId));
      const optional = latest.calls.filter(
        ({ toolCallId }) => !savedIds.has(toolCallId),
      );
      const batches = smallerToolBatches(optional);
      for (const optionalCalls of [...batches, ...(saved.length ? [[]] : [])]) {
        const ids = new Set([
          ...savedIds,
          ...optionalCalls.map(({ toolCallId }) => toolCallId),
        ]);
        if (ids.size === latest.calls.length) continue;
        const calls = latest.calls.filter(({ toolCallId }) =>
          ids.has(toolCallId),
        );
        const assistant = { ...latest.message, content: calls };
        const candidate = [
          ...prompt.slice(0, latest.index),
          assistant,
          ...prompt
            .slice(latest.index + 1)
            .flatMap<Prompt[number]>((message) => {
              if (message.role !== 'tool') return [message];
              const content = message.content.filter(({ toolCallId }) =>
                ids.has(toolCallId),
              );
              return content.length ? [{ ...message, content }] : [];
            }),
        ];
        const trimmed = await limit(candidate);
        if (trimmed.has(assistant))
          return {
            prompt: candidate.filter((message) => trimmed.has(message)),
          };
      }
      if (options.continueDraft) {
        // Source data remains in its immutable revision. The short response gives
        // the agent a way to narrow a read without claiming that it got the bytes.
        const candidate = prompt.map((message, index) =>
          message.role === 'tool' && index > latest.index
            ? {
                ...message,
                content: message.content.map((part) => ({
                  ...part,
                  output: savedToolResult(part.toolName)
                    ? part.output
                    : {
                        type: 'json' as const,
                        value: {
                          errorCode: 'TOOL_RESULT_NOT_DELIVERED',
                          action:
                            'Сузь чтение. Ранее сохранённые результаты доступны через readSourceProgress и инструменты черновика.',
                        },
                      },
                })),
              }
            : message,
        );
        const trimmed = await limit(candidate);
        if (trimmed.has(latest.message))
          return {
            prompt: candidate.filter((message) => trimmed.has(message)),
          };
      }
      return reject();
    },
  } satisfies Processor;

  return {
    processor,
    // Mastra can stop a run on a processor failure without surfacing it in result.error.
    assertFits() {
      if (rejected) throw new LlmError('LLM_REQUEST_REJECTED');
    },
    maxOutputTokens,
    pageCharacters: Math.max(1, Math.min(16000, Math.floor(promptTokens / 3))),
  };
}
