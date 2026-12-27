import { expect, test } from 'bun:test';

import { AppError } from '@anyko/backend/errors';
import type { IdempotencyApi } from '@anyko/backend/idempotency';
import { brandWorkId } from '@anyko/backend/ids';
import type { WorkIntake } from '@anyko/backend/workflows';
import { createLogger } from '@anyko/logger';

import { createApp } from '../src/http/app';

import { memberAccess } from './support/member-access';
import { stubHttpOptions } from './support/stub-http';

const origin = 'http://localhost:3000';
const runId = crypto.randomUUID();

type Analyze = WorkIntake['analyzeWork'];

type CreateWork = WorkIntake['createWork'];
const createdWorkId = brandWorkId(crypto.randomUUID());
const workBody = { packageVersion: 'synthetic', title: 'Synthetic' };
const available = { available: true } as const;

const createdView = {
  work: {
    id: createdWorkId,
    title: workBody.title,
    packageVersion: workBody.packageVersion,
    revision: 1,
    inputRevision: 0,
    confirmedRevision: null,
    createdAt: '2026-12-27T15:00:00Z',
    updatedAt: '2026-12-27T15:00:00Z',
  },
  package: {
    id: 'synthetic',
    version: workBody.packageVersion,
    title: workBody.title,
    technical: false,
    fields: [],
    documents: [
      {
        id: 'statement',
        version: 'statement-v1',
        title: 'Statement',
        filename: 'statement.docx',
        checksum: 'a'.repeat(64),
        blocks: [],
        placeholders: [],
      },
    ],
  },
  session: null,
  fillingContext: undefined,
  facts: {
    version: 1 as const,
    values: {},
    manual: [],
    confirmed: [],
    candidates: [],
  },
  discrepancyFields: [],
  documents: [],
  runs: [],
  agentRuns: [],
  generations: [],
  cursor: '0',
  cleanupPending: false,
  pendingUploadCount: 0,
  availability: {
    analyze: available,
    generate: available,
    confirm: available,
    upload: available,
    remove: available,
    attach: available,
    updateRecognition: available,
  },
};

function appWith({
  analyze,
  createWork,
  idempotency,
}: {
  analyze?: Analyze;
  createWork?: CreateWork;
  idempotency?: IdempotencyApi;
}) {
  const options = stubHttpOptions();
  const app = createApp({
    logger: createLogger({
      service: 'api',
      environment: 'test',
      release: 'idempotency-route',
      level: 'fatal',
    }),
    environment: 'test',
    documentHttp: { ...options.documentHttp, access: memberAccess },
    workHttp: {
      ...options.workHttp,
      access: memberAccess,
      idempotency: idempotency ?? options.workHttp.idempotency,
      views: {
        ...options.workHttp.views,
        get: () => Promise.resolve(createdView),
      },
      intake: {
        ...options.workHttp.intake,
        ...(analyze && { analyzeWork: analyze }),
        ...(createWork && { createWork }),
      },
    },
  });
  return app;
}

async function withServer(
  app: ReturnType<typeof createApp>,
  run: (base: string) => Promise<void>,
): Promise<void> {
  const server = app.listen({ hostname: '127.0.0.1', port: 0 });
  try {
    const port = server.server?.port;
    if (port === undefined) throw new Error('No listener');
    await run(`http://127.0.0.1:${String(port)}`);
  } finally {
    await server.stop();
  }
}

function analyzeRequest(
  base: string,
  path: string,
  headers: Record<string, string> = {},
) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { cookie: 'session=ok', origin, ...headers },
  });
}

function createWorkRequest(
  base: string,
  body: unknown,
  key = crypto.randomUUID(),
) {
  return fetch(`${base}/api/v1/workspaces/local/works`, {
    method: 'POST',
    headers: {
      cookie: 'session=ok',
      origin,
      'content-type': 'application/json',
      'idempotency-key': key,
    },
    body: JSON.stringify(body),
  });
}

test('an analyze request without Idempotency-Key is refused in v1', async () => {
  let calls = 0;
  const app = appWith({
    analyze: () => {
      calls++;
      return Promise.resolve(runId);
    },
  });
  await withServer(app, async (base) => {
    const workId = crypto.randomUUID();
    const response = await analyzeRequest(
      base,
      `/api/v1/workspaces/local/works/${workId}/analyze`,
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: 'INVALID_IDEMPOTENCY_KEY' },
    });
  });
  expect(calls).toBe(0);
});

