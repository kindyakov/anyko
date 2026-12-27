import { type BackendConfig, createBackend } from '@anyko/backend/runtime';
import { createDatabase, createDatabasePool } from '@anyko/database';
import { createLogger } from '@anyko/logger';
import { startJobWorker } from '@anyko/worker/queues';

import { createApp } from '../../../apps/api/src/http/app';
import type { DocumentAgents } from '../../../packages/backend/src/modules/agents';
import { createDocumentAgents } from '../../../packages/backend/src/modules/agents/infrastructure/mastra';
import type {
  DocumentParser,
  SourceFragment,
  SourceStorage,
} from '../../../packages/backend/src/modules/documents';
import { pilotDocxFragments } from '../../integration/worker/support/bfl-pilot-docx';

import { chatModelFetch } from './chat-model';
import { E2E_QUEUE_PREFIX, parseE2eConfig } from './config';

const env = parseE2eConfig(process.env);
const fixturePool = createDatabasePool(env.E2E_DATABASE_URL);
const fixtureDb = createDatabase(fixturePool);
function processingPause() {
  let gate: ReturnType<typeof Promise.withResolvers<undefined>> | undefined;
  let entered = false;
  return {
    hold: () => {
      gate ??= Promise.withResolvers<undefined>();
    },
    release: () => {
      gate?.resolve(undefined);
      gate = undefined;
      entered = false;
    },
    status: () => ({ entered }),
    async wait() {
      if (!gate) return;
      entered = true;
      await gate.promise;
    },
  };
}

