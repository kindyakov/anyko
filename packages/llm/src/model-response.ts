import type { createOpenAICompatible } from '@ai-sdk/openai-compatible';

type Model = ReturnType<ReturnType<typeof createOpenAICompatible>['chatModel']>;
type Part =
  Awaited<ReturnType<Model['doStream']>>['stream'] extends ReadableStream<
    infer T
  >
    ? T
    : never;

type ModelToolCall = Extract<Part, { type: 'tool-call' }>;
export type ModelToolBatch = (calls: readonly ModelToolCall[]) => Promise<void>;

function allowsTools(finish: string) {
  return finish === 'stop' || finish === 'tool-calls';
}

/** Hold tool events until the SDK has seen EOF and the transport has recorded the response. */
export function gateProviderToolCalls(
  model: Model,
  beforeTools?: ModelToolBatch,
) {
  const doGenerate = model.doGenerate.bind(model);
  model.doGenerate = async (input) => {
    const result = await doGenerate(input);
    if (allowsTools(result.finishReason.unified)) {
      const calls = result.content.filter((part) => part.type === 'tool-call');
      if (calls.length) await beforeTools?.(calls);
      return result;
    }
    return {
      ...result,
      content: result.content.filter(({ type }) => type !== 'tool-call'),
    };
  };

  const doStream = model.doStream.bind(model);
  model.doStream = async (input) => {
    const result = await doStream(input);
    const pending: Part[] = [];
    let failed = false;
    const stream = result.stream.pipeThrough(
      new TransformStream<Part, Part>({
        async transform(part, controller) {
          if (part.type === 'error') failed = true;
          if (
            part.type === 'tool-input-start' ||
            part.type === 'tool-input-delta' ||
            part.type === 'tool-input-end' ||
            part.type === 'tool-call'
          ) {
            pending.push(part);
            return;
          }
          if (
            part.type === 'finish' &&
            !failed &&
            allowsTools(part.finishReason.unified)
          ) {
            const calls = pending.filter((tool) => tool.type === 'tool-call');
            if (calls.length) await beforeTools?.(calls);
            for (const tool of pending) controller.enqueue(tool);
          }
          controller.enqueue(part);
        },
      }),
    );
    return { ...result, stream };
  };
  return model;
}
