import { expect, mock, test } from 'bun:test';

import type { LogEvent } from '@anyko/logger';

import { createPostalCodeLookup } from './postal-registry';

const config = { token: 'test-token', userKey: 'test-key', timeoutMs: 1000 };
const valid = {
  id: 'address',
  index: '101000',
  'quality-code': 'GOOD',
  'validation-code': 'VALIDATED',
};

test('Pochta lookup sends only the address and accepts a single validated index', async () => {
  const request = async (url: string, init?: RequestInit) => {
    expect(url).toBe('https://otpravka-api.pochta.ru/1.0/clean/address');
    expect(init?.redirect).toBe('error');
    const headers = new Headers(init?.headers);
    expect(headers.get('Authorization')).toBe('AccessToken test-token');
    expect(headers.get('X-User-Authorization')).toBe('Basic test-key');
    const body = init?.body;
    if (typeof body !== 'string')
      throw new Error('Postal API request body was not JSON text');
    expect(JSON.parse(body)).toEqual([
      { id: 'address', 'original-address': 'г. Москва, ул. Мясницкая, д. 26' },
    ]);
    await Promise.resolve();
    return Response.json([valid]);
  };
  expect(
    await createPostalCodeLookup(
      config,
      request,
    )('г. Москва, ул. Мясницкая, д. 26'),
  ).toEqual({ status: 'found', postalCode: '101000' });
});

test('ambiguous and unvalidated indices stay empty and provider failures are recoverable', async () => {
  const result = async (rows: unknown[]) =>
    createPostalCodeLookup(config, () => Promise.resolve(Response.json(rows)))(
      'г. Москва',
    );
  expect(await result([valid, { ...valid, index: '101001' }])).toEqual({
    status: 'notFound',
  });
  expect(
    await result([{ ...valid, 'validation-code': 'NOT_VALIDATED' }]),
  ).toEqual({ status: 'notFound' });
  expect(await result([{ ...valid, index: '123' }])).toEqual({
    status: 'notFound',
  });
  const request = () => Promise.resolve(new Response(null, { status: 503 }));
  expect(await createPostalCodeLookup(config, request)('г. Москва')).toEqual({
    status: 'unavailable',
  });
  expect(await createPostalCodeLookup(undefined, request)('г. Москва')).toEqual(
    { status: 'unconfigured' },
  );
});

test('logs a failed provider response without address or credentials', async () => {
  const warn = mock<(event: LogEvent) => void>(() => {});
  const lookup = createPostalCodeLookup(
    config,
    () => Promise.resolve(new Response('provider detail', { status: 401 })),
    { warn },
  );
  expect(await lookup('private address', 'lookup-1')).toEqual({
    status: 'unavailable',
  });
  expect(warn.mock.calls[0]?.[0]).toMatchObject({
    event: 'postal_lookup_unavailable',
    provider: 'pochta',
    errorCode: 'POCHTA_HTTP_ERROR',
    correlationId: 'lookup-1',
    statusCode: 401,
    failure: { operation: 'works.lookupPostalCode' },
  });
  expect(JSON.stringify(warn.mock.calls)).not.toMatch(
    /private address|provider detail|test-token|test-key/u,
  );
});
