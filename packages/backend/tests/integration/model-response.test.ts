import { expect, test } from 'bun:test';

import { z } from 'zod';

import { createDatabase, createDatabasePool } from '@anyko/database';
import type { ProviderCallObserver } from '@anyko/llm';

import { createDocumentAgents } from '../../src/modules/agents/infrastructure/mastra';
import { createAgentSessionStore } from '../../src/modules/agents/infrastructure/session-store';
import { ConnectionErrors } from '../../src/modules/connections';
import { emptyFacts } from '../../src/modules/facts';
import { bflAgentPolicy } from '../../src/profiles/bfl/agent-policy';
import { publishRegisteredPackages } from '../../src/runtime/publish-packages';
import { completionStream } from '../support/completion-stream';

const endpoint = 'https://fixture.invalid/v1';
const encoder = new TextEncoder();
const envelope = { id: 'fixture', created: 1, model: 'fixture' };
const connection = { id: 'fixture', baseURL: endpoint, apiKey: 'fixture' };
const newId = () => crypto.randomUUID();
const unused = () => Promise.reject(new Error('UNEXPECTED_TOOL'));

function chatInput() {
  return {
    mode: 'edit' as const,
    policy: bflAgentPolicy,
    connection,
    modelId: 'fixture',
    fields: [],
    facts: emptyFacts([]),
    documents: [],
    listSourceImages: () => Promise.resolve([]),
    readSource: unused,
    assertCurrent: () => Promise.resolve(),
    previousContext: null,
    messages: [],
    userText: 'Измени имя и ИНН.',
    appliedFields: [],
    writeField: unused,
    signal: AbortSignal.timeout(10_000),
  };
}

