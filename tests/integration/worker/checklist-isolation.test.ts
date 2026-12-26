import { expect, test } from 'bun:test';

import { strFromU8, unzipSync } from 'fflate';

import {
  workChecklistResponseSchema,
  workResponseSchema,
} from '@anyko/contracts/works';
import { createDatabase, createDatabasePool } from '@anyko/database';
import { createLogger } from '@anyko/logger';
import { startJobWorker } from '@anyko/worker/queues';

import type { DocumentAgents } from '../../../packages/backend/src/modules/agents';
import type { SourceStorage } from '../../../packages/backend/src/modules/documents';
import {
  brandFileId,
  brandGenerationId,
} from '../../../packages/backend/src/platform/ids';
import {
  type ApiBackend,
  createBackend,
} from '../../../packages/backend/src/runtime';
import { publishRegisteredPackages } from '../../../packages/backend/src/runtime/publish-packages';
import { memberScope } from '../../../packages/backend/tests/support/scope';

import { integrationConfig } from './support/composition';
import { withWorkerTestDatabase } from './support/isolated-database';
import { fixtureWorkApp } from './support/work-app';

const usage = { inputTokens: 7, outputTokens: 9 };
const agents: DocumentAgents = {
  ready: () => Promise.resolve(),
  stop: () => Promise.resolve(),
  eraseThread: () => Promise.resolve(),
  describe: () => {
    throw new Error('UNEXPECTED_VISION');
  },
  extract: () => Promise.resolve({ candidates: [], usage }),
  reconcile: (input) => {
    expect(input).not.toHaveProperty('checklistRequirements');
    return Promise.resolve({
      summary: 'Проверены исходники',
      candidates: [],
      usage,
    });
  },
  chat: async (input) => {
    expect(input).not.toHaveProperty('checklist');
    const change = await input.writeField(
      { field: 'lastName', value: 'Тестова' },
      'checklist-isolation-field',
      input.signal,
    );
    expect(change).toMatchObject({ field: 'lastName', after: 'Тестова' });
    return { answer: 'Сведения сохранены.', usage };
  },
};

type WorkView = Awaited<ReturnType<ApiBackend['workHttp']['views']['get']>>;
const terminal = (view: WorkView) =>
  view.pendingUploadCount === 0 &&
  !!view.runs.length &&
  view.runs.every(({ status }) => status !== 'queued' && status !== 'running');

