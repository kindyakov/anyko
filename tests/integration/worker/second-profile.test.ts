import { expect, mock, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { strFromU8, strToU8, unzipSync } from 'fflate';
import { z } from 'zod';

import { createDatabase, createDatabasePool } from '@anyko/database';
import { createLogger } from '@anyko/logger';
import { startJobWorker } from '@anyko/worker/queues';

import {
  brandFileId,
  brandGenerationId,
} from '../../../packages/backend/src/platform/ids';
import { bflProfile } from '../../../packages/backend/src/profiles/bfl/profile';
import { completionStream } from '../../../packages/backend/tests/support/completion-stream';
import { integrationConfig } from '../../../packages/backend/tests/support/composition';
import { memberScope } from '../../../packages/backend/tests/support/scope';

import { withWorkerTestDatabase } from './support/isolated-database';
import {
  claimRequirement,
  publishFixture,
  secondProfile,
  sourceFields,
} from './support/second-profile';

const source = Object.values(sourceFields)
  .map(([label, value]) => `${label}: ${value}`)
  .join('\n');
const modelRequest = z.object({
  messages: z.array(z.object({ role: z.string(), content: z.unknown() })),
  tools: z.array(z.object({ function: z.object({ name: z.string() }) })),
});
const analysisInput = z.object({
  step: z.object({
    key: z.enum(['claim-details', 'claim-review']),
    fields: z.array(z.object({ key: z.string() })),
  }),
  documents: z.array(z.object({ id: z.uuid() })).nonempty(),
});
const checklistInput = z.object({
  requirements: z.array(z.object({ key: z.string() })),
  documents: analysisInput.shape.documents,
});
const checklistQuote = sourceFields.plaintiffInn.join(': ');

test('second profile processes both private packages through the worker to DOCX', async () => {
  const base = z.url().parse(process.env.TEST_DATABASE_URL);
  const dbUrl = new URL(base);
  if (
    !['localhost', '127.0.0.1'].includes(dbUrl.hostname) ||
    !/^\/anyko_test(?:_[a-z0-9_]+)?$/.test(dbUrl.pathname)
  )
    throw new Error('Loopback anyko_test TEST_DATABASE_URL required');
  const redisUrl = z.url().parse(process.env.TEST_REDIS_URL);
  const root = await mkdtemp(
    fileURLToPath(new URL('../.second-profile-', import.meta.url)),
  );
  try {
    const fixture = secondProfile(root);
    for (const { bytes, filename } of fixture.packages)
      await writeFile(join(root, filename), bytes);
    // Replace only the bootstrap list in this test process, before either registry is loaded.
    await mock.module(
      '../../../packages/backend/src/profiles/registered-profiles',
      () => ({
        registeredProfiles: [bflProfile, fixture.profile],
      }),
    );
    const [{ createBackend }, { createDocumentAgents }] = await Promise.all([
      import('../../../packages/backend/src/runtime'),
      import('../../../packages/backend/src/modules/agents/infrastructure/mastra'),
    ]);
    await withWorkerTestDatabase(
      base,
      'second_profile',
      async (databaseUrl) => {
        const pool = createDatabasePool(databaseUrl);
        const db = createDatabase(pool);
        const workspaceId = crypto.randomUUID();
        const scope = memberScope(workspaceId, 'fixture');
        const lookups = mock((): never => {
          throw new Error('LOOKUP_NOT_ALLOWED');
        });
        const sentFields = new Map<string, string[]>();
        const agents = createDocumentAgents({
          pool,
          fetchCourtPage: lookups,
          fetchCreditorPage: lookups,
          fetch: Object.assign(
            async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
              const request = new Request(url, init);
              expect(new URL(request.url).hostname).toBe('fixture.invalid');
              if (!request.url.endsWith('/chat/completions'))
                return Response.json({
                  context_length: 262144,
                  max_completion_tokens: 64000,
                });
              const { messages, tools } = modelRequest.parse(
                await request.json(),
              );
              const prompt: unknown = JSON.parse(
                String(messages.find(({ role }) => role === 'user')?.content),
              );
              const checklist = checklistInput.safeParse(prompt);
              if (checklist.success) {
                expect(messages).toContainEqual({
                  role: 'system',
                  content: fixture.profile.agentPolicy.checklist,
                });
                expect(checklist.data.requirements).toEqual([
                  { key: claimRequirement.key },
                ]);
                const [document] = checklist.data.documents;
                if (!document)
                  throw new Error('FIXTURE_CHECKLIST_SOURCE_MISSING');
                return completionStream({
                  id: 'claim-checklist-fixture',
                  created: 1,
                  model: 'fixture',
                  choices: [
                    {
                      index: 0,
                      message: {
                        role: 'assistant',
                        content: JSON.stringify({
                          checkedDocumentIds: [document.id],
                          suggestions: [
                            {
                              requirementKey: claimRequirement.key,
                              documentId: document.id,
                              decision: 'found',
                              quote: checklistQuote,
                              imagePath: null,
                            },
                          ],
                        }),
                      },
                      finish_reason: 'stop',
                    },
                  ],
                  usage: { prompt_tokens: 10, completion_tokens: 5 },
                });
              }
              const {
                step,
                documents: [document],
              } = analysisInput.parse(prompt);
              if (!document) throw new Error('FIXTURE_SOURCE_MISSING');
              const names = tools.map(({ function: tool }) => tool.name);
              expect(names).not.toContain('lookupArbitrationCourt');
              expect(names).not.toContain('lookupCreditorRegistry');
              const results = messages.filter(({ role }) => role === 'tool');
              const keys = step.fields.map(({ key }) => key);
              const toolName =
                step.key === 'claim-review'
                  ? results.length === 0
                    ? 'finishReview'
                    : undefined
                  : results.length === 0
                    ? 'readSource'
                    : results.length === 1
                      ? 'proposeFacts'
                      : undefined;
              let args = {};
              if (toolName === 'readSource')
                args = { documentId: document.id, imagePath: null, offset: 0 };
              if (toolName === 'proposeFacts') {
                sentFields.set(document.id, keys);
                args = {
                  candidates: keys.map((key) => {
                    const entry = Object.entries(sourceFields).find(
                      ([field]) => field === key,
                    );
                    if (!entry)
                      throw new Error(`UNEXPECTED_PROFILE_FIELD ${key}`);
                    const [, [label, value]] = entry;
                    return {
                      field: key,
                      value,
                      origin: 'document',
                      explanation: null,
                      evidence: [
                        {
                          documentId: document.id,
                          imagePath: null,
                          quote: `${label}: ${value}`,
                        },
                      ],
                    };
                  }),
                };
              }
              if (toolName) expect(names).toContain(toolName);
              if (!toolName && step.key === 'claim-details')
                expect(String(results.at(-1)?.content)).toContain(
                  'value_projected',
                );
              return completionStream({
                id: 'claim-fixture',
                created: 1,
                model: 'fixture',
                choices: [
                  {
                    index: 0,
                    message: toolName
                      ? {
                          role: 'assistant',
                          content: null,
                          tool_calls: [
                            {
                              id: `fixture-${toolName}`,
                              type: 'function',
                              function: {
                                name: toolName,
                                arguments: JSON.stringify(args),
                              },
                            },
                          ],
                        }
                      : { role: 'assistant', content: 'Шаг завершён.' },
                    finish_reason: toolName ? 'tool_calls' : 'stop',
                  },
                ],
                usage: { prompt_tokens: 10, completion_tokens: 5 },
              });
            },
            { preconnect: fetch.preconnect },
          ),
        });
        const files = new Map<string, Uint8Array>();
        const storage = {
          exists: (key: string) => Promise.resolve(files.has(key)),
          get: (key: string) => {
            const bytes = files.get(key);
            if (!bytes)
              return Promise.reject(new Error('MISSING_FIXTURE_OBJECT'));
            return Promise.resolve(bytes);
          },
          put: (key: string, bytes: Uint8Array) => {
            files.set(key, bytes);
            return Promise.resolve();
          },
          delete: (key: string) => {
            files.delete(key);
            return Promise.resolve();
          },
        };
        const config = integrationConfig({ databaseUrl, redisUrl });
        if (!config.worker) throw new Error('WORKER_CONFIG_REQUIRED');
        const logger = createLogger({
          service: 'worker',
          environment: 'test',
          release: 'claim-fixture',
          level: 'error',
        });
        const api = createBackend(config, {
          role: 'api',
          logger,
          dependencies: { storage },
        });
        let backend: ReturnType<typeof createBackend> | undefined;
        let worker: Awaited<ReturnType<typeof startJobWorker>> | undefined;
        const stopServices = async () => {
          const stopped = await Promise.allSettled([
            backend ? backend.stop() : agents.stop(),
            api.stop(),
            db.$disconnect(),
          ]);
          await pool.end();
          const failures = stopped.flatMap((result) =>
            result.status === 'rejected' ? [result.reason as unknown] : [],
          );
          if (failures.length)
            throw new AggregateError(failures, 'FIXTURE_STOP_FAILED');
        };
        try {
          await publishFixture(db, fixture);
          await db.anykoWorkspace.create({
            data: { id: workspaceId, name: 'Isolated claim fixture' },
          });
          backend = createBackend(
            { ...config, worker: { ...config.worker, stepwiseAnalysis: true } },
            {
              role: 'worker',
              logger,
              dependencies: {
                agents,
                storage,
                parser: {
                  parseDocument: () =>
                    Promise.resolve({
                      markdown: source,
                      processorVersion: 'fixture',
                      images: [],
                    }),
                  eraseAttempt: () => Promise.resolve(),
                },
              },
            },
          );
          await backend.ready();
          worker = await startJobWorker(backend.jobs, {
            prefix: `test-second-profile-${workspaceId}`,
          });
          const catalogue = await api.workHttp.views.packages();
          expect(catalogue.map(({ version }) => version)).toEqual(
            bflProfile.availablePackages.map(({ version }) => version),
          );
          await api.workHttp.settings.save(scope, {
            baseURL: 'https://fixture.invalid/v1',
            extractionModel: 'fixture',
            visionModel: 'fixture',
            apiKey: 'fixture',
          });
          for (const { pack, asset } of fixture.packages) {
            const workId = await api.workHttp.intake.createWork(scope, {
              packageVersion: pack.version,
              title: pack.title,
            });
            const document = await api.workHttp.intake.uploadDocument(scope, {
              workId,
              filename: 'Реквизиты.pdf',
              bytes: strToU8('%PDF-1.7\nsynthetic'),
              correlationId: crypto.randomUUID(),
              requestKey: crypto.randomUUID(),
            });
            const read = () => api.workHttp.views.get(scope, workId);
            const wait = async (
              ready: (view: Awaited<ReturnType<typeof read>>) => boolean,
            ) => {
              for (let retry = 0; retry < 300; retry++) {
                const view = await read();
                if (ready(view)) return view;
                await Bun.sleep(50);
              }
              throw new Error(`FIXTURE_WORK_TIMEOUT ${pack.version}`);
            };
            const draft = await wait((view) =>
              view.runs.some(
                ({ kind, status }) =>
                  kind === 'analysis' &&
                  ['succeeded', 'partial', 'failed'].includes(status),
              ),
            );
            expect(
              draft.runs.find(({ kind }) => kind === 'analysis'),
            ).toMatchObject({ status: 'succeeded' });
            expect(draft.package.fields).toEqual(pack.fields);
            expect(draft.checklist).toMatchObject([
              {
                key: claimRequirement.key,
                sources: [{ documentId: document.id, quote: checklistQuote }],
              },
            ]);
            const expected = Object.fromEntries(
              Object.entries(sourceFields)
                .filter(([key]) =>
                  pack.fields.some((field) => key === field.key),
                )
                .map(([key, [, value]]) => [key, value]),
            );
            expect(sentFields.get(document.id)).toEqual(
              pack.fields.map(({ key }) => key),
            );
            expect(draft.facts.values).toEqual(expected);
            expect(
              draft.facts.candidates.some(
                ({ field }) => !Object.hasOwn(expected, field),
              ),
            ).toBe(false);
            for (const [field, [label, value]] of Object.entries(
              sourceFields,
            )) {
              if (!Object.hasOwn(expected, field)) continue;
              expect(
                draft.facts.candidates.find(
                  (candidate) => candidate.field === field,
                ),
              ).toMatchObject({
                value,
                evidence: [
                  { documentId: document.id, quote: `${label}: ${value}` },
                ],
              });
            }
            if (!Object.hasOwn(expected, 'claimReference')) {
              const where = { workspaceId_workId: { workspaceId, workId } };
              const { payload } = await db.workFacts.findUniqueOrThrow({
                where,
              });
              if (
                !payload ||
                Array.isArray(payload) ||
                typeof payload !== 'object'
              )
                throw new Error('FIXTURE_FACTS_MISSING');
              await db.workFacts.update({
                where,
                data: {
                  payload: { ...payload, needsReview: ['claimReference'] },
                },
              });
            }
            await api.workHttp.review.confirmFacts(scope, {
              workId,
              revision: draft.work.revision,
            });
            const confirmed = await read();
            expect(confirmed.work.confirmedRevision).toBe(
              confirmed.work.revision,
            );
            expect([...confirmed.facts.confirmed].sort()).toEqual(
              Object.keys(expected).sort(),
            );
            expect(confirmed.facts.values).toEqual(expected);
            expect(confirmed.facts.needsReview ?? []).toEqual([]);
            await api.workHttp.generation.startGeneration(scope, {
              workId,
              revision: confirmed.work.revision,
              correlationId: crypto.randomUUID(),
            });
            const done = await wait((view) =>
              view.generations.some(({ status }) =>
                ['succeeded', 'partial', 'failed'].includes(status),
              ),
            );
            const [generation] = done.generations;
            expect(generation).toMatchObject({
              status: 'succeeded',
              confirmed: true,
              files: [{ templateVersion: asset.version }],
            });
            const file = generation?.files[0];
            if (!generation || !file) throw new Error('FIXTURE_FILE_MISSING');
            const { bytes } = await api.workHttp.generation.downloadResult(
              scope,
              {
                workId,
                generationId: brandGenerationId(generation.id),
                fileId: brandFileId(file.id),
              },
            );
            const content = unzipSync(bytes)['word/document.xml'];
            if (!content) throw new Error('FIXTURE_DOCX_XML_MISSING');
            const xml = strFromU8(content);
            for (const [field, [label, value]] of Object.entries(
              sourceFields,
            )) {
              if (Object.hasOwn(expected, field))
                expect(xml).toContain(`${label}: ${value}`);
              else expect(xml).not.toContain(value);
              expect(xml).not.toContain(`{${field}}`);
            }
          }
          expect(lookups).not.toHaveBeenCalled();
        } finally {
          try {
            await worker?.stop();
          } finally {
            await stopServices();
          }
        }
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 60000);