function frame(delta: object, finish_reason: string | null = null) {
  return encoder.encode(
    `data: ${JSON.stringify({ ...envelope, choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
  );
}

function write(index: number, field: string, value: string) {
  return {
    index,
    id: `write-${String(index)}`,
    type: 'function',
    function: {
      name: 'setWorkField',
      arguments: JSON.stringify({ field, value }),
    },
  };
}

test.each([
  'complete',
  'interrupted',
  'done-without-finish',
  'history-failed',
] as const)(
  'chat releases actions only after recording the complete provider response (%s)',
  async (ending) => {
    const pool = createDatabasePool(
      z.url().parse(process.env.TEST_DATABASE_URL),
    );
    const continuation = Promise.withResolvers<undefined>();
    const provisionalText = Promise.withResolvers<undefined>();
    const preview = 'обрабатываю';
    const tools = [
      write(0, 'personName', 'Анна'),
      write(1, 'personInn', '123456789012'),
    ];
    const actions: string[] = [];
    const recorded: {
      output: string | null;
      status: string;
      inputTokens: number | null;
    }[] = [];
    const recordedAtExecution: (string | null | undefined)[] = [];
    let requests = 0;
    const agents = createDocumentAgents({
      pool,
      fetch: Object.assign(
        (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
          const request = new Request(url, init);
          if (request.url !== `${endpoint}/chat/completions`)
            return Promise.resolve(Response.json({ context_length: 262144 }));
          if (++requests > 1)
            return Promise.resolve(
              completionStream({
                ...envelope,
                choices: [
                  {
                    index: 0,
                    message: { content: 'Готово' },
                    finish_reason: 'stop',
                  },
                ],
              }),
            );
          return Promise.resolve(
            new Response(
              new ReadableStream({
                async start(controller) {
                  controller.enqueue(
                    frame({ role: 'assistant', content: preview }),
                  );
                  controller.enqueue(frame({ tool_calls: [tools[0]] }));
                  await continuation.promise;
                  if (ending === 'complete' || ending === 'history-failed') {
                    controller.enqueue(frame({ tool_calls: [tools[1]] }));
                    controller.enqueue(frame({}, 'tool_calls'));
                  }
                  controller.enqueue(
                    encoder.encode(
                      'data: {"choices":[],"usage":{"prompt_tokens":12}}\n\n',
                    ),
                  );
                  if (ending !== 'interrupted') {
                    controller.enqueue(encoder.encode('data: [DONE]\n\n'));
                  }
                  controller.close();
                },
              }),
              { headers: { 'content-type': 'text/event-stream' } },
            ),
          );
        },
        { preconnect: fetch.preconnect },
      ),
    });
    const result = agents.chat({
      ...chatInput(),
      observe: () =>
        Promise.resolve({
          finish: ({ output, status, inputTokens }) => {
            if (ending === 'history-failed')
              return Promise.reject(new Error('HISTORY_UNAVAILABLE'));
            recorded.push({ output, status, inputTokens });
            return Promise.resolve();
          },
          release: () => Promise.resolve(),
        }),
      onDelta: ({ text }) => {
        if (text === preview) provisionalText.resolve(undefined);
      },
      writeField: ({ field, value }, toolId) => {
        actions.push(toolId);
        recordedAtExecution.push(recorded[0]?.output);
        return Promise.resolve({
          field,
          before: null,
          after: value,
          revision: 1,
        });
      },
    });
    const outcome = result.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    try {
      await Promise.race([provisionalText.promise, result]);
      continuation.resolve(undefined);
      if (ending === 'complete') {
        expect(await outcome).toMatchObject({
          value: { answer: 'обрабатываюГотово' },
        });
        expect(actions.sort()).toEqual(['write-0', 'write-1']);
        for (const response of recordedAtExecution) {
          expect(response).toContain('обрабатываю');
          expect(response).toContain('write-0');
          expect(response).toContain('write-1');
        }
      } else {
        const code =
          ending === 'history-failed'
            ? 'LLM_HISTORY_UNAVAILABLE'
            : 'LLM_INVALID_RESPONSE';
        expect(await outcome).toMatchObject({ error: { code } });
        expect(actions).toEqual([]);
        expect(recorded).toEqual(
          ending === 'history-failed'
            ? []
            : [{ output: null, status: 'failed', inputTokens: 12 }],
        );
        expect(requests).toBe(1);
      }
    } finally {
      continuation.resolve(undefined);
      await outcome;
      await agents.stop();
      await pool.end();
    }
  },
);

test.each(['limit', 'revocation', 'reservation'] as const)(
  'provider admission applies to each vision request and retry (%s)',
  async (condition) => {
    const pool = createDatabasePool(
      z.url().parse(process.env.TEST_DATABASE_URL),
    );
    const db = createDatabase(pool);
    const workspaceId = newId();
    const workId = newId();
    const runId = newId();
    const ref = { workspaceId, workId, runId };
    const initialRequest = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    const attempts: string[] = [];
    let revoked = false;
    const store = () =>
      createAgentSessionStore(
        db,
        newId,
        undefined,
        condition === 'revocation' ? undefined : 1,
      );
    const agents = createDocumentAgents({
      pool,
      fetch: Object.assign(
        async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
          const request = new Request(url, init);
          if (request.url !== `${endpoint}/chat/completions`)
            return Response.json({ context_length: 262144 });
          const body = await request.text();
          attempts.push(body.includes('fixture-vision') ? 'vision' : 'chat');
          if (attempts.length > 1) throw new Error('UNEXPECTED_PHYSICAL_CALL');
          initialRequest.resolve(undefined);
          await release.promise;
          return Response.json(
            {
              error: { message: 'Retry fixture' },
              usage: {
                prompt_tokens: 7,
                prompt_tokens_details: { cached_tokens: 3 },
              },
            },
            { status: 429, headers: { 'retry-after': '0' } },
          );
        },
        { preconnect: fetch.preconnect },
      ),
    });
    let chat: Promise<unknown> | undefined;
    try {
      await publishRegisteredPackages(db);
      await db.anykoWorkspace.create({
        data: { id: workspaceId, name: 'Synthetic budget' },
      });
      await db.work.create({
        data: {
          id: workId,
          workspaceId,
          packageVersion: 'bfl-bankruptcy-v12',
          title: 'Synthetic budget',
          createdBy: 'fixture',
        },
      });
      await db.run.create({
        data: {
          id: runId,
          workspaceId,
          workId,
          kind: 'work.analysis',
          initiatedBy: 'fixture',
          correlationId: newId(),
          inputRevision: 0,
          documentIds: [],
          modelSnapshot: {},
        },
      });
      const { id: sessionId } = await store().ensure(workspaceId, workId);
      const assertCurrent = () =>
        revoked
          ? Promise.reject(new ConnectionErrors.Failure('CONNECTION_REVOKED'))
          : Promise.resolve();
      const observe = (stage: 'chat' | 'vision'): ProviderCallObserver => {
        const reserve = store()
          .history.record({ ...ref, sessionId })
          .observe({
            stage,
            interactionId: newId(),
            provider: 'fixture',
            model: stage === 'vision' ? 'fixture-vision' : 'fixture',
            ...(stage === 'vision' && { imagePath: 'images/fixture.png' }),
          });
        return async (...args) => {
          const reservation = await reserve(...args);
          if (condition === 'reservation' && stage === 'chat') revoked = true;
          return reservation;
        };
      };
      const vision = () =>
        agents.describe({
          assertCurrent,
          observe: observe('vision'),
          connection,
          modelId: 'fixture-vision',
          threadId: newId(),
          resource: workId,
          bytes: new Uint8Array([0]),
          mediaType: 'image/png',
          signal: AbortSignal.timeout(10_000),
        });
      const chatResult = agents.chat({
        ...chatInput(),
        assertCurrent,
        observe: observe('chat'),
      });
      chat = chatResult.catch((error: unknown) => error);
      if (condition === 'reservation') {
        release.resolve(undefined);
        expect(await chat).toMatchObject({ code: 'CONNECTION_REVOKED' });
        expect(attempts).toEqual([]);
        expect((await store().history.read(ref, 1, 10))?.runUsage.calls).toBe(
          0,
        );

        revoked = false;
        expect(await vision().catch((error: unknown) => error)).toMatchObject({
          code: 'LLM_PROVIDER_CALL_LIMIT',
        });
        expect(attempts).toEqual(['vision']);
        return;
      }
      await Promise.race([initialRequest.promise, chatResult]);
      revoked = condition === 'revocation';
      const expectedCode =
        condition === 'limit'
          ? 'LLM_PROVIDER_CALL_LIMIT'
          : 'CONNECTION_REVOKED';
      expect(await vision().catch((error: unknown) => error)).toMatchObject({
        code: expectedCode,
      });
      release.resolve(undefined);
      expect(await chat).toMatchObject({ code: expectedCode });
      expect(await vision().catch((error: unknown) => error)).toMatchObject({
        code: expectedCode,
      });
      expect(attempts).toEqual(['chat']);
      const history = await store().history.read(ref, 1, 10);
      expect(history?.runUsage).toMatchObject({
        calls: 1,
        inputTokens: 7,
        cachedInputTokens: 3,
        outputTokens: null,
        unknownOutputCalls: 1,
      });
      expect(history?.items).toMatchObject([
        {
          kind: 'provider',
          status: 'failed',
          provider: 'fixture',
          model: 'fixture',
          errorCode: 'HTTP_429',
          inputTokens: 7,
          cachedInputTokens: 3,
          outputTokens: null,
          reasoningTokens: null,
        },
      ]);
      expect(history?.items[0]?.durationMs).toBeGreaterThanOrEqual(0);
    } finally {
      release.resolve(undefined);
      await chat;
      await db.work.deleteMany({ where: { workspaceId, id: workId } });
      await db.anykoWorkspace.deleteMany({ where: { id: workspaceId } });
      await agents.stop();
      await db.$disconnect();
      await pool.end();
    }
  },
  25_000,
);
