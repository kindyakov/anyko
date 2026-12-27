import { z } from 'zod';

import type { FieldValue } from '@anyko/contracts/catalog';

const completionRequest = z.object({
  stream: z.boolean().optional(),
  messages: z.array(
    z.object({
      role: z.string(),
      content: z.unknown(),
      tool_call_id: z.string().optional(),
    }),
  ),
  tools: z
    .array(z.object({ function: z.object({ name: z.string() }) }))
    .optional(),
});

const toolCallId = 'e2e-set-last-name';
const userMessage = z.object({
  message: z.string(),
  context: z
    .object({
      sources: z.array(z.object({ id: z.uuid(), filename: z.string() })),
      inlineSources: z
        .array(
          z.object({
            documentId: z.uuid(),
            fragmentId: z.string(),
            text: z.string(),
          }),
        )
        .optional(),
    })
    .optional(),
});

function recordFixtureResults(context: z.infer<typeof userMessage>['context']) {
  const calls = context?.inlineSources?.flatMap((fragment) => {
    const source = context.sources.find(({ id }) => id === fragment.documentId);
    if (!source?.filename.startsWith('bfl-complete-')) return [];
    return [
      {
        id: `e2e-result-${fragment.documentId}`,
        type: 'function',
        function: {
          name: 'recordSourceResult',
          arguments: JSON.stringify({
            documentId: fragment.documentId,
            fragmentIds: [fragment.fragmentId],
            note: fragment.text,
          }),
        },
      },
    ];
  });
  if (calls?.length)
    return { role: 'assistant', content: null, tool_calls: calls };
}

function sourceQuestionResponse(
  messages: z.infer<typeof completionRequest>['messages'],
) {
  const request = messages
    .slice()
    .reverse()
    .find(({ role }) => role === 'user');
  if (typeof request?.content !== 'string') return;
  if (!request.content.includes('Почему суммы различаются?')) return;
  const { message, context } = userMessage.parse(JSON.parse(request.content));
  if (message !== 'Почему суммы различаются?') return;
  const sources = ['chat-current.pdf', 'chat-earlier.pdf'];
  const toolResults = messages.filter(({ role }) => role === 'tool');
  if (toolResults.length) {
    const links = sources.map(
      (_, index) =>
        /#source-\d+/u.exec(
          JSON.stringify(
            toolResults.find(
              ({ tool_call_id }) =>
                tool_call_id === `e2e-source-${String(index)}`,
            ),
          ),
        )?.[0],
    );
    if (!links[0] || !links[1]) throw new Error('E2E_SOURCE_LINKS_MISSING');
    return {
      role: 'assistant',
      content: `[Текущая справка](${links[0]}) и [Прежняя справка](${links[1]}) относятся к разным датам.`,
    };
  }
  return {
    role: 'assistant',
    content: null,
    tool_calls: sources.map((filename, index) => {
      const file = context?.sources.find(
        (source) => source.filename === filename,
      );
      if (!file) throw new Error('E2E_SOURCE_NOT_PRESENT');
      return {
        id: `e2e-source-${String(index)}`,
        type: 'function',
        function: {
          name: 'readFragment',
          arguments: JSON.stringify({
            documentId: file.id,
            fragmentId: 'p1.b1',
          }),
        },
      };
    }),
  };
}
const values = new Map<string, FieldValue>([
  ['Поменяйте фамилию на Петрова.', 'Петрова'],
  ['Запишите таблицу в поле фамилии.', [{}]],
]);

export const chatModelFetch = Object.assign(
  async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const request = new Request(url, init);
    const { messages, tools, stream } = completionRequest.parse(
      await request.json(),
    );
    const last = messages.at(-1);
    const user =
      last?.role === 'user'
        ? userMessage.parse(JSON.parse(z.string().parse(last.content)))
        : undefined;
    const userText = user?.message;
    const value = userText === undefined ? undefined : values.get(userText);
    const isWrite = value !== undefined;
    if (
      isWrite &&
      !tools?.some((tool) => tool.function.name === 'setWorkField')
    )
      throw new Error('E2E_WRITE_TOOL_NOT_AVAILABLE');
    const message =
      recordFixtureResults(user?.context) ??
      sourceQuestionResponse(messages) ??
      (isWrite
        ? {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: toolCallId,
                type: 'function',
                function: {
                  name: 'setWorkField',
                  arguments: JSON.stringify({
                    field: 'lastName',
                    value,
                  }),
                },
              },
            ],
          }
        : {
            role: 'assistant',
            content:
              last?.tool_call_id === toolCallId
                ? 'Фамилия обновлена.'
                : 'Могу помочь проверить сведения работы.',
          });
    const toolCalls = message.tool_calls;
    const finishReason = toolCalls ? 'tool_calls' : 'stop';
    const response = {
      id: 'e2e-chat-completion',
      object: 'chat.completion',
      created: 1,
      model: 'e2e-fixture',
      choices: [{ index: 0, message, finish_reason: finishReason }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    };
    if (!stream) return Response.json(response);
    const paced = userText === 'Проверьте потоковый ответ.';
    const { id, created, model, usage } = response;
    const encoder = new TextEncoder();
    return new Response(
      new ReadableStream({
        async start(output) {
          const emit = (delta: object, finish_reason: string | null = null) => {
            output.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  id,
                  created,
                  model,
                  object: 'chat.completion.chunk',
                  choices: [{ index: 0, delta, finish_reason }],
                })}\n\n`,
              ),
            );
          };
          try {
            emit({ role: 'assistant' });
            if (paced) {
              emit({ reasoning_content: 'Проверяю доступные сведения.' });
              await Bun.sleep(400);
              emit({ content: '**Первая часть**' });
              await Bun.sleep(5000);
              emit({ content: '\n\nВторая часть.' });
              await Bun.sleep(7500);
              emit({ content: '\n\nОтвет завершён.' });
            } else if (toolCalls) {
              emit({
                tool_calls: toolCalls.map((call, index) => ({
                  ...call,
                  index,
                })),
              });
            } else {
              emit({ content: message.content });
            }
            emit({}, finishReason);
            output.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ id, created, model, choices: [], usage })}\n\ndata: [DONE]\n\n`,
              ),
            );
            output.close();
          } catch (error) {
            output.error(error);
          }
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  },
  { preconnect: fetch.preconnect },
);