const generationPause = processingPause();
const ocrPause = processingPause();
const files = new Map<string, Uint8Array>();
const storage: SourceStorage = {
  async put(key, bytes) {
    if (key.startsWith('generated/')) await generationPause.wait();
    files.set(key, bytes.slice());
  },
  get(key) {
    const bytes = files.get(key);
    if (!bytes) return Promise.reject(new Error('E2E_OBJECT_NOT_FOUND'));
    return Promise.resolve(bytes.slice());
  },
  delete(key) {
    files.delete(key);
    return Promise.resolve();
  },
  exists(key) {
    return Promise.resolve(files.has(key));
  },
};
const delay = () => Bun.sleep(env.E2E_PROCESSING_DELAY_MS);
const parser: DocumentParser = {
  async parseDocument(bytes, _format, attemptId) {
    await delay();
    await ocrPause.wait();
    const attempt = await fixtureDb.runAttempt.findUniqueOrThrow({
      where: { id: attemptId },
      include: { run: { select: { revision: true } } },
    });
    if (!attempt.documentId) throw new Error('OCR_ATTEMPT_DOCUMENT_MISSING');
    const document = await fixtureDb.sourceDocument.findFirstOrThrow({
      where: { id: attempt.documentId, workspaceId: attempt.workspaceId },
      select: { filename: true },
    });
    if (document.filename === 'fail.pdf') throw new Error('E2E_OCR_FAILURE');
    if (document.filename === '04-bank-vtb-current.docx')
      return pilotDocxFragments(bytes);
    const revision = attempt.run?.revision;
    const questionSource = (
      {
        'chat-current.pdf': 'Текущая сумма 156506.72 рубля.',
        'chat-earlier.pdf': 'Прежняя сумма 151000.00 рубля.',
      } as Record<string, string>
    )[document.filename];
    const complete = document.filename.startsWith('bfl-complete-');
    const withFragments =
      complete ||
      document.filename === 'e2e-ocr-update.pdf' ||
      Boolean(questionSource);
    const markdown =
      questionSource ??
      (withFragments
        ? `Текст ревизии ${String(revision)}.`
        : 'Имя: Анна. Номер: 42.');
    const gap: SourceFragment = {
      id: 'p1.g1',
      kind: 'gap',
      origin: 'unread',
      reason: 'text-unread',
      position: { type: 'pdf', page: 1, bbox: [0.2, 0.3, 0.7, 0.5] },
    };
    return {
      markdown,
      processorVersion: 'e2e-fixture',
      images: [],
      ...(withFragments && {
        fragmentCatalog: {
          version: 1,
          truncated: false,
          fragments: [
            {
              id: 'p1.b1',
              kind: 'text',
              origin: 'native',
              text: markdown,
              position: { type: 'pdf', page: 1 },
            },
            ...(complete ? [] : [gap]),
          ],
        },
      }),
    };
  },
  async eraseAttempt() {},
};
let modelCalls = 0;
const modelFetch = Object.assign(
  (...args: Parameters<typeof chatModelFetch>) => {
    modelCalls += 1;
    return chatModelFetch(...args);
  },
  { preconnect: chatModelFetch.preconnect },
);
const agents: DocumentAgents = {
  ...createDocumentAgents({ pool: fixturePool, fetch: modelFetch }),
  async describe() {
    modelCalls += 1;
    await delay();
    return {
      description: 'Тестовое изображение',
      usage: { inputTokens: 0, outputTokens: 0 },
    };
  },
  async extract() {
    modelCalls += 1;
    await delay();
    return { candidates: [], usage: { inputTokens: 0, outputTokens: 0 } };
  },
  async reconcile() {
    modelCalls += 1;
    await delay();
    return {
      summary: 'Тестовый контекст',
      candidates: [],
      usage: { inputTokens: 0, outputTokens: 0 },
    };
  },
};
const config: BackendConfig = {
  database: { url: env.E2E_DATABASE_URL },
  storage: {
    endpoint: 'http://127.0.0.1:1',
    bucket: 'e2e',
    accessKeyId: 'e2e',
    secretAccessKey: 'e2e',
  },
  works: {
    encryptionKey: env.LLM_CONFIG_ENCRYPTION_KEY,
    ...(env.E2E_CHAT_PROGRESS === 'on' && { chatRedisUrl: env.E2E_REDIS_URL }),
  },
  auth: {
    secret: env.AUTH_SECRET,
    baseUrl: env.AUTH_BASE_URL,
    origin: env.APP_ORIGIN,
  },
  worker: {
    redisUrl: env.E2E_REDIS_URL,
    mineru: { baseUrl: 'http://127.0.0.1:1', timeoutMs: 240000 },
    shutdownTimeoutMs: 10000,
  },
};
const logger = createLogger({
  service: 'e2e',
  environment: 'test',
  release: 'e2e',
  level: 'warn',
});
const api = createBackend(config, {
  logger,
  role: 'api',
  dependencies: { storage },
});
const worker = createBackend(config, {
  logger,
  role: 'worker',
  dependencies: { storage, agents, parser },
});
let app: { stop(): Promise<unknown> } | undefined;
const interruptedWorkStreams = new Set<string>();
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  ocrPause.release();
  generationPause.release();
  await app?.stop();
  await Promise.allSettled([worker.stop(), api.stop()]);
  await fixtureDb.$disconnect();
  await fixturePool.end();
}
try {
  await Promise.all([api.ready(), worker.ready()]);
  const jobs = await startJobWorker(worker.jobs, {
    prefix: E2E_QUEUE_PREFIX,
  });
  app = createApp({
    logger,
    environment: 'test',
    documentHttp: api.documentHttp,
    workHttp: {
      ...api.workHttp,
      works: {
        ...api.workHttp.works,
        queries: {
          ...api.workHttp.works.queries,
          events(scope, workId, after) {
            if (interruptedWorkStreams.delete(workId))
              throw new Error('E2E_WORK_STREAM_INTERRUPTED');
            return api.workHttp.works.queries.events(scope, workId, after);
          },
        },
      },
    },
    ready: () => jobs.state() === 'ready',
  })
    .get('/__e2e/model-calls', () => ({ count: modelCalls }))
    .post('/__e2e/ocr/hold', ocrPause.hold)
    .post('/__e2e/ocr/release', ocrPause.release)
    .post('/__e2e/generation/hold', generationPause.hold)
    .post('/__e2e/generation/release', generationPause.release)
    .get('/__e2e/generation/held', generationPause.status)
    .post(
      '/__e2e/events/disconnect/:workspaceId/:workId',
      async ({ params }) => {
        interruptedWorkStreams.add(params.workId);
        await fixturePool.query('SELECT pg_notify($1, $2)', [
          'anyko_runtime_events',
          JSON.stringify({ ...params, kind: 'work' }),
        ]);
        return { accepted: true };
      },
    )
    .get('/__e2e/ocr/cursor/:workspaceId/:workId', async ({ params }) => ({
      cursor:
        (
          await fixtureDb.workEvent.findFirst({
            where: { workspaceId: params.workspaceId, workId: params.workId },
            orderBy: { id: 'desc' },
          })
        )?.id.toString() ?? '0',
    }))
    .listen({
      hostname: '127.0.0.1',
      port: env.API_PORT,
      maxRequestBodySize: 21 * 1024 * 1024,
      idleTimeout: 30,
    });
  process.on('SIGINT', () => {
    void stop();
  });
  process.on('SIGTERM', () => {
    void stop();
  });
  if (process.platform === 'win32')
    process.on('SIGBREAK', () => {
      void stop();
    });
  console.info(`E2E backend listening on 127.0.0.1:${String(env.API_PORT)}`);
} catch (error) {
  await stop();
  throw error;
}
