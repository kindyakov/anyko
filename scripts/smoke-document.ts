import { createHash } from 'node:crypto';
import { basename } from 'node:path';

import { strFromU8, unzipSync } from 'fflate';
import { z } from 'zod';

import {
  documentResponseSchema,
  documentResultSchema,
} from '@anyko/contracts/documents';
import { sessionResponseSchema } from '@anyko/contracts/session';
import { workResponseSchema } from '@anyko/contracts/works';

const production = process.env.ANYKO_PRODUCTION_SMOKE === 'true';
const config = z
  .object({
    LOCAL_USER_EMAIL: z.email(),
    LOCAL_USER_PASSWORD: z.string().min(1),
    APP_ORIGIN: z.url().default('http://anyko.localhost:3020'),
  })
  .parse(
    production
      ? {
          APP_ORIGIN: process.env.APP_ORIGIN,
          LOCAL_USER_EMAIL: process.env.ANYKO_BOOTSTRAP_EMAIL,
          LOCAL_USER_PASSWORD: process.env.ANYKO_BOOTSTRAP_PASSWORD,
        }
      : process.env,
  );
const origin = config.APP_ORIGIN;
const workspace = production ? 'production' : 'local';
const recognitions = `/v1/workspaces/${workspace}/recognitions`;
let cookie = '';
async function request(path: string, init: RequestInit = {}, session = cookie) {
  const headers = new Headers(init.headers);
  if (session) headers.set('cookie', session);
  if (init.method && init.method !== 'GET') headers.set('origin', origin);
  return fetch(`${origin}/api${path}`, {
    ...init,
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
}

async function signIn(email: string, password: string) {
  const login = await request(
    '/auth/sign-in/email',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    },
    '',
  );
  assert(login.ok, 'LOGIN_FAILED');
  const cookies = login.headers.getSetCookie();
  await login.body?.cancel();
  if (production)
    assert(
      cookies.some(
        (value) =>
          value.startsWith('__Secure-') &&
          /;\s*secure(?:;|$)/i.test(value) &&
          /;\s*httponly(?:;|$)/i.test(value),
      ),
      'SECURE_SESSION_COOKIE_MISSING',
    );
  assert(cookies.length, 'SESSION_COOKIE_MISSING');
  return cookies.map((value) => value.split(';')[0]).join('; ');
}

async function readSession(session: string) {
  const response = await request('/v1/session', {}, session);
  assert(response.ok, 'SESSION_FAILED');
  return sessionResponseSchema.parse(await response.json());
}

async function assertDenied(path: string, session: string) {
  const response = await request(path, {}, session);
  assert(
    [403, 404].includes(response.status),
    'CROSS_WORKSPACE_ACCESS_NOT_DENIED',
  );
  const error = z
    .object({
      error: z.object({
        code: z.enum(['FORBIDDEN', 'NOT_FOUND']),
        requestId: z.string().min(1),
      }),
    })
    .parse(await response.json()).error;
  assert(
    response.headers.get('x-request-id') === error.requestId,
    'DENIAL_REQUEST_ID_MISMATCH',
  );
  return error.requestId;
}

async function verifyGeneration(workId: string, marker: string, peer: string) {
  const path = `/v1/workspaces/${workspace}/works/${workId}`;
  const read = async () => {
    const response = await request(path);
    assert(response.ok, 'ACCEPTANCE_WORK_UNAVAILABLE');
    return workResponseSchema.parse(await response.json());
  };
  const before = await read();
  assert(
    before.work.title === 'Anyko release acceptance' &&
      before.documents.length === 0 &&
      before.work.confirmedRevision === before.work.revision &&
      before.availability.generate.available,
    'CONFIRMED_SYNTHETIC_WORK_REQUIRED',
  );
  const existing = new Set(before.generations.map(({ id }) => id));
  const queued = await request(`${path}/generate`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({ revision: before.work.revision }),
  });
  assert(queued.status === 202, 'ACCEPTANCE_GENERATION_NOT_QUEUED');
  await queued.body?.cancel();
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    const current = await read();
    assert(
      current.work.revision === before.work.revision,
      'ACCEPTANCE_WORK_CHANGED',
    );
    const fresh = current.generations.filter(({ id }) => !existing.has(id));
    assert(fresh.length <= 1, 'ACCEPTANCE_GENERATION_AMBIGUOUS');
    const generation = fresh[0];
    if (!generation || generation.status === 'queued') {
      await Bun.sleep(1000);
      continue;
    }
    assert(
      generation.status === 'succeeded' &&
        generation.confirmed &&
        generation.revision === before.work.revision &&
        generation.files.length,
      'CONFIRMED_GENERATION_FAILED',
    );
    let markerFound = false;
    const files = [];
    for (const file of generation.files) {
      assert(
        file.status === 'succeeded' && file.filename.endsWith('.docx'),
        'DOCX_REQUIRED',
      );
      const download = `${path}/generations/${generation.id}/files/${file.id}`;
      const response = await request(download);
      assert(response.ok, 'DOCX_DOWNLOAD_FAILED');
      const bytes = new Uint8Array(await response.arrayBuffer());
      const entries = unzipSync(bytes, {
        filter: ({ name }) =>
          name === '[Content_Types].xml' || name === 'word/document.xml',
      });
      const document = entries['word/document.xml'];
      assert(entries['[Content_Types].xml'] && document, 'INVALID_DOCX');
      markerFound ||= strFromU8(document)
        .replace(/<[^>]+>/g, '')
        .includes(marker);
      files.push({
        fileId: file.id,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        denialRequestId: await assertDenied(download, peer),
      });
    }
    assert(markerFound, 'DOCX_SYNTHETIC_MARKER_MISSING');
    return {
      workId,
      generationId: generation.id,
      files,
    };
  }
  throw new Error('ACCEPTANCE_GENERATION_TIMED_OUT');
}
function assert(value: unknown, code: string): asserts value {
  if (!value) throw new Error(code);
}

