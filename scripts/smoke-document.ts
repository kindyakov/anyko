import { basename } from 'node:path';

import { z } from 'zod';

import {
  documentResponseSchema,
  documentResultSchema,
} from '@anyko/contracts/documents';
import { sessionResponseSchema } from '@anyko/contracts/session';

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
async function request(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (cookie) headers.set('cookie', cookie);
  if (init.method && init.method !== 'GET') headers.set('origin', origin);
  return fetch(`${origin}/api${path}`, {
    ...init,
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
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
  const login = await request('/auth/sign-in/email', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: config.LOCAL_USER_EMAIL,
      password: config.LOCAL_USER_PASSWORD,
    }),
  });
  assert(login.ok, 'LOGIN_FAILED');
  const sessionCookies = login.headers.getSetCookie();
  if (production)
    assert(
      sessionCookies.some(
        (value) =>
          value.startsWith('__Secure-') &&
          /;\s*secure(?:;|$)/i.test(value) &&
          /;\s*httponly(?:;|$)/i.test(value),
      ),
      'SECURE_SESSION_COOKIE_MISSING',
    );
  cookie = sessionCookies.map((v) => v.split(';')[0]).join('; ');
  await login.body?.cancel();
  assert(cookie, 'SESSION_COOKIE_MISSING');
  const session = await request('/v1/session');
  assert(session.ok, 'SESSION_FAILED');
  const identity = sessionResponseSchema.parse(await session.json());
  if (production) {
    assert(
      identity.memberships.some(
        (membership) => membership.workspace.id === workspace,
      ),
      'BOOTSTRAP_WORKSPACE_MISSING',
    );
    await verifyWebAndEventStream();
  }
  const fixture = process.argv[2] ?? 'work/mineru/smoke-basic.pdf';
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
  if (production) {
    assert(
      parsed.processorVersion.endsWith('+cyrillic-pdf.2'),
      'MINERU_PDF_OCR_NOT_CONFIRMED',
    );
    const deleted = await request(`${recognitions}/${first.id}`, {
      method: 'DELETE',
      headers: { 'idempotency-key': crypto.randomUUID() },
    });
    assert(deleted.ok, 'SMOKE_DOCUMENT_DELETE_FAILED');
    await deleted.body?.cancel();
  }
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
    error instanceof Error ? error.message : 'DOCUMENT_SMOKE_FAILED',
  );
  process.exitCode = 1;
}
