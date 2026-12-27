import { expect } from 'bun:test';

import { z } from 'zod';

import { createDatabase, createDatabasePool } from '@anyko/database';
import { createLogger } from '@anyko/logger';
import { startJobWorker } from '@anyko/worker/queues';

import { createDocumentAgents } from '../../../../packages/backend/src/modules/agents/infrastructure/mastra';
import type { SourceFragment } from '../../../../packages/backend/src/modules/documents';
import type { WorkId } from '../../../../packages/backend/src/platform/ids';
import type { WorkspaceScope } from '../../../../packages/backend/src/platform/scope/workspace-scope';
import { createBackend } from '../../../../packages/backend/src/runtime';
import type { ApiBackend } from '../../../../packages/backend/src/runtime';
import { publishRegisteredPackages } from '../../../../packages/backend/src/runtime/publish-packages';
import { completionStream } from '../../../../packages/backend/tests/support/completion-stream';
import { memberScope } from '../../../../packages/backend/tests/support/scope';

import { integrationConfig } from './composition';
import { withWorkerTestDatabase } from './isolated-database';
import { fixtureWorkApp } from './work-app';

type FixtureToolCall = { name: string; args: Record<string, unknown> };

const requestBody = z.object({
  stream: z.boolean().optional(),
  messages: z.array(
    z.object({
      role: z.string(),
      content: z.unknown(),
      tool_call_id: z.string().optional(),
      tool_calls: z.array(z.object({ id: z.string() })).nullish(),
    }),
  ),
  tools: z
    .array(z.object({ function: z.object({ name: z.string() }) }))
    .optional(),
});

export const bflDraftFragment = (
  id: string,
  text: string,
  origin: 'native' | 'ocr',
  page: number,
) => ({
  id,
  kind: 'text' as const,
  origin,
  text,
  position: { type: 'pdf' as const, page },
});

export interface BflDraftFixture {
  api: ApiBackend;
  app: ReturnType<typeof fixtureWorkApp>;
  scope: WorkspaceScope;
  workId: WorkId;
  upload: (filename?: string) => Promise<string>;
  configure: (
    operations: { changes: Record<string, unknown>[] }[],
    outcomes: string[],
  ) => void;
  checkingDraft: (check: () => Promise<void>) => void;
  finished: (runId: string) => Promise<{ status: string }>;
}

