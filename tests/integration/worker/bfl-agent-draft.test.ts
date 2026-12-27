import { expect, test } from 'bun:test';

import { z } from 'zod';

import { createDatabase, createDatabasePool } from '@anyko/database';
import { createLogger } from '@anyko/logger';
import { startJobWorker } from '@anyko/worker/queues';

import { createDocumentAgents } from '../../../packages/backend/src/modules/agents/infrastructure/mastra';
import { createBackend } from '../../../packages/backend/src/runtime';
import { publishRegisteredPackages } from '../../../packages/backend/src/runtime/publish-packages';
import { completionStream } from '../../../packages/backend/tests/support/completion-stream';
import { memberScope } from '../../../packages/backend/tests/support/scope';

import {
  balanceFragmentId,
  balanceQuote,
  verifyAddressedDraftDetachment,
} from './scenarios/agent-draft-address';
import { verifyManualScalarDetachment } from './scenarios/agent-draft-manual-scalar';
import {
  amountFragmentId,
  amountQuote,
  creditorCorrectionFragmentId,
  creditorCorrectionQuote,
  creditorFragmentId,
  creditorQuote,
  longBalanceQuote,
  numberFragmentId,
  numberQuote,
  paymentFragmentId,
  paymentQuote,
  tableBalanceFragmentId,
  tableBalanceQuote,
  verifySequentialDraftDetachment,
} from './scenarios/agent-draft-two-sources';
import { integrationConfig } from './support/composition';
import { withWorkerTestDatabase } from './support/isolated-database';
import { fixtureWorkApp } from './support/work-app';

const requestBody = z.object({
  messages: z.array(z.object({ role: z.string(), content: z.unknown() })),
  tools: z
    .array(z.object({ function: z.object({ name: z.string() }) }))
    .optional(),
});