async function verifyWebAndEventStream() {
  const home = await fetch(origin, {
    headers: { cookie },
    redirect: 'manual',
    signal: AbortSignal.timeout(30000),
  });
  const location = home.headers.get('location');
  assert(
    home.status === 307 &&
      location &&
      new URL(location, origin).href === `${origin}/w/${workspace}/works`,
    'WEB_WORKSPACE_REDIRECT_FAILED',
  );
  await home.body?.cancel();

  const events = await request(`/v1/workspaces/${workspace}/events`);
  assert(
    events.ok &&
      events.headers.get('content-type')?.startsWith('text/event-stream'),
    'EVENT_STREAM_NOT_OPEN',
  );
  const reader = events.body?.pipeThrough(new TextDecoderStream()).getReader();
  assert(reader, 'EVENT_STREAM_BODY_MISSING');
  try {
    let received = '';
    while (received.length < 8192) {
      const { value, done } = await reader.read();
      if (done) break;
      received += value;
      if (received.includes('event: ready\n')) return;
    }
    throw new Error('EVENT_STREAM_NOT_READY');
  } finally {
    await reader.cancel();
  }
}

try {
  const acceptance = process.argv.includes('--acceptance');
  const fixture = process.argv[2] ?? 'work/mineru/smoke-basic.pdf';
  const acceptanceConfig = acceptance
    ? z
        .object({
          ANYKO_ACCEPTANCE_PEER_EMAIL: z.email().endsWith('@example.test'),
          ANYKO_ACCEPTANCE_PEER_PASSWORD: z.string().min(12),
          ANYKO_ACCEPTANCE_WORK_ID: z.uuid(),
          ANYKO_ACCEPTANCE_DOCX_MARKER: z
            .string()
            .regex(/^[\p{L}\p{N} -]{5,80}$/u),
        })
        .safeParse(process.env)
    : undefined;
  assert(
    !acceptance ||
      (acceptanceConfig?.success &&
        production &&
        config.LOCAL_USER_EMAIL.endsWith('@example.test') &&
        config.LOCAL_USER_EMAIL !==
          acceptanceConfig.data.ANYKO_ACCEPTANCE_PEER_EMAIL &&
        process.argv[3] === '--acceptance' &&
        process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0'),
    'INVALID_ACCEPTANCE_CONFIG',
  );
  assert(
    !production || new URL(origin).protocol === 'https:',
    'HTTPS_REQUIRED',
  );
  if (production) {
    const signup = await request('/auth/sign-up/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: `production-smoke-${crypto.randomUUID()}@example.test`,
        name: 'Smoke',
        password: crypto.randomUUID(),
      }),
    });
    assert(
      [400, 403, 404, 405].includes(signup.status),
      'PUBLIC_SIGN_UP_ENABLED',
    );
    await signup.body?.cancel();
  }
  assert(
    (await request(recognitions)).status === 401,
    'ANONYMOUS_ACCESS_NOT_DENIED',
  );
  cookie = await signIn(config.LOCAL_USER_EMAIL, config.LOCAL_USER_PASSWORD);
  const identity = await readSession(cookie);
  if (production) {
    assert(
      identity.memberships.some(
        (membership) => membership.workspace.id === workspace,
      ),
      'BOOTSTRAP_WORKSPACE_MISSING',
    );
    await verifyWebAndEventStream();
  }
  const credentials = acceptanceConfig?.success
    ? acceptanceConfig.data
    : undefined;
  let peer = '';
  if (credentials) {
    peer = await signIn(
      credentials.ANYKO_ACCEPTANCE_PEER_EMAIL,
      credentials.ANYKO_ACCEPTANCE_PEER_PASSWORD,
    );
    const other = await readSession(peer);
    assert(
      other.user.id !== identity.user.id &&
        other.memberships.length > 0 &&
        other.memberships.every(
          ({ workspace: member }) => member.id !== workspace,
        ),
      'DISTINCT_WORKSPACE_REQUIRED',
    );
  }
  const filename = basename(fixture);
  const file = await Bun.file(fixture).bytes();
  const key = crypto.randomUUID();
  const upload = async (bytes: Uint8Array) => {
    const form = new FormData();
    form.append('file', new File([Uint8Array.from(bytes)], filename));
    return request(recognitions, {
      method: 'POST',
      headers: { 'idempotency-key': key },
      body: form,
    });
  };
  const accepted = await upload(file);
  assert(accepted.status === 202, 'UPLOAD_NOT_ACCEPTED');
  const first = documentResponseSchema.parse(await accepted.json()).document;
  const trace = credentials
    ? {
        requestId: accepted.headers.get('x-request-id'),
        correlationId: accepted.headers.get('x-correlation-id'),
      }
    : undefined;
  if (trace) {
    assert(trace.requestId && trace.correlationId, 'OCR_TRACE_MISSING');
    console.info(JSON.stringify({ documentId: first.id, ...trace }));
  }
  const duplicate = await upload(file);
  assert(duplicate.status === 202, 'DUPLICATE_NOT_ACCEPTED');
  assert(
    documentResponseSchema.parse(await duplicate.json()).document.id ===
      first.id,
    'IDEMPOTENCY_FAILED',
  );
  const changed = new Uint8Array([...file, 10]);
  assert(
    (await upload(changed)).status === 409,
    'IDEMPOTENCY_CONFLICT_NOT_REJECTED',
  );
  const end = Date.now() + (production ? 270000 : 180000);
  let status = first.status;
  while (Date.now() < end) {
    const response = await request(`${recognitions}/${first.id}`);
    assert(response.ok, 'STATUS_QUERY_FAILED');
    status = documentResponseSchema.parse(await response.json()).document
      .status;
    if (status === 'succeeded' || status === 'failed') break;
    await Bun.sleep(1000);
  }
  assert(status === 'succeeded', 'OCR_DID_NOT_SUCCEED');
  const result = await request(`${recognitions}/${first.id}/result`);
  assert(result.ok, 'RESULT_QUERY_FAILED');
  const parsed = documentResultSchema.parse(await result.json());
  assert(parsed.markdown.includes('ANYKO'), 'OCR_MARKER_MISSING');
  const sourceDenials = peer
    ? [
        await assertDenied(`${recognitions}/${first.id}/source`, peer),
        await assertDenied(`${recognitions}/${first.id}/result`, peer),
      ]
    : undefined;
  if (production) {
    assert(
      parsed.processorVersion.endsWith('+cyrillic-pdf.3'),
      'MINERU_PDF_OCR_NOT_CONFIRMED',
    );
    const deleted = await request(`${recognitions}/${first.id}`, {
      method: 'DELETE',
      headers: { 'idempotency-key': crypto.randomUUID() },
    });
    assert(deleted.ok, 'SMOKE_DOCUMENT_DELETE_FAILED');
    await deleted.body?.cancel();
  }
  const generation = credentials
    ? await verifyGeneration(
        credentials.ANYKO_ACCEPTANCE_WORK_ID,
        credentials.ANYKO_ACCEPTANCE_DOCX_MARKER,
        peer,
      )
    : undefined;
  console.info(
    JSON.stringify({
      anonymousDenied: true,
      session: true,
      documentId: first.id,
      filename,
      idempotency: true,
      conflictRejected: true,
      status,
      processorVersion: parsed.processorVersion,
      ocrMarker: true,
      ...(trace ? { trace, sourceDenials, generation } : {}),
    }),
  );
  if (!production)
    await Bun.write(
      `work/document-smoke-${filename}.json`,
      JSON.stringify({
        documentId: first.id,
        status,
        processorVersion: parsed.processorVersion,
      }),
    );
} catch (error) {
  console.error(
    error instanceof z.ZodError
      ? 'SMOKE_RESPONSE_SCHEMA_MISMATCH'
      : error instanceof Error
        ? error.message
        : 'DOCUMENT_SMOKE_FAILED',
  );
  process.exitCode = 1;
}