export function withBflDraftAgent(
  fragments: readonly SourceFragment[] | (() => readonly SourceFragment[]),
  run: (fixture: BflDraftFixture) => Promise<void>,
  script?: {
    context: number;
    prompt?: number;
    markdown?: string;
    truncated?: boolean;
    failCoverageDelivery?: boolean;
    draftMaxModelCalls?: number;
    draftMaxReads?: number;
    maxProviderCalls?: number;
    calculationImage?: string;
    question?: boolean;
    calls(
      body: z.infer<typeof requestBody>,
    ): FixtureToolCall[] | Promise<FixtureToolCall[]>;
  },
) {
  return () =>
    withWorkerTestDatabase(
      process.env.TEST_DATABASE_URL,
      'bfl_agent_draft',
      async (databaseUrl) => {
        const redisUrl = z.url().parse(process.env.TEST_REDIS_URL);
        const pool = createDatabasePool(databaseUrl);
        const db = createDatabase(pool);
        const workspaceId = crypto.randomUUID();
        const userId = crypto.randomUUID();
        const scope = memberScope(workspaceId, userId);
        let whenFinishing: (() => Promise<void>) | undefined;
        let proposed: { changes: Record<string, unknown>[] }[] = [];
        let outcomeCodes: string[] = [];
        let observedOutcomes: string[] | undefined;
        const agents = createDocumentAgents({
          pool,
          draftMaxModelCalls: script?.draftMaxModelCalls,
          draftMaxReads: script?.draftMaxReads,
          ...(script?.calculationImage && {
            calculation: { image: script.calculationImage, timeoutMs: 5000 },
          }),
          fetch: Object.assign(
            async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
              const request = new Request(url, init);
              expect(new URL(request.url).hostname).toBe('fixture.invalid');
              if (!request.url.endsWith('/chat/completions'))
                return Response.json({
                  context_length: script?.context ?? 262144,
                  max_prompt_tokens: script?.prompt,
                });
              const body = requestBody.parse(await request.json());
              const received = body.messages.some(
                ({ role }) => role === 'tool',
              );
              const name = 'applyDraftOperations';
              if (!script?.question)
                expect(
                  body.tools?.map(({ function: tool }) => tool.name),
                ).toContain(name);
              if (received) {
                await whenFinishing?.();
                observedOutcomes = body.messages
                  .filter(({ role }) => role === 'tool')
                  .map(({ content }) => JSON.stringify(content));
              }
              const planned = script
                ? await script.calls(body)
                : received
                  ? []
                  : proposed.map((args) => ({ name, args }));
              const calls = planned.map(({ name, args }) => ({
                id: crypto.randomUUID(),
                type: 'function',
                function: { name, arguments: JSON.stringify(args) },
              }));
              const response = {
                id: crypto.randomUUID(),
                created: 1,
                model: 'fixture',
                choices: [
                  {
                    index: 0,
                    message: calls.length
                      ? { role: 'assistant', tool_calls: calls }
                      : { role: 'assistant', content: 'Подготовил изменения.' },
                    finish_reason: calls.length ? 'tool_calls' : 'stop',
                  },
                ],
                usage: { prompt_tokens: 10, completion_tokens: 5 },
              };
              return body.stream
                ? completionStream(response)
                : Response.json(response);
            },
            { preconnect: fetch.preconnect },
          ),
        });
        const logger = createLogger(
          {
            service: 'api',
            environment: 'test',
            release: 'draft-operations',
            level: 'error',
          },
          { write: () => {} },
        );
        const config = integrationConfig({ databaseUrl, redisUrl });
        if (config.worker && script?.maxProviderCalls !== undefined)
          config.worker.modelMaxProviderCalls = script.maxProviderCalls;
        const files = new Map<string, Uint8Array>();
        const storage = {
          exists: (key: string) => Promise.resolve(files.has(key)),
          get: (key: string) =>
            Promise.resolve(files.get(key) ?? new Uint8Array()),
          put: (key: string, value: Uint8Array) => {
            files.set(key, value);
            return Promise.resolve();
          },
          delete: (key: string) => {
            files.delete(key);
            return Promise.resolve();
          },
        };
        const api = createBackend(config, {
          logger,
          role: 'api',
          packageCatalog: 'published',
          dependencies: { storage },
        });
        const backend = createBackend(config, {
          logger,
          role: 'worker',
          packageCatalog: 'published',
          dependencies: {
            agents,
            storage,
            parser: {
              parseDocument: () => {
                const parsed =
                  typeof fragments === 'function' ? fragments() : fragments;
                return Promise.resolve({
                  markdown:
                    script?.markdown ??
                    parsed.map(({ text }) => text).join('\n'),
                  processorVersion: 'fixture',
                  images: [],
                  fragmentCatalog: {
                    version: 1,
                    truncated: script?.truncated ?? false,
                    fragments: [...parsed],
                  },
                });
              },
              eraseAttempt: () => Promise.resolve(),
            },
          },
        });
        let worker: Awaited<ReturnType<typeof startJobWorker>> | undefined;
        try {
          await publishRegisteredPackages(db);
          if (script?.failCoverageDelivery) {
            await pool.query(`
              CREATE FUNCTION fail_coverage_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
              BEGIN
                IF NEW.stage = 'source-coverage' THEN
                  RAISE EXCEPTION 'fixture cannot save coverage delivery';
                END IF;
                RETURN NEW;
              END;
              $$;
              CREATE TRIGGER fail_coverage_delivery BEFORE UPDATE ON "RunStep"
              FOR EACH ROW EXECUTE FUNCTION fail_coverage_delivery();
            `);
          }
          await api.ready();
          await backend.ready();
          worker = await startJobWorker(backend.jobs, {
            prefix: 'test-draft-' + workspaceId,
          });
          await db.anykoWorkspace.create({
            data: { id: workspaceId, name: 'Synthetic draft' },
          });
          await db.user.create({
            data: {
              id: userId,
              name: 'Fixture',
              email: 'draft@example.test',
              emailVerified: true,
            },
          });
          await db.membership.create({
            data: { userId, workspaceId, role: 'owner' },
          });
          await api.workHttp.settings.save(scope, {
            baseURL: 'https://fixture.invalid/v1',
            extractionModel: 'fixture',
            visionModel: 'fixture',
            apiKey: crypto.randomUUID(),
          });
          const workId = await api.workHttp.intake.createWork(scope, {
            packageVersion: 'bfl-bankruptcy-v16',
            title: 'Пилотный черновик',
          });

          const read = () => api.workHttp.views.get(scope, workId);
          async function upload(filename = 'Синтетический.pdf') {
            const source = await api.workHttp.intake.uploadDocument(scope, {
              workId,
              filename,
              bytes: new TextEncoder().encode(
                '%PDF-1.7\nSynthetic ' + filename,
              ),
              correlationId: crypto.randomUUID(),
              requestKey: crypto.randomUUID(),
            });
            for (let retry = 0; retry < 150; retry++) {
              const view = await read();
              if (
                view.documents.some(
                  ({ id, status }) =>
                    id === source.id && status === 'succeeded',
                )
              )
                return source.id;
              await Bun.sleep(50);
            }
            throw new Error('DRAFT_SOURCE_NOT_READY');
          }
          async function finished(id: string) {
            for (let retry = 0; retry < 150; retry++) {
              const timeline = await api.workHttp.chat.list(scope, {
                workId,
                page: 1,
                pageSize: 15,
              });
              const result = timeline.items.find((item) => item.runId === id);
              if (result && !['queued', 'running'].includes(result.status)) {
                if (script) return result;
                expect(observedOutcomes).toHaveLength(outcomeCodes.length);
                for (const code of new Set(outcomeCodes)) {
                  expect(
                    observedOutcomes?.filter((outcome) =>
                      outcome.includes(code),
                    ),
                  ).toHaveLength(
                    outcomeCodes.filter((other) => other === code).length,
                  );
                }
                return result;
              }
              await Bun.sleep(50);
            }
            throw new Error('DRAFT_RUN_NOT_FINISHED');
          }

          await run({
            api,
            app: fixtureWorkApp(api, logger, workspaceId, userId),
            scope,
            workId,
            upload,
            finished,
            configure(operations, outcomes) {
              proposed = operations;
              outcomeCodes = outcomes;
              observedOutcomes = undefined;
            },
            checkingDraft(check) {
              whenFinishing = check;
            },
          });
        } finally {
          await worker?.stop();
          await backend.stop();
          await api.stop();
          await db.$disconnect();
          await pool.end().catch(() => {});
        }
      },
    );
}
