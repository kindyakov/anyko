import { Agent } from '@mastra/core/agent';
import type { Mastra } from '@mastra/core/mastra';
import { z } from 'zod';

import { type createModelGateway, llmError } from '@anyko/llm';

import type { DocumentAgents } from '#backend/modules/agents/index';
import { instructionSections } from '#backend/profiles/instructions';

import descriptionMarkdown from '../instructions/image-description.md' with { type: 'text' };
import transcriptionMarkdown from '../instructions/image-transcription.md' with { type: 'text' };
import { generateModelJson } from '../model/model-json';

const transcriptionInstruction = instructionSections(transcriptionMarkdown);
const descriptionInstruction = instructionSections(descriptionMarkdown);

const descriptionSchema = z
  .object({ description: z.string().min(1).max(12000) })
  .strict();
const transcriptionSchema = z
  .object({ description: z.string().max(12000) })
  .strict();
export function createDescribeAgent(options: {
  mastra: Mastra;
  gateway: ReturnType<typeof createModelGateway>;
  streamIdleTimeoutMs: number;
  visionMaxOutputTokens: number | undefined;
}): DocumentAgents['describe'] {
  const { mastra, gateway, streamIdleTimeoutMs } = options;
  return async (input) => {
    const { signal } = input;
    const trace = gateway.trace(input.trace, input.modelId, input.connection);
    const transcription = input.purpose === 'transcription';
    const schema = transcription ? transcriptionSchema : descriptionSchema;
    const providerOptions =
      input.disableReasoning !== false
        ? gateway.reasoningOptions(input.connection, 'none')
        : undefined;
    const agent = new Agent({
      id: 'describe-visual',
      mastra,
      name: 'Описание исходного изображения',
      model: gateway.model(
        input.connection,
        {
          id: input.modelId,
          images: true,
          tools: true,
          structuredOutput: true,
          streamIdleTimeoutMs,
        },
        input.observe,
        trace,
      ),
      // Images remain S3 assets; do not duplicate their bytes in message storage.
      instructions: transcription
        ? transcriptionInstruction('system')
        : descriptionInstruction('system'),
    });
    try {
      await gateway.contextLimits(input.connection, input.modelId, signal);
      const result = await generateModelJson(async () => {
        const stream = await agent.stream(
          [
            {
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: transcription
                    ? transcriptionInstruction('user')
                    : descriptionInstruction('user'),
                },
                {
                  type: 'image',
                  image: input.bytes,
                  mimeType: input.mediaType,
                },
              ],
            },
          ],
          {
            abortSignal: signal,
            prepareStep: async () => {
              await input.assertCurrent?.();
            },
            maxSteps: 1,
            modelSettings: {
              maxOutputTokens: options.visionMaxOutputTokens ?? 4800,
              maxRetries: 1,
            },
            ...(providerOptions && { providerOptions }),
            structuredOutput: { schema, errorStrategy: 'warn' },
          },
        );
        return stream.getFullOutput();
      });
      const parsed = schema.safeParse(result.value);
      if (!parsed.success) {
        if (trace) await trace.parsed({ status: 'rejected', reason: 'schema' });
        throw parsed.error;
      }
      if (trace)
        await trace.parsed({ status: 'accepted', result: parsed.data });
      return {
        ...parsed.data,
        usage: result.usage,
      };
    } catch (error) {
      if (trace) await trace.failed();
      throw llmError(error, signal);
    }
  };
}
