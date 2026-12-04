import { Agent } from '@mastra/core/agent';
import type { Mastra } from '@mastra/core/mastra';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

import { type createModelGateway, LlmError, llmError } from '@anyko/llm';

import type { DocumentAgents } from '..';
import { isAppError } from '../../../platform/errors';
import type { AgentPolicy } from '../../../profiles/agent-policy';
import { bflFactPolicy } from '../../../profiles/bfl/fact-policy';
import {
  checklistChangeSchema,
  checklistWriteSchema,
  checklistWriteTool,
  fieldChangeSchema,
  fieldWriteSchema,
  fieldWriteTool,
} from '../application/chat';

import type { findArbitrationCourt } from './arbitration-court';
import { createWorkContextBudget } from './context-budget';
import { createCourtLookupTool } from './court-lookup-tool';
import {
  authorisedCreditorQuery,
  createCreditorLookup,
} from './creditor-lookup-tool';
import type { findCreditor } from './creditor-registry';
import { createWorkReadTools } from './work-read-tools';

export function createChatAgent(options: {
  mastra: Mastra;
  agentPolicy: AgentPolicy;
  gateway: ReturnType<typeof createModelGateway>;
  timeoutMs: number;
  maxModelCalls: number;
  lookupCourt: typeof findArbitrationCourt;
  lookupCreditor: typeof findCreditor;
}): DocumentAgents['chat'] {
  return async (input) => {
    const policy = input.agentPolicy ?? options.agentPolicy;
    const signal = input.onDelta
      ? input.signal
      : AbortSignal.any([input.signal, AbortSignal.timeout(options.timeoutMs)]);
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
      const court = createCourtLookupTool({
        ...input,
        signal,
        fields: policy.lookups.chat.includes('court') ? input.fields : [],
        lookupCourt: options.lookupCourt,
      });
      const creditor = createCreditorLookup({
        ...input,
        signal,
        fields: policy.lookups.chat.includes('creditor') ? input.fields : [],
        lookupCreditor: options.lookupCreditor,
        authorisedQuery: (query) => authorisedCreditorQuery(input, query),
      });
      const setWorkField = createTool({
        id: fieldWriteTool,
        description:
          'Сразу сохранить одно поле работы по поручению пользователя. Передай ключ поля и точное значение: строку, строки таблицы или null для очистки. Отвечай о результате после вызова.',
        inputSchema: fieldWriteSchema.extend({
          field: (input.factPolicy ?? bflFactPolicy).fieldKeySchema,
        }),
        outputSchema: z.union([
          fieldChangeSchema,
          z.object({ errorCode: z.string() }),
        ]),
        execute: (args, { agent }) => {
          if (!agent?.toolCallId) throw new Error('MISSING_TOOL_CALL_ID');
          return input.writeField(args, agent.toolCallId, signal);
        },
      });
      const checklist = input.checklist;
      const setChecklistLink =
        checklist &&
        createTool({
          id: checklistWriteTool,
          description:
            'По поручению пользователя свяжи исходник с пунктом чек-листа (confirmed) или сними связь (rejected). При снятии связи файл остаётся в работе. Используй ключ пункта и идентификатор исходника из контекста. При неоднозначности уточни у пользователя.',
          inputSchema: checklistWriteSchema,
          outputSchema: z.union([
            checklistChangeSchema,
            z.object({ errorCode: z.string() }),
          ]),
          execute: (args, { agent }) => {
            if (!agent?.toolCallId) throw new Error('MISSING_TOOL_CALL_ID');
            return checklist.write(args, agent.toolCallId, signal);
          },
        });
      const agent = new Agent({
        id: 'chat-with-work-agent',
        mastra: options.mastra,
        name: 'Помощник по работе',
        inputProcessors: [budget.processor],
        model: options.gateway.model(
          input.connection,
          {
            id: input.modelId,
            images: false,
            tools: true,
            structuredOutput: false,
            ...(input.onDelta && { streamIdleTimeoutMs: options.timeoutMs }),
          },
          input.observe,
          trace,
        ),
        tools: {
          ...createWorkReadTools({
            ...input,
            candidates: [],
            signal,
            pageCharacters: budget.pageCharacters,
            listSourceMetadata: input.documents.length > 0,
          }).tools,
          ...court.tools,
          ...creditor.tools,
          setWorkField,
          ...(setChecklistLink && { setChecklistLink }),
        },
        instructions: policy.chat(input.fields),
      });
      const messages = [
        ...input.messages.flatMap(({ userText, answer }) => [
          { role: 'user' as const, content: userText },
          { role: 'assistant' as const, content: answer },
        ]),
        {
          role: 'user' as const,
          content: JSON.stringify({
            message: input.userText,
            context: {
              fields: input.fields.map(({ key, label }) => ({ key, label })),
              sources: input.documents,
              ...(checklist && {
                checklist: {
                  requirements: checklist.requirements,
                  sources: checklist.sources,
                  ...(checklist.applied.length > 0 && {
                    applied: checklist.applied,
                  }),
                },
              }),
              summary: input.previousContext?.summary ?? null,
              ...(input.appliedFields.length && {
                appliedFields: input.appliedFields,
              }),
            },
          }),
        },
      ];
      const settings = {
        abortSignal: signal,
        maxSteps: options.maxModelCalls,
        prepareStep: async () => {
          await input.assertCurrent();
        },
        modelSettings: {
          maxOutputTokens: budget.maxOutputTokens,
          maxRetries: 1,
        },
      };
      const onDelta = input.onDelta;
      const result = onDelta
        ? await (
            await agent.stream(messages, {
              ...settings,
              onChunk(chunk) {
                if (chunk.type === 'text-delta')
                  onDelta({ text: chunk.payload.text, reasoning: '' });
                if (chunk.type === 'reasoning-delta')
                  onDelta({ text: '', reasoning: chunk.payload.text });
              },
            })
          ).getFullOutput()
        : await agent.generate(messages, settings);
      if (result.error) throw result.error;
      if (result.finishReason === 'length')
        throw new LlmError('LLM_COMPLETION_LIMIT');
      const answer = z.string().trim().min(1).max(32_000).parse(result.text);
      const reasoning = result.reasoningText?.slice(0, 128000);
      if (trace) await trace.parsed({ status: 'accepted', answer });
      return {
        answer,
        ...(reasoning && { reasoning }),
        usage: {
          inputTokens: result.usage.inputTokens ?? null,
          outputTokens: result.usage.outputTokens ?? null,
        },
      };
    } catch (error) {
      if (trace) await trace.failed();
      if (isAppError(error)) throw error;
      throw llmError(error, signal);
    }
  };
}
