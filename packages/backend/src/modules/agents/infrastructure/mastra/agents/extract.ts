import { Agent } from '@mastra/core/agent';
import type { Mastra } from '@mastra/core/mastra';
import type { Memory } from '@mastra/memory';
import { z } from 'zod';

import { type createModelGateway, LlmError, llmError } from '@anyko/llm';

import type { DocumentAgents } from '#backend/modules/agents/index';
import { literalSourceQuote } from '#backend/platform/source-quote';
import type { FieldKey } from '#backend/profiles/field-values';

import { createWorkContextBudget } from '../model/context-budget';
import {
  decodeModelFieldValue,
  modelCandidateSchema,
  modelFields,
  modelFieldValueInstructions,
  modelQuoteInstructions,
} from '../model/model-field-value';
import { generateModelJson } from '../model/model-json';

const extractionEnvelopeSchema = z.strictObject({
  candidates: z.array(z.unknown()).max(100),
});

export function createExtractAgent(options: {
  mastra: Mastra;
  memory: Memory;
  gateway: ReturnType<typeof createModelGateway>;
  streamIdleTimeoutMs: number;
}): DocumentAgents['extract'] {
  const { mastra, memory, gateway, streamIdleTimeoutMs } = options;
  return async (input) => {
    const { factPolicy, agentPolicy: policy } = input;
    const { extractedCandidateSchema } = factPolicy;
    const trace = gateway.trace(input.trace, input.modelId, input.connection);
    const { signal } = input;
    const text = input.document.text;
    const available = modelFields(input.fields, factPolicy);
    const extractionCandidateSchema = modelCandidateSchema(
      available,
      false,
      factPolicy,
    );
    const extractionSchema = z.strictObject({
      candidates: available.length
        ? z.array(extractionCandidateSchema).max(100)
        : z.array(z.string()).max(0),
    });
    if (text.length > 64000) throw llmError(new Error('DOCUMENT_LIMIT'));
    try {
      const limits = await gateway.contextLimits(
        input.connection,
        input.modelId,
        signal,
      );
      const budget = createWorkContextBudget(limits, {
        preserveSourceWithoutMetadata: true,
      });
      const agent = new Agent({
        id: 'extract-document-facts',
        mastra,
        name: 'Извлечение кандидатов фактов',
        memory,
        inputProcessors: [budget.processor],
        model: gateway.model(
          input.connection,
          {
            id: input.modelId,
            images: true,
            tools: false,
            structuredOutput: true,
            streamIdleTimeoutMs,
          },
          input.observe,
          trace,
          extractionSchema,
        ),
        instructions: policy.extraction(available, {
          fieldValues: modelFieldValueInstructions,
          documentId: input.document.id,
          quotes: modelQuoteInstructions,
        }),
      });
      const providerOptions = {
        [input.connection.id]: {
          reasoning: {
            effort: input.enableReasoning === false ? 'medium' : 'high',
          },
          strictJsonSchema: true,
        },
      };
      const generate = async () => {
        const stream = await agent.stream(
          policy.extractionSource({
            documentId: input.document.id,
            text,
            visuals: input.document.visuals,
          }),
          {
            memory: { thread: input.threadId, resource: input.resource },
            abortSignal: signal,
            prepareStep: async () => {
              await input.assertCurrent?.();
            },
            maxSteps: 1,
            modelSettings: {
              maxOutputTokens: budget.maxOutputTokens,
              maxRetries: 1,
            },
            providerOptions,
            structuredOutput: {
              schema: extractionSchema,
              errorStrategy: 'warn',
            },
          },
        );
        const result = await stream.getFullOutput();
        budget.assertFits();
        return result;
      };
      const result = await generateModelJson(generate, {
        ...(trace && {
          onMissingJson: (finishReason) =>
            trace.parsed({
              status: 'rejected',
              reason: finishReason === 'length' ? 'length' : 'schema',
            }),
        }),
      });
      const parsed = extractionEnvelopeSchema.parse(result.value);
      const rejectedEvidence = new Map<FieldKey, number>();
      const discarded = trace
        ? new Array<{
            candidate: unknown;
            reason: 'schema' | 'quote_not_found';
          }>()
        : undefined;
      const candidates = parsed.candidates.flatMap((raw) => {
        const { data: candidate } = extractionCandidateSchema.safeParse(raw);
        if (!candidate) {
          discarded?.push({ candidate: raw, reason: 'schema' });
          return [];
        }
        const checked = extractedCandidateSchema.safeParse({
          ...candidate,
          value: decodeModelFieldValue(candidate.value),
        });
        if (!checked.success) {
          discarded?.push({ candidate: raw, reason: 'schema' });
          return [];
        }
        const evidence = checked.data.evidence.flatMap((evidence) => {
          if (evidence.documentId !== input.document.id) return [];
          const source =
            evidence.imagePath === null
              ? text
              : input.document.visuals.find(
                  (visual) => visual.path === evidence.imagePath,
                )?.description;
          const quote = literalSourceQuote(source, evidence.quote);
          return quote === undefined ? [] : [{ ...evidence, quote }];
        });
        if (evidence.length === checked.data.evidence.length)
          return [{ ...checked.data, evidence, origin: 'document' as const }];
        discarded?.push({ candidate: raw, reason: 'quote_not_found' });
        const { field } = checked.data;
        rejectedEvidence.set(field, (rejectedEvidence.get(field) ?? 0) + 1);
        return [];
      });
      if (rejectedEvidence.size)
        input.onRejectedEvidence?.(
          [...rejectedEvidence].map(([field, count]) => ({ field, count })),
        );
      const unusable = parsed.candidates.length > 0 && candidates.length === 0;
      if (trace)
        await trace.parsed({
          status: unusable ? 'rejected' : 'accepted',
          accepted: candidates,
          discarded,
        });
      if (unusable) {
        const evidenceFailures = [...rejectedEvidence.values()].reduce(
          (total, count) => total + count,
          0,
        );
        throw new LlmError(
          evidenceFailures === parsed.candidates.length
            ? 'LLM_EVIDENCE_NOT_FOUND'
            : 'LLM_INVALID_RESPONSE',
        );
      }
      return {
        candidates,
        usage: result.usage,
      };
    } catch (error) {
      if (trace) await trace.failed();
      throw llmError(error, signal);
    } finally {
      await memory.settled();
    }
  };
}