test.each([
  'chat',
  'analysis',
  'address',
  'overwritten',
  'excluded',
  'two sources',
  'question',
] as const)(
  'a v16 %s turn publishes valid independent changes as one revision',
  (mode) =>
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
        let sourceId: string | undefined;
        const firstQuote = 'Получатель корреспонденции: Семён';
        const lastQuote = 'Фамилия должника: Лабораторный';
        const passportQuote = 'Паспорт 11 22 333444';
        const fragment = (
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
        const fragments = [
          fragment('first.1', firstQuote, 'native', 1),
          fragment('last.2', lastQuote, 'native', 2),
          fragment('scan.3', passportQuote, 'ocr', 3),
          fragment(
            balanceFragmentId,
            mode === 'two sources' ? longBalanceQuote : balanceQuote,
            'native',
            4,
          ),
          fragment(creditorFragmentId, creditorQuote, 'native', 5),
          fragment(amountFragmentId, amountQuote, 'native', 6),
          fragment(numberFragmentId, numberQuote, 'native', 7),
          fragment(paymentFragmentId, paymentQuote, 'native', 9),
          fragment(tableBalanceFragmentId, tableBalanceQuote, 'native', 10),
          fragment(
            creditorCorrectionFragmentId,
            creditorCorrectionQuote,
            'native',
            8,
          ),
        ];
        let proposed = [
          { changes: [{ field: 'firstName', value: 'Семён' }] },
          { changes: [{ field: 'lastName', value: 'Лабораторный' }] },
        ] as { changes: Record<string, unknown>[] }[];
        let outcomeCodes = ['applied', 'applied'];
        let observedOutcomes: string[] | undefined;
        const agents = createDocumentAgents({
          pool,
          fetch: Object.assign(
            async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
              const request = new Request(url, init);
              expect(new URL(request.url).hostname).toBe('fixture.invalid');
              if (!request.url.endsWith('/chat/completions'))
                return Response.json({ context_length: 262144 });
              const body = requestBody.parse(await request.json());
              const received = body.messages.some(
                ({ role }) => role === 'tool',
              );
              const name = 'applyDraftOperations';
              expect(
                body.tools?.map(({ function: tool }) => tool.name),
              ).toContain(name);
              if (received) {
                await whenFinishing?.();
                observedOutcomes = body.messages
                  .filter(({ role }) => role === 'tool')
                  .map(({ content }) => JSON.stringify(content));
              }
              const calls = received
                ? []
                : proposed.map((operation) => ({
                    id: crypto.randomUUID(),
                    type: 'function',
                    function: { name, arguments: JSON.stringify(operation) },
                  }));
              return completionStream({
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
              });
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
              parseDocument: () =>
                Promise.resolve({
                  markdown: fragments.map(({ text }) => text).join('\n'),
                  processorVersion: 'fixture',
                  images: [],
                  fragmentCatalog: { version: 1, truncated: false, fragments },
                }),
              eraseAttempt: () => Promise.resolve(),
            },
          },
        });
        let worker: Awaited<ReturnType<typeof startJobWorker>> | undefined;
        try {
          await publishRegisteredPackages(db);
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
          if (mode !== 'chat') {
            const source = await api.workHttp.intake.uploadDocument(scope, {
              workId,
              filename: 'Синтетический.pdf',
              bytes: new TextEncoder().encode('%PDF-1.7\nSynthetic'),
              correlationId: crypto.randomUUID(),
              requestKey: crypto.randomUUID(),
            });
            sourceId = source.id;
            for (let retry = 0; retry < 150; retry++) {
              const view = await read();
              if (
                view.documents.some(
                  ({ id, status }) => id === sourceId && status === 'succeeded',
                )
              )
                break;
              if (retry === 149) throw new Error('DRAFT_SOURCE_NOT_READY');
              await Bun.sleep(50);
            }
            const evidence = (fragmentId: string, quote: string) => [
              { documentId: sourceId, fragmentId, quote },
            ];
            proposed = [
              {
                changes: [
                  {
                    field: 'firstName',
                    value: 'Семён',
                    evidence: evidence('first.1', firstQuote),
                  },
                ],
              },
              {
                changes: [
                  {
                    field: 'lastName',
                    value: 'Лабораторный',
                    evidence: evidence('last.2', lastQuote),
                  },
                ],
              },
              {
                changes: [
                  {
                    field: 'middleName',
                    value: 'Семёнович',
                    evidence: evidence('first.1', firstQuote),
                  },
                  {
                    field: 'birthDate',
                    value: '31.02.2026',
                    evidence: evidence('first.1', firstQuote),
                  },
                ],
              },
              {
                changes: [
                  {
                    field: 'majorTransactionsAnswer',
                    value: 'yes',
                    evidence: evidence('first.1', firstQuote),
                  },
                ],
              },
              {
                changes: [
                  {
                    field: 'documentNumber',
                    value: '11 22 333444',
                    evidence: evidence('scan.3', passportQuote),
                  },
                ],
              },
              {
                changes: [
                  {
                    field: 'debts',
                    rowId: 'new:registry',
                    column: 'name',
                    value: 'Синтетический кредитор',
                    evidence: evidence(creditorFragmentId, creditorQuote),
                  },
                  {
                    field: 'debts',
                    rowId: 'new:registry',
                    column: 'creditorLegalName',
                    value: 'Полное наименование без проверки',
                    evidence: evidence(creditorFragmentId, creditorQuote),
                  },
                ],
              },
              {
                changes: [
                  {
                    field: 'submittedAttachments',
                    value: [
                      {
                        documentId: sourceId,
                        description: 'Синтетическая справка',
                      },
                    ],
                    evidence: evidence(creditorFragmentId, creditorQuote),
                  },
                ],
              },
            ];
            outcomeCodes = [
              'applied',
              'applied',
              'INVALID_FORMAT',
              'ADDRESS_NOT_ALLOWED',
              'SCAN_REPEAT_REQUIRED',
              'ADDRESS_NOT_ALLOWED',
              'ADDRESS_NOT_ALLOWED',
            ];
          }
          if (
            mode === 'address' ||
            mode === 'overwritten' ||
            mode === 'excluded' ||
            mode === 'two sources' ||
            mode === 'question'
          ) {
            if (!sourceId) throw new Error('DRAFT_SOURCE_MISSING');
            const verify =
              mode === 'two sources'
                ? verifySequentialDraftDetachment
                : verifyAddressedDraftDetachment;
            await verify({
              api,
              app: fixtureWorkApp(api, logger, workspaceId, userId),
              scope,
              workId,
              sourceId,
              followUp:
                mode === 'overwritten' ||
                mode === 'excluded' ||
                mode === 'question'
                  ? mode
                  : undefined,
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
            return;
          }
          const before = await read();
          whenFinishing = async () => {
            const during = await read();
            expect(during.work.revision).toBe(before.work.revision);
            expect(during.facts.values.firstName).toBeNull();
            if (mode === 'analysis') {
              const release = await api.workHttp.generation
                .startGeneration(scope, {
                  workId,
                  revision: during.work.revision,
                  correlationId: crypto.randomUUID(),
                  ...(during.fillingContext && {
                    referenceDate: during.fillingContext.referenceDate,
                  }),
                })
                .then(
                  () => null,
                  (error: unknown) => error,
                );
              expect(release).toMatchObject({ code: 'WORK_BUSY' });
            }
          };
          const correlationId = crypto.randomUUID();
          const runId =
            mode === 'chat'
              ? (
                  await api.workHttp.chat.send(scope, {
                    workId,
                    correlationId,
                    userText: 'Укажи имя Семён и фамилию Лабораторный.',
                    mode: 'edit',
                  })
                ).runId
              : await api.workHttp.intake.analyzeWork(scope, {
                  workId,
                  correlationId,
                });
          async function finished(id: string) {
            for (let retry = 0; retry < 150; retry++) {
              const timeline = await api.workHttp.chat.list(scope, {
                workId,
                page: 1,
                pageSize: 15,
              });
              const result = timeline.items.find((item) => item.runId === id);
              if (result && !['queued', 'running'].includes(result.status)) {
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
          const result = await finished(runId);
          expect(result.status).toBe(mode === 'chat' ? 'succeeded' : 'partial');
          const after = await read();
          expect(after.work.revision).toBe(before.work.revision + 1);
          expect(after.facts.values).toMatchObject({
            firstName: 'Семён',
            lastName: 'Лабораторный',
            middleName: null,
            documentNumber: null,
            majorTransactionsAnswer: null,
            debts: null,
            submittedAttachments: null,
          });
          if (mode === 'analysis') {
            expect(
              after.facts.questions?.some(
                ({ field }) => field === 'documentNumber',
              ),
            ).toBe(true);
            expect(
              after.facts.candidates.find(({ field }) => field === 'firstName'),
            ).toMatchObject({
              value: 'Семён',
              evidence: [
                {
                  quote: firstQuote,
                  documentId: sourceId,
                  fragment: { id: 'first.1' },
                },
              ],
            });
            if (!sourceId) throw new Error('DRAFT_SOURCE_MISSING');
            await verifyManualScalarDetachment({
              api,
              scope,
              workId,
              sourceId,
            });
          }
        } finally {
          await worker?.stop();
          await backend.stop();
          await api.stop();
          await db.$disconnect();
          await pool.end().catch(() => {});
        }
      },
    ),
  30000,
);
