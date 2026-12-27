import { expect } from 'bun:test';

import { z } from 'zod';

import { workResponseSchema } from '@anyko/contracts/works';
import { createDatabase, createDatabasePool } from '@anyko/database';
import { createLogger } from '@anyko/logger';

import { dispatchOutbox } from '../../../../apps/worker/src/loops/dispatcher';
import { createDocumentAgents } from '../../../../packages/backend/src/modules/agents/infrastructure/mastra';
import type { SourceStorage } from '../../../../packages/backend/src/modules/documents';
import { parseJobEnvelope } from '../../../../packages/backend/src/platform/jobs';
import { createBackend } from '../../../../packages/backend/src/runtime';
import { publishRegisteredPackages } from '../../../../packages/backend/src/runtime/publish-packages';
import { memberScope } from '../../../../packages/backend/tests/support/scope';
import { integrationConfig } from '../support/composition';
import { draftMaterial } from '../support/draft-provider';
import { withWorkerTestDatabase } from '../support/isolated-database';
import { fixtureWorkApp } from '../support/work-app';

import {
  identityReading,
  recoveryProvider,
  scanFragment,
  scanReading,
} from './draft-recovery-provider';

async function draftRecoveryFixture(databaseUrl: string) {
  const redisUrl = process.env.TEST_REDIS_URL;
  if (!redisUrl) throw new Error('TEST_REDIS_URL required');
  const pool = createDatabasePool(databaseUrl);
  const db = createDatabase(pool);
  const provider = recoveryProvider();
  const agents = createDocumentAgents({ pool, fetch: provider.fetch });
  const logger = createLogger(
    {
      service: 'worker',
      environment: 'test',
      release: 'draft-recovery',
      level: 'error',
    },
    { write: () => {} },
  );
  const files = new Map<string, Uint8Array>();
  const imageBytes = Uint8Array.fromBase64(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=',
  );
  type ScanKind = 'contract' | 'identity' | 'unread';
  let scanKind: ScanKind = 'contract';
  const storage: SourceStorage = {
    exists: (key) => Promise.resolve(files.has(key)),
    get(key) {
      const bytes = files.get(key);
      if (!bytes) throw new Error('SOURCE_NOT_STORED');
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
  const config = integrationConfig({ databaseUrl, redisUrl });
  const api = createBackend(config, {
    logger,
    role: 'api',
    packageCatalog: 'published',
    dependencies: { storage },
  });
  const createWorker = () =>
    createBackend(config, {
      logger,
      role: 'worker',
      packageCatalog: 'published',
      dependencies: {
        agents,
        storage,
        parser: {
          parseDocument: () => {
            const material = draftMaterial(
              Array.from(
                { length: 10 },
                (_, index) => 'Банк ' + String(index + 1),
              ).join('\n'),
            );
            const imagePath = 'images/fixture.png';
            material.fragmentCatalog?.fragments.push({
              id: scanFragment,
              ...(scanKind === 'unread'
                ? { kind: 'gap', origin: 'unread', reason: 'text-unread' }
                : {
                    kind: 'text',
                    origin: 'ocr',
                    text:
                      scanKind === 'identity' ? identityReading : scanReading,
                  }),
              position:
                scanKind === 'identity'
                  ? { type: 'raster', frame: 1 }
                  : { type: 'pdf', page: 2 },
              imagePath,
            });
            return Promise.resolve({
              ...material,
              images: [
                {
                  path: imagePath,
                  contentType: 'image/png',
                  bytes: imageBytes,
                },
              ],
            });
          },
          eraseAttempt: () => Promise.resolve(),
        },
      },
    });
  let worker = createWorker();
  const workspaceId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const scope = memberScope(workspaceId, userId);
  const chat = api.workHttp.chat;

  async function setup() {
    await publishRegisteredPackages(db);
    await api.ready();
    await worker.ready();
    await db.anykoWorkspace.create({
      data: { id: workspaceId, name: 'Synthetic draft recovery' },
    });
    await db.user.create({
      data: { id: userId, name: 'Fixture', email: userId + '@example.test' },
    });
    await db.membership.create({
      data: { workspaceId, userId, role: 'owner' },
    });
    await api.workHttp.settings.save(scope, {
      baseURL: 'http://127.0.0.1:1/v1',
      visionModel: 'fixture-vision',
      extractionModel: 'fixture',
      apiKey: 'fixture',
    });
  }

  async function stop() {
    await worker.stop();
    await api.stop();
    await db.$disconnect();
    await pool.end();
  }

  const deliveries = new Map<string, () => Promise<void>>();
  async function dispatch(once = false) {
    const { jobs } = worker;
    let reserved = false;
    const runtime = once
      ? {
          ...jobs,
          delivery: {
            ...jobs.delivery,
            reserve: () => {
              if (reserved) return Promise.resolve(null);
              reserved = true;
              return jobs.delivery.reserve();
            },
          },
        }
      : jobs;
    return dispatchOutbox(runtime, async (_queue, definition, data) => {
      const envelope = parseJobEnvelope(data, definition.version);
      if (envelope.workspaceId !== workspaceId) return;
      const deliver = async () => {
        const execution = await worker.jobs.registry.scope(
          envelope,
          definition.name,
        );
        if (execution)
          await definition.execute(
            execution,
            envelope.payload,
            new AbortController().signal,
          );
      };
      deliveries.set(envelope.runId, deliver);
      await deliver();
    });
  }

  async function draft(
    scan: ScanKind = 'contract',
    { prepareSource = true, packageVersion = 'bfl-bankruptcy-v16' } = {},
  ) {
    scanKind = scan;
    const { intake, review, views } = api.workHttp;
    const workId = await intake.createWork(scope, {
      packageVersion,
      title: 'Восстановление черновика',
    });
    const source = await intake.uploadDocument(scope, {
      workId,
      filename: scan === 'identity' ? 'fixture.png' : 'fixture.pdf',
      bytes:
        scan === 'identity'
          ? imageBytes
          : new TextEncoder().encode('%PDF-1.7\nSynthetic fixture'),
      correlationId: crypto.randomUUID(),
      requestKey: crypto.randomUUID(),
    });
    if (prepareSource) await dispatch();
    const view = () => views.get(scope, workId);
    const base = await view();
    if (prepareSource)
      expect(base.documents[0]?.readyRevision).toBeGreaterThan(0);
    const requestKey = crypto.randomUUID();
    const app = fixtureWorkApp(api, logger, workspaceId, userId);
    const url = `http://localhost/api/v1/workspaces/${workspaceId}/works/${workId}`;
    const send = async () => {
      const response = await app.handle(
        new Request(url + '/messages', {
          method: 'POST',
          headers: {
            origin: api.workHttp.origin,
            'content-type': 'application/json',
            'idempotency-key': requestKey,
          },
          body: JSON.stringify({
            userText: 'Внеси пять банков в черновик.',
            mode: 'edit',
          }),
        }),
      );
      expect(response.status).toBe(202);
      return z.object({ runId: z.uuid() }).parse(await response.json()).runId;
    };
    return {
      base,
      view,
      async httpView() {
        const response = await app.handle(new Request(url));
        expect(response.status).toBe(200);
        return workResponseSchema.parse(await response.json());
      },
      send,
      sendLifecycle: (
        runId: string,
        action: 'stop' | 'resume',
        key: string,
        body?: { revision: number; answer?: string },
      ) =>
        app.handle(
          new Request(url + '/runs/' + runId + '/' + action, {
            method: 'POST',
            headers: {
              origin: api.workHttp.origin,
              'content-type': 'application/json',
              'idempotency-key': key,
            },
            ...(body && { body: JSON.stringify(body) }),
          }),
        ),
      sourceId: source.id,
      workId,
      revisions: () =>
        review.revisions(scope, { workId, page: 1, pageSize: 10 }),
      turn: async (runId: string) => {
        const timeline = await chat.list(scope, {
          workId,
          page: 1,
          pageSize: 10,
        });
        return timeline.items.find((item) => item.runId === runId);
      },
      history: (runId: string) =>
        views.agentHistory(scope, workId, runId, 1, 50),
    };
  }

  async function loseLeaseAfter(runId: string, operationCount: number) {
    // Expire the lease after the given operation commits so the normal recovery path can reclaim the run.
    await pool.query(`
    CREATE FUNCTION expire_draft_recovery_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW."runId" = TG_ARGV[0] AND
        jsonb_array_length(NEW.output #> '{draftOperationsCheckpoint,outcomes}') = TG_ARGV[1]::integer
      THEN
        UPDATE "Run" SET "leaseUntil" = to_timestamp(0) WHERE id = NEW."runId";
      END IF;
      RETURN NEW;
    END;
    $$;
  `);
    await pool.query(`
    CREATE TRIGGER expire_draft_recovery_attempt_after_update
    AFTER UPDATE ON "RunStep" FOR EACH ROW EXECUTE FUNCTION expire_draft_recovery_attempt('${z.uuid().parse(runId)}', '${String(z.number().int().min(1).max(100).parse(operationCount))}')
  `);
    return async () => {
      await pool.query(
        'DROP TRIGGER expire_draft_recovery_attempt_after_update ON "RunStep"',
      );
      await pool.query('DROP FUNCTION expire_draft_recovery_attempt()');
    };
  }

  try {
    await setup();
  } catch (error) {
    await stop();
    throw error;
  }

  return {
    api,
    db,
    scope,
    userId,
    workspaceId,
    provider,
    draft,
    dispatch,
    deliveries,
    loseLeaseAfter,
    stop,
    async restart() {
      await worker.stop();
      worker = createWorker();
      await worker.ready();
    },
    reconcile: () => worker.jobs.reconcile(),
    async cleanup() {
      const job = worker.jobs.registry.definitions.find(
        (definition) => definition.name === 'work.maintenance',
      );
      if (job?.kind !== 'scheduled')
        throw new Error('WORK_MAINTENANCE_EXPECTED');
      const signal = new AbortController().signal;
      await job.execute(
        {
          clock: worker.jobs.clock,
          logger,
          signal,
          correlationId: worker.jobs.newId(),
        },
        {},
        signal,
      );
    },
  };
}

export function withDraftRecovery(
  run: (
    fixture: Awaited<ReturnType<typeof draftRecoveryFixture>>,
  ) => Promise<void>,
) {
  return () =>
    withWorkerTestDatabase(
      process.env.TEST_DATABASE_URL,
      'draft_recovery',
      async (databaseUrl) => {
        const fixture = await draftRecoveryFixture(databaseUrl);
        try {
          await run(fixture);
        } finally {
          await fixture.stop();
        }
      },
    );
}
