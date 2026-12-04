import { Agent } from '@mastra/core/agent';
import type { Mastra } from '@mastra/core/mastra';
import type { Memory } from '@mastra/memory';
import { z } from 'zod';

import { createModelGateway, llmError } from '@anyko/llm';

import type { DocumentAgents } from '..';
import { literalSourceQuote } from '../../../platform/source-quote';
import type { AgentPolicy } from '../../../profiles/agent-policy';
import { bflFactPolicy } from '../../../profiles/bfl/fact-policy';
import { reconciliationSchema } from '../application/session';

import type { findArbitrationCourt } from './arbitration-court';
import { createWorkContextBudget } from './context-budget';
import {
  createCourtLookupTool,
  reviewCourtCandidates,
} from './court-lookup-tool';
import {
  createCreditorLookup,
  reviewCreditorCandidates,
} from './creditor-lookup-tool';
import type { findCreditor } from './creditor-registry';
import {
  decodeModelFieldValue,
  encodeModelFieldValue,
  modelCandidateSchema,
  modelFields,
  modelFieldValueInstructions,
  modelQuoteInstructions,
} from './model-field-value';
import { generateModelJson } from './model-json';
import { createWorkReadTools } from './work-read-tools';

const observedResponseSchema = reconciliationSchema.extend({
  candidates: z.array(z.unknown()).max(100),
});