test('a malformed Idempotency-Key is refused with the key code', async () => {
  const app = appWith({ analyze: () => Promise.resolve(runId) });
  await withServer(app, async (base) => {
    const response = await analyzeRequest(
      base,
      `/api/v1/workspaces/local/works/${crypto.randomUUID()}/analyze`,
      { 'idempotency-key': 'not-a-uuid' },
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: 'INVALID_IDEMPOTENCY_KEY' },
    });
  });
});

test('the same key and input run the command once and replay the stored response', async () => {
  let calls = 0;
  const app = appWith({
    createWork: () => {
      calls++;
      return Promise.resolve(createdWorkId);
    },
  });
  await withServer(app, async (base) => {
    const key = crypto.randomUUID();
    const first = await createWorkRequest(base, workBody, key);
    const second = await createWorkRequest(base, workBody, key);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(await second.json()).toEqual(await first.json());
    expect(second.headers.get('content-type')).toBe(
      first.headers.get('content-type'),
    );
    expect(second.headers.get('cache-control')).toBe('no-store');
  });
  expect(calls).toBe(1);
});

test('a replay for a deleted work answers NOT_FOUND with the current request ID', async () => {
  const app = appWith({
    idempotency: {
      run: () =>
        Promise.resolve({ kind: 'resource_unavailable', replayed: true }),
    },
  });
  await withServer(app, async (base) => {
    const response = await createWorkRequest(base, {
      packageVersion: 'synthetic',
      title: 'Synthetic',
    });
    expect(response.status).toBe(404);
    const requestId = response.headers.get('x-request-id');
    expect(requestId).toBeTruthy();
    expect(await response.json()).toEqual({
      error: { code: 'NOT_FOUND', requestId },
    });
  });
});

test('analysis passes the verified key to the work command without requiring the HTTP response cache', async () => {
  const keys: (string | undefined)[] = [];
  const app = appWith({
    analyze: (_scope, { requestKey }) => {
      keys.push(requestKey);
      return Promise.resolve(runId);
    },
    idempotency: {
      run: () => Promise.reject(new Error('ANALYSIS_USED_HTTP_CACHE')),
    },
  });
  await withServer(app, async (base) => {
    const key = crypto.randomUUID();
    const response = await analyzeRequest(
      base,
      `/api/v1/workspaces/local/works/${crypto.randomUUID()}/analyze`,
      { 'idempotency-key': key },
    );
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ status: 'queued', runId });
    expect(keys).toEqual([key]);
  });
});

test('the same key with a different work body is a conflict and runs nothing new', async () => {
  let calls = 0;
  const app = appWith({
    createWork: () => {
      calls++;
      return Promise.resolve(createdWorkId);
    },
  });
  await withServer(app, async (base) => {
    const key = crypto.randomUUID();
    const first = await createWorkRequest(base, workBody, key);
    expect(first.status).toBe(201);
    const other = await createWorkRequest(
      base,
      { ...workBody, title: 'Other work' },
      key,
    );
    expect(other.status).toBe(409);
    expect(await other.json()).toMatchObject({
      error: { code: 'IDEMPOTENCY_CONFLICT' },
    });
  });
  expect(calls).toBe(1);
});

test('a request with the same key while the first runs is refused as in progress', async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markStarted: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const app = appWith({
    createWork: async () => {
      markStarted();
      await gate;
      return createdWorkId;
    },
  });
  await withServer(app, async (base) => {
    const key = crypto.randomUUID();
    const running = createWorkRequest(base, workBody, key);
    // Второй запрос приходит, когда первый уже захватил ключ и выполняет сценарий.
    await started;
    const parallel = await createWorkRequest(base, workBody, key);
    expect(parallel.status).toBe(409);
    expect(await parallel.json()).toMatchObject({
      error: { code: 'IDEMPOTENCY_IN_PROGRESS' },
    });
    release();
    expect((await running).status).toBe(201);
  });
});

test('a failed command releases the key so the same key runs again', async () => {
  let calls = 0;
  const app = appWith({
    createWork: () => {
      calls++;
      if (calls === 1) throw new AppError('NOT_READY', 'conflict');
      return Promise.resolve(createdWorkId);
    },
  });
  await withServer(app, async (base) => {
    const key = crypto.randomUUID();
    const failed = await createWorkRequest(base, workBody, key);
    expect(failed.status).toBe(409);
    expect(await failed.json()).toMatchObject({
      error: { code: 'NOT_READY' },
    });
    const retried = await createWorkRequest(base, workBody, key);
    expect(retried.status).toBe(201);
  });
  expect(calls).toBe(2);
});

test('work creation with an invalid body reports the input code before the command runs', async () => {
  const app = appWith({});
  await withServer(app, async (base) => {
    const response = await createWorkRequest(base, { title: 1 });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: 'INVALID_WORK_INPUT' },
    });
  });
});