test('work commands continue while the checklist read is blocked', () =>
  withWorkerTestDatabase(
    process.env.TEST_DATABASE_URL,
    'checklist_isolation',
    async (databaseUrl) => {
      const redisUrl = process.env.TEST_REDIS_URL;
      if (!redisUrl) throw new Error('TEST_REDIS_URL required');
      const config = integrationConfig({ databaseUrl, redisUrl });
      const pool = createDatabasePool(databaseUrl);
      const db = createDatabase(pool);
      const logger = createLogger(
        {
          service: 'worker',
          environment: 'test',
          release: 'checklist-isolation',
          level: 'error',
        },
        { write: () => {} },
      );
      const files = new Map<string, Uint8Array>();
      const storage: SourceStorage = {
        exists: (key) => Promise.resolve(files.has(key)),
        get: (key) => {
          const bytes = files.get(key);
          if (!bytes) throw new Error('MISSING_OBJECT');
          return Promise.resolve(bytes);
        },
        put: (key, bytes) => {
          files.set(key, bytes);
          return Promise.resolve();
        },
        delete: (key) => {
          files.delete(key);
          return Promise.resolve();
        },
      };
      const api = createBackend(config, {
        logger,
        role: 'api',
        packageCatalog: 'published',
        dependencies: { agents, storage },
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
                markdown: 'Синтетический материал для проверки',
                processorVersion: 'fixture',
                images: [],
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
          prefix: `checklist-${crypto.randomUUID()}`,
        });
        const workspaceId = crypto.randomUUID();
        const userId = crypto.randomUUID();
        await db.anykoWorkspace.create({
          data: { id: workspaceId, name: 'Synthetic checklist work' },
        });
        await db.user.create({
          data: {
            id: userId,
            name: 'Fixture',
            email: 'checklist@example.test',
            emailVerified: true,
          },
        });
        await db.membership.create({
          data: { userId, workspaceId, role: 'owner' },
        });
        const scope = memberScope(workspaceId, userId);
        const { chat, generation, intake, review, settings, views } =
          api.workHttp;
        await settings.save(scope, {
          baseURL: 'http://127.0.0.1:1/v1',
          visionModel: 'fixture',
          extractionModel: 'fixture',
          apiKey: 'fixture',
        });
        const workId = await intake.createWork(scope, {
          packageVersion: 'bfl-bankruptcy-v12',
          title: 'Проверка изоляции чек-листа',
        });
        const analyze = () =>
          intake.analyzeWork(scope, {
            workId,
            correlationId: crypto.randomUUID(),
          });
        const until = async (
          predicate: (view: WorkView) => boolean | Promise<boolean>,
        ) => {
          const deadline = Date.now() + 15_000;
          while (Date.now() < deadline) {
            const view = await views.get(scope, workId);
            if (await predicate(view)) return view;
            await Bun.sleep(30);
          }
          throw new Error('WORK_STATUS_TIMEOUT');
        };
        const app = fixtureWorkApp(api, logger, workspaceId, userId);
        const workUrl = `http://localhost/api/v1/workspaces/${workspaceId}/works/${workId}`;
        const checklistUrl = `${workUrl}/checklist-items`;
        const read = async () => {
          const response = await app.handle(new Request(workUrl));
          expect(response.status).toBe(200);
          return workResponseSchema.parse(await response.json());
        };
        const set = (documentId: string, ocrRevision: number | null) =>
          app.handle(
            new Request(`${checklistUrl}/passport/documents/${documentId}`, {
              method: 'PUT',
              headers: {
                origin: api.workHttp.origin,
                'content-type': 'application/json',
              },
              body: JSON.stringify({ decision: 'confirmed', ocrRevision }),
            }),
          );
        const source = await intake.uploadDocument(scope, {
          workId,
          filename: 'fixture.pdf',
          bytes: new TextEncoder().encode('%PDF-1.7\n synthetic evidence'),
          correlationId: crypto.randomUUID(),
          requestKey: crypto.randomUUID(),
        });
        const queued = await until((view) => view.pendingUploadCount === 0);
        expect(queued.runs).toEqual([]);
        await analyze();
        const analyzed = await until(terminal);
        const ocrRevision = analyzed.documents.find(
          ({ id }) => id === source.id,
        )?.processingRevision;
        if (!ocrRevision) throw new Error('CHECKLIST_SOURCE_NOT_RECOGNISED');
        const statementBefore = await generate();
        const before = await read();
        expect((await set(crypto.randomUUID(), null)).status).toBe(404);
        expect((await set(source.id, ocrRevision + 1)).status).toBe(409);
        expect((await set(source.id, ocrRevision)).status).toBe(200);
        expect(await read()).toEqual(before);
        const reader = fixtureWorkApp(api, logger, workspaceId, userId, [
          'works.read',
        ]);
        const stranger = fixtureWorkApp(
          api,
          logger,
          crypto.randomUUID(),
          userId,
        );
        expect((await stranger.handle(new Request(checklistUrl))).status).toBe(
          404,
        );
        const marked = await reader.handle(new Request(checklistUrl));
        expect(marked.status).toBe(200);
        const savedIndicator = workChecklistResponseSchema.parse(
          await marked.json(),
        );
        expect(savedIndicator.canEditChecklist).toBe(false);
        expect(
          savedIndicator.checklist.find(({ key }) => key === 'passport'),
        ).toMatchObject({
          status: 'confirmed',
          sources: [{ documentId: source.id }],
        });

        async function generate() {
          const view = await read();
          await generation.startGeneration(scope, {
            workId,
            revision: view.work.revision,
            correlationId: crypto.randomUUID(),
          });
          const after = await until(terminal);
          const latest = after.generations[0];
          const statement = latest?.files.find(
            ({ templateVersion }) => templateVersion === 'bfl-statement-v11',
          );
          if (!latest || !statement) throw new Error('MISSING_STATEMENT');
          const { bytes } = await generation.downloadResult(scope, {
            workId,
            generationId: brandGenerationId(latest.id),
            fileId: brandFileId(statement.id),
          });
          const xml = unzipSync(bytes)['word/document.xml'];
          if (!xml) throw new Error('MISSING_STATEMENT_XML');
          return strFromU8(xml);
        }
        const lock = await pool.connect();
        let checklistRead: Promise<Response> | undefined;
        let checklistFinished = false;
        try {
          await lock.query('BEGIN');
          await lock.query(
            'LOCK TABLE "WorkChecklistLink" IN ACCESS EXCLUSIVE MODE',
          );
          checklistRead = app
            .handle(new Request(checklistUrl))
            .then((response) => {
              checklistFinished = true;
              return response;
            });
          await Promise.race([
            (async () => {
              await read();
              await analyze();
              const analysis = await until(terminal);
              expect(
                analysis.runs.find(({ kind }) => kind === 'analysis')?.status,
              ).toBe('succeeded');
              expect(await generate()).toBe(statementBefore);
              const sent = await chat.send(scope, {
                workId,
                userText: 'Укажи фамилию Тестова.',
                mode: 'edit',
                correlationId: crypto.randomUUID(),
              });
              let turn;
              await until(async () => {
                const { items } = await chat.list(scope, {
                  workId,
                  page: 1,
                  pageSize: 15,
                });
                turn = items.find(({ runId }) => runId === sent.runId);
                return (
                  turn !== undefined &&
                  !['queued', 'running'].includes(turn.status)
                );
              });
              expect(turn).toMatchObject({
                status: 'succeeded',
                answer: 'Сведения сохранены.',
              });
              const latest = await read();
              expect(latest.facts.values.lastName).toBe('Тестова');
              await review.editValues(scope, {
                workId,
                revision: latest.work.revision,
                values: { ...latest.facts.values, firstName: 'Синтетика' },
              });
              const edited = await read();
              expect(edited.facts.values.firstName).toBe('Синтетика');
              await review.confirmFacts(scope, {
                workId,
                revision: edited.work.revision,
              });
              const confirmed = await read();
              expect(confirmed.work.confirmedRevision).toBe(
                confirmed.work.revision,
              );
            })(),
            Bun.sleep(12_000).then(() => {
              throw new Error('WORK_WAITED_FOR_CHECKLIST');
            }),
          ]);
          expect(checklistFinished).toBe(false);
        } finally {
          await lock.query('ROLLBACK');
          lock.release();
          await checklistRead;
        }

        const retained = await reader.handle(new Request(checklistUrl));
        expect(retained.status).toBe(200);
        expect(await retained.json()).toEqual(savedIndicator);
        const beforeCorruption = await read();
        await db.workChecklistLink.updateMany({
          where: {
            workspaceId,
            workId,
            documentId: source.id,
            requirementKey: 'passport',
          },
          data: { page: -1 },
        });
        expect((await reader.handle(new Request(checklistUrl))).status).toBe(
          500,
        );
        expect(await read()).toEqual(beforeCorruption);
      } finally {
        await worker?.stop();
        await backend.stop();
        await api.stop();
        await db.$disconnect();
        await pool.end();
      }
    },
  ));
