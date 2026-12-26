import { Agent } from '@mastra/core/agent';
import type { Mastra } from '@mastra/core/mastra';
import { z } from 'zod';

import { type createModelGateway, llmError } from '@anyko/llm';

import type { DocumentAgents } from '..';
import { literalSourceQuote } from '../../../platform/source-quote';

import { createWorkContextBudget } from './context-budget';
import { createFilledFieldReadProof } from './filled-field-read-proof';
import { encodeModelFieldValue } from './model-field-value';
import { streamWorkModelJson } from './stream-work-model-json';
import { createWorkReadTools } from './work-read-tools';

type Review = NonNullable<DocumentAgents['reviewFilledFields']>;

export function createFilledFieldReviewAgent(options: {
  mastra: Mastra;
  gateway: ReturnType<typeof createModelGateway>;
  streamIdleTimeoutMs: number;
  maxModelCalls: number;
  maxReads: number | undefined;
}): Review {
  return async (input) => {
    const { signal, fields } = input;
    const keys = fields.map(({ key }) => key);
    if (!keys.length)
      return { checks: [], usage: { inputTokens: 0, outputTokens: 0 } };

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
      const readProof = createFilledFieldReadProof(budget.processor);
      const { tools, readLimitReached } = createWorkReadTools({
        ...input,
        maxReads: options.maxReads,
        pageCharacters: budget.pageCharacters,
        encodeValue: encodeModelFieldValue,
        onFieldPage: readProof.onFieldPage,
        onSourcePage: readProof.onSourcePage,
      });
      const responseSchema = z.strictObject({
        checks: z
          .array(
            z.strictObject({
              field: z.enum(keys),
              status: z.enum(['matches', 'mismatch', 'unverified']),
              explanation: z.string().trim().min(1).max(400),
              evidence: z
                .array(
                  z.strictObject({
                    documentId: z.uuid(),
                    imagePath: z.string().max(240).nullable(),
                    quote: z.string().min(1).max(500),
                  }),
                )
                .max(2),
            }),
          )
          .max(keys.length),
      });
      const documents = new Map(
        input.documents.map((document) => [document.id, document]),
      );
      const agent = new Agent({
        id: 'review-filled-work-fields',
        name: 'Проверка заполненных полей',
        mastra: options.mastra,
        inputProcessors: [readProof.processor],
        model: options.gateway.model(
          input.connection,
          {
            id: input.modelId,
            images: false,
            tools: true,
            structuredOutput: true,
            streamIdleTimeoutMs: options.streamIdleTimeoutMs,
          },
          {
            observe: input.observe,
            trace,
            assertCurrent: () => input.assertCurrent(),
            outputSchema: responseSchema,
          },
        ),
        tools,
        instructions: input.instructions,
      });
      const prompt = JSON.stringify({
        event: 'filled-fields.review',
        fields: fields.map(({ key, label }) => ({ key, label })),
        documents: input.documents.map(({ id, filename, images }) => ({
          id,
          filename,
          hasImages: images.length > 0,
        })),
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
            reasoning: { effort: input.enableReasoning ? 'medium' : 'none' },
          },
        },
        responseSchema,
      });
      const parsed = responseSchema.parse(result.value);
      const byField = new Map<string, (typeof parsed.checks)[number]>();
      const duplicates = new Set<string>();
      for (const check of parsed.checks) {
        if (byField.has(check.field)) duplicates.add(check.field);
        byField.set(check.field, check);
      }
      const checks = [];
      for (const field of keys) {
        const check = byField.get(field);
        if (!check || duplicates.has(field)) {
          checks.push({ field, status: 'unverified' as const });
          continue;
        }
        if (check.status === 'unverified') {
          checks.push({
            field,
            status: check.status,
            explanation: check.explanation,
          });
          continue;
        }
        const evidence = [];
        if (readProof.hasReadField(field)) {
          for (const entry of check.evidence) {
            const document = documents.get(entry.documentId);
            if (
              !readProof.hasReadQuote(entry) ||
              !document ||
              (entry.imagePath !== null &&
                !document.images.includes(entry.imagePath))
            )
              break;
            signal.throwIfAborted();
            await input.assertCurrent();
            const source = await input.readSource(
              entry.documentId,
              entry.imagePath,
            );
            const quote = literalSourceQuote(source, entry.quote);
            if (quote === undefined) break;
            evidence.push({ ...entry, quote });
          }
        }
        checks.push(
          evidence.length && evidence.length === check.evidence.length
            ? { ...check, evidence }
            : { field, status: 'unverified' as const },
        );
      }
      await trace?.parsed({ status: 'accepted', result: checks });
      return { checks, usage: result.usage };
    } catch (error) {
      await trace?.failed();
      signal.throwIfAborted();
      throw llmError(error, signal);
    }
  };
}
