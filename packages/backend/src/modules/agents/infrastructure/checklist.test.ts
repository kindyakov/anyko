import { expect, test } from 'bun:test';

import { Mastra } from '@mastra/core/mastra';
import { z } from 'zod';

import { createModelGateway } from '@anyko/llm';

import { completionStream } from '../../../../tests/support/completion-stream';
import { checklistInstructions } from '../../../profiles/bfl/review-instructions';

import { createChecklistAgent } from './checklist';

test('the checklist agent reads allowed sources and returns only checked document links', async () => {
  const documentId = crypto.randomUUID();
  const unreadId = crypto.randomUUID();
  const quote = 'Справка о задолженности по договору A-42';
  const text = ' '.repeat(1000) + quote;
  const suggestion = {
    documentId,
    requirementKey: 'debt-certificate',
    decision: 'found',
    quote,
    imagePath: null,
  };
  let reply: unknown = {
    checkedDocumentIds: [documentId],
    suggestions: [suggestion],
  };
  let offset = 1000;
  let readCount = 0;
  let callCount = 0;
  const gateway = createModelGateway({
    fetch: Object.assign(
      async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const request = new Request(url, init);
        expect(new URL(request.url).hostname).toBe('fixture.invalid');
        if (!request.url.endsWith('/chat/completions'))
          return Response.json({ context_length: 262144 });
        callCount++;
        const body = z
          .object({
            messages: z.array(
              z.object({ role: z.string(), content: z.unknown() }),
            ),
            tools: z
              .array(z.object({ function: z.object({ name: z.string() }) }))
              .optional(),
          })
          .parse(await request.json());
        const tools = body.tools?.map(({ function: tool }) => tool.name);
        expect(tools).toEqual(['readSource', 'listImages']);
        const toolResponse = body.messages.find(({ role }) => role === 'tool');
        if (toolResponse) {
          const page = JSON.parse(String(toolResponse.content)) as unknown;
          expect(page).toEqual({ text: text.slice(offset), nextOffset: null });
        } else {
          const input: unknown = JSON.parse(
            String(body.messages.find(({ role }) => role === 'user')?.content),
          );
          expect(input).toEqual({
            requirements: [
              {
                key: 'debt-certificate',
                label: 'Справка о задолженности',
                documentKind: 'debt-certificate',
                applicability: 'usual',
              },
            ],
            documents: [
              {
                id: documentId,
                filename: 'certificate.pdf',
                hasImages: false,
                excerpt: ' '.repeat(1000),
              },
              {
                id: unreadId,
                filename: 'unread.pdf',
                hasImages: false,
                excerpt: '',
              },
            ],
          });
        }
        return completionStream({
          id: 'checklist-fixture',
          created: 1,
          model: 'fixture',
          choices: [
            {
              index: 0,
              message: toolResponse
                ? { role: 'assistant', content: JSON.stringify(reply) }
                : {
                    role: 'assistant',
                    tool_calls: [
                      {
                        id: 'read-1',
                        type: 'function',
                        function: {
                          name: 'readSource',
                          arguments: JSON.stringify({
                            documentId,
                            imagePath: null,
                            offset,
                          }),
                        },
                      },
                    ],
                  },
              finish_reason: toolResponse ? 'stop' : 'tool_calls',
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        });
      },
      { preconnect: fetch.preconnect },
    ),
  });
  const check = createChecklistAgent({
    mastra: new Mastra({ logger: false }),
    gateway,
    streamIdleTimeoutMs: 2000,
    maxModelCalls: 4,
    maxReads: 4,
  });
  const input: Parameters<typeof check>[0] = {
    instructions: checklistInstructions,
    connection: {
      id: 'openai-compatible',
      baseURL: 'https://fixture.invalid/v1',
      apiKey: 'fixture',
    },
    modelId: 'fixture',
    requirements: [
      {
        key: 'debt-certificate',
        label: 'Справка о задолженности',
        documentKind: 'debt-certificate',
        applicability: 'usual',
      },
    ],
    documents: [
      { id: documentId, filename: 'certificate.pdf', images: [], text },
      { id: unreadId, filename: 'unread.pdf', images: [], text: '' },
    ],
    signal: AbortSignal.timeout(10000),
    assertCurrent: () => Promise.resolve(),
    readSource(id, image) {
      expect(id).toBe(documentId);
      expect(image).toBeNull();
      readCount++;
      return Promise.resolve(text);
    },
  };
  expect(await check(input)).toMatchObject({
    checkedDocumentIds: [documentId],
    suggestions: [suggestion],
    usage: { inputTokens: 20, outputTokens: 10 },
  });
  expect(readCount).toBe(1);
  expect(callCount).toBe(2);

  reply = { checkedDocumentIds: [unreadId], suggestions: [] };
  const unreadFailure = await check(input).catch((error: unknown) => error);
  expect(unreadFailure).toMatchObject({ code: 'LLM_INVALID_RESPONSE' });
  expect(readCount).toBe(2);
  expect(callCount).toBe(4);

  offset = text.length + 1;
  reply = { checkedDocumentIds: [documentId], suggestions: [] };
  const emptyPageFailure = await check(input).catch((error: unknown) => error);
  expect(emptyPageFailure).toMatchObject({ code: 'LLM_INVALID_RESPONSE' });
  expect(readCount).toBe(3);
  expect(callCount).toBe(6);
});
