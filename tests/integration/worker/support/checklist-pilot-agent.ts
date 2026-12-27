import { expect } from 'bun:test';

import { z } from 'zod';

import type { createDatabasePool } from '@anyko/database';

import { createDocumentAgents } from '../../../../packages/backend/src/modules/agents/infrastructure/mastra';
import { completionStream } from '../../../../packages/backend/tests/support/completion-stream';

const requestBody = z.object({
  messages: z.array(z.object({ role: z.string(), content: z.unknown() })),
  tools: z.array(z.object({ function: z.object({ name: z.string() }) })),
});

const draftMessage = z.object({
  context: z.looseObject({
    draftMode: z.literal('fill'),
    materialTypes: z.array(z.object({ key: z.string() })),
    sources: z.array(z.object({ filename: z.string(), id: z.uuid() })),
  }),
});

export function checklistPilotAgent(
  pool: ReturnType<typeof createDatabasePool>,
) {
  let calls = 0;
  const agents = createDocumentAgents({
    pool,
    fetch: Object.assign(
      async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const request = new Request(url, init);
        expect(new URL(request.url).hostname).toBe('fixture.invalid');
        if (!request.url.endsWith('/chat/completions'))
          return Response.json({ context_length: 262144 });
        calls++;
        const { messages, tools } = requestBody.parse(await request.json());
        const turn = messages.find(({ role }) => role === 'user');
        const { context } = draftMessage.parse(
          JSON.parse(z.string().parse(turn?.content)),
        );
        expect(context).not.toHaveProperty('checklist');
        expect(context).not.toHaveProperty('checklistRequirements');
        expect(context.materialTypes.map(({ key }) => key)).toContain('snils');
        const pdf = context.sources.find(
          ({ filename }) => filename === 'fixture.pdf',
        );
        const photo = context.sources.find(
          ({ filename }) => filename === 'scan.png',
        );
        if (!pdf || !photo) throw new Error('MISSING_FIXTURE_SOURCE');
        const call = (name: string, args: object) => {
          expect(tools.map(({ function: tool }) => tool.name)).toContain(name);
          return {
            id: crypto.randomUUID(),
            type: 'function',
            function: { name, arguments: JSON.stringify(args) },
          };
        };
        const toolCalls = (() => {
          if (calls === 1)
            return [
              call('readFragment', {
                documentId: pdf.id,
                fragmentId: 'pdf.2.snils',
                materialFindings: [
                  {
                    requirementKey: 'passport',
                    documentId: pdf.id,
                    page: 0,
                  },
                  {
                    requirementKey: 'passport',
                    documentId: pdf.id,
                    fragmentId: 'pdf.2.snils',
                  },
                ],
              }),
              call('readFragment', {
                documentId: pdf.id,
                fragmentId: 'pdf.6.debt',
              }),
              call('readFragment', {
                documentId: photo.id,
                fragmentId: 'photo.1',
              }),
            ];
          if (calls === 2)
            return [
              call('applyDraftOperations', {
                changes: [
                  {
                    field: 'lastName',
                    value: 'Тестова',
                    evidence: [
                      {
                        documentId: pdf.id,
                        fragmentId: 'pdf.2.snils',
                        quote: 'Тестова',
                      },
                    ],
                  },
                ],
                materialFindings: [
                  {
                    requirementKey: 'snils',
                    documentId: pdf.id,
                    fragmentId: 'pdf.2.snils',
                  },
                  { requirementKey: 'snils', documentId: photo.id },
                  {
                    requirementKey: 'debt-certificate',
                    documentId: pdf.id,
                    page: 6,
                  },
                  { requirementKey: 'inn', documentId: crypto.randomUUID() },
                  {
                    requirementKey: 'passport',
                    documentId: pdf.id,
                    fragmentId: 'nonexistent',
                  },
                  {
                    requirementKey: 'passport',
                    documentId: pdf.id,
                    fragmentId: 'pdf.2.snils',
                    page: 6,
                  },
                  { requirementKey: 'passport', documentId: pdf.id, page: 12 },
                  { requirementKey: 'passport', documentId: pdf.id },
                ],
              }),
            ];
          expect(calls).toBe(3);
          return [];
        })();
        return completionStream({
          id: crypto.randomUUID(),
          created: 1,
          model: 'fixture',
          choices: [
            {
              index: 0,
              message: toolCalls.length
                ? { role: 'assistant', tool_calls: toolCalls }
                : { role: 'assistant', content: 'Проверены исходники.' },
              finish_reason: toolCalls.length ? 'tool_calls' : 'stop',
            },
          ],
          usage: { prompt_tokens: 7, completion_tokens: 9 },
        });
      },
      { preconnect: fetch.preconnect },
    ),
  });
  return { agents, calls: () => calls };
}