export function createReconciliationAgent(options: {
  memory: Memory;
  mastra: Mastra;
  agentPolicy: AgentPolicy;
  gateway: ReturnType<typeof createModelGateway>;
  streamIdleTimeoutMs: number;
  maxModelCalls: number;
  maxReads: number | undefined;
  lookupCourt: typeof findArbitrationCourt;
  lookupCreditor: typeof findCreditor;
}): DocumentAgents['reconcile'] {
  return async (input) => {
    const factPolicy = input.factPolicy ?? bflFactPolicy;
    const { candidateSchema } = factPolicy;
    const policy = input.agentPolicy ?? options.agentPolicy;
    const { signal } = input;
    const limits = await options.gateway
      .contextLimits(input.connection, input.modelId, signal)
      .catch((error: unknown) => {
        throw llmError(error, signal);
      });
    const budget = createWorkContextBudget(limits);
    const available = modelFields(input.fields, factPolicy);
    const { tools, readLimitReached } = createWorkReadTools({
      ...input,
      fields: available,
      encodeValue: encodeModelFieldValue,
      signal,
      pageCharacters: budget.pageCharacters,
      maxReads: options.maxReads,
      listSourceMetadata: input.documents.length > 0,
    });
    const court = createCourtLookupTool({
      ...input,
      signal,
      fields: policy.lookups.reconciliation.includes('court')
        ? input.fields
        : [],
      lookupCourt: options.lookupCourt,
    });
    const fieldDefinitions = new Map(
      available.map((field) => [field.key, field]),
    );
    const documents = new Map(input.documents.map((doc) => [doc.id, doc]));
    type Candidate = (typeof input.candidates)[number];
    type Excerpt = {
      excerpt: Omit<Candidate, 'value'> & {
        value: ReturnType<typeof encodeModelFieldValue>;
      };
      characters: number;
    };
    const first = new Map<Candidate['field'], Excerpt>();
    const alternatives: Excerpt[] = [];
    for (const candidate of input.candidates) {
      const source = candidate.evidence.find(({ documentId, imagePath }) => {
        const document = documents.get(documentId);
        return (
          document &&
          (imagePath === null || document.images.includes(imagePath))
        );
      });
      const field = fieldDefinitions.get(candidate.field);
      if (!field || !source) continue;
      const excerpt = {
        ...candidate,
        value: encodeModelFieldValue(candidate.value, field),
        evidence: [source],
      };
      const characters = JSON.stringify(excerpt).length + 1;
      if (characters > budget.pageCharacters) continue;
      const previous = first.get(candidate.field);
      if (!previous) {
        first.set(candidate.field, { excerpt, characters });
      } else if (
        JSON.stringify(previous.excerpt.value) !==
          JSON.stringify(excerpt.value) ||
        previous.excerpt.origin !== candidate.origin
      ) {
        alternatives.push({ excerpt, characters });
      }
    }
    const extracted: Excerpt['excerpt'][] = [];
    let remaining = budget.pageCharacters;
    for (const { excerpt, characters } of [
      ...first.values(),
      ...alternatives,
    ]) {
      if (characters > remaining) continue;
      extracted.push(excerpt);
      remaining -= characters;
    }
    const candidateResponseSchema = modelCandidateSchema(
      available,
      true,
      factPolicy,
    );
    const responseSchema = reconciliationSchema.extend({
      candidates: available.length
        ? z.array(candidateResponseSchema).max(100)
        : z.array(z.string()).max(0),
    });
    const trace = options.gateway.trace(
      input.trace,
      input.modelId,
      input.connection,
    );
    const agent = new Agent({
      id: 'continue-work-session',
      mastra: options.mastra,
      name: 'Продолжение работы с документами',
      memory: options.memory,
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
        input.observe,
        trace,
        responseSchema,
      ),
      tools: { ...tools, ...court.tools },
      instructions: policy.reconciliation(available, {
        fieldValues: modelFieldValueInstructions,
        quotes: modelQuoteInstructions,
      }),
    });
    try {
      const prompt = JSON.stringify({
        event: 'documents.analyzed',
        previousContext: input.previousContext && {
          summary: input.previousContext.summary,
          missingFields: input.previousContext.missingFields,
          conflictFields: input.previousContext.conflictFields,
        },
        documents: input.documents.map(({ id, digest, images }) => ({
          id,
          hasImages: images.length > 0,
          changed: !input.previousContext?.documents.some(
            (previous) => previous.id === id && previous.digest === digest,
          ),
        })),
        fields: {
          known: input.fields
            .filter(({ key }) => input.facts.values[key] != null)
            .map(({ key }) => key),
          manual: input.facts.manual,
          confirmed: input.facts.confirmed,
          withCandidates: [
            ...new Set(input.candidates.map(({ field }) => field)),
          ],
          extracted,
        },
      });
      let replay: Parameters<Agent['stream']>[0] | undefined;
      const result = await generateModelJson(
        async () => {
          const stream = await agent.stream(replay ?? prompt, {
            ...(!replay && {
              memory: { thread: input.threadId, resource: input.resource },
            }),
            abortSignal: signal,
            maxSteps: replay ? 1 : options.maxModelCalls,
            prepareStep: async ({ stepNumber }) => {
              await input.assertCurrent();
              if (
                replay ||
                stepNumber === options.maxModelCalls - 1 ||
                readLimitReached()
              )
                return { toolChoice: 'none', activeTools: [] };
            },
            providerOptions: {
              [input.connection.id]: { strictJsonSchema: true },
            },
            modelSettings: {
              maxOutputTokens: budget.maxOutputTokens,
              maxRetries: 1,
            },
            structuredOutput: {
              schema: responseSchema,
              errorStrategy: 'warn',
            },
          });
          const output = await stream.getFullOutput();
          budget.assertFits();
          return output;
        },
        {
          canRetry(first) {
            if (first.steps.length >= options.maxModelCalls) return false;
            // Reuse the conversation up to the failed answer and only repeat generation.
            const messages = first.messages.filter(
              ({ role }) => role !== 'system',
            );
            if (messages.at(-1)?.role === 'assistant') messages.pop();
            if (!messages.some(({ role }) => role === 'user')) return false;
            replay = messages;
            return true;
          },
        },
      );
      const output = observedResponseSchema.parse(result.value);
      const candidates: z.infer<typeof candidateSchema>[] = [];
      const bindEvidence = async (candidate: Candidate) => {
        const evidence: Candidate['evidence'] = [];
        for (const entry of candidate.evidence) {
          const { documentId, imagePath } = entry;
          signal.throwIfAborted();
          await input.assertCurrent();
          const document = documents.get(documentId);
          if (
            !document ||
            (imagePath !== null && !document.images.includes(imagePath))
          )
            return undefined;
          const quote = literalSourceQuote(
            await input.readSource(documentId, imagePath),
            entry.quote,
          );
          if (quote === undefined) return undefined;
          evidence.push({ ...entry, quote });
        }
        return { ...candidate, evidence };
      };
      const hasValidEvidence = async (candidate: Candidate) =>
        (await bindEvidence(candidate)) !== undefined;
      const creditor = createCreditorLookup({
        ...input,
        signal,
        fields: policy.lookups.reconciliation.includes('creditor')
          ? input.fields
          : [],
        lookupCreditor: options.lookupCreditor,
      });
      const courtClaims: Candidate[] = [];
      const discarded = trace
        ? new Array<{
            candidate: unknown;
            reason: 'schema' | 'quote_not_found' | 'court_not_verified';
          }>()
        : undefined;
      for (const raw of output.candidates) {
        const observedCandidate = candidateResponseSchema.safeParse(raw);
        if (!observedCandidate.success) {
          discarded?.push({ candidate: raw, reason: 'schema' });
          continue;
        }
        const { explanation, value, ...fields } = observedCandidate.data;
        const proposal = {
          ...fields,
          ...(explanation != null && { explanation }),
          value: decodeModelFieldValue(value),
        };
        const parsed = candidateSchema.safeParse(proposal);
        if (!parsed.success) {
          discarded?.push({ candidate: raw, reason: 'schema' });
          continue;
        }
        const candidate = await bindEvidence(parsed.data);
        if (!candidate) {
          discarded?.push({ candidate: raw, reason: 'quote_not_found' });
          continue;
        }
        if (
          candidate.origin === 'inference' &&
          factPolicy.requiresCourtLookup?.(candidate.field)
        ) {
          courtClaims.push(candidate);
        } else {
          candidates.push(candidate);
        }
      }
      const verifiedCourts = await reviewCourtCandidates(
        input,
        court,
        courtClaims,
        hasValidEvidence,
      );
      const verifiedCreditors = await reviewCreditorCandidates(
        { ...input, candidates: [...input.candidates, ...candidates] },
        creditor,
        hasValidEvidence,
      );
      const courtClaimVerified = (claim: Candidate) =>
        verifiedCourts.some(
          (verified) =>
            verified.field === claim.field &&
            verified.value === claim.value &&
            claim.evidence.every((entry) =>
              verified.evidence.some(
                (ground) =>
                  ground.documentId === entry.documentId &&
                  ground.imagePath === entry.imagePath &&
                  ground.quote === entry.quote,
              ),
            ),
        );
      const unusable =
        output.candidates.length &&
        !candidates.length &&
        !courtClaims.some(courtClaimVerified);
      const accepted = [
        ...verifiedCourts,
        ...verifiedCreditors.candidates,
        ...candidates,
      ].slice(0, 100);
      if (discarded) {
        for (const claim of courtClaims) {
          if (!courtClaimVerified(claim))
            discarded.push({ candidate: claim, reason: 'court_not_verified' });
        }
      }
      if (trace)
        await trace.parsed({
          status: unusable ? 'rejected' : 'accepted',
          accepted,
          discarded,
        });
      if (unusable) throw new Error('INVALID_CANDIDATES');
      return {
        summary: verifiedCreditors.unavailable
          ? 'Не удалось проверить часть реквизитов кредиторов в официальном реестре. Сверьте их со справками и договорами.\n' +
            output.summary.slice(0, 3800)
          : output.summary,
        candidates: accepted,
        usage: result.usage,
      };
    } catch (error) {
      if (trace) await trace.failed();
      budget.assertFits();
      throw llmError(error, signal);
    } finally {
      await options.memory.settled();
    }
  };
}
