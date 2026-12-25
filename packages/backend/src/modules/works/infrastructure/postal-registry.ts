import { z } from 'zod';

import { diagnoseFailure, type Logger } from '@anyko/logger';

import type { PostalCodeLookup } from '..';

const normalizedAddresses = z.array(
  z.object({
    id: z.string(),
    index: z.string().nullish(),
    'quality-code': z.string(),
    'validation-code': z.string(),
  }),
);

export function createPostalCodeLookup(
  config:
    | {
        token: string;
        userKey: string;
        timeoutMs: number;
      }
    | undefined,
  request: (url: string, init?: RequestInit) => Promise<Response> = fetch,
  logger?: Pick<Logger, 'warn'>,
): PostalCodeLookup {
  const unavailable = (
    errorCode: string,
    correlationId?: string,
    statusCode?: number,
  ) => {
    logger?.warn({
      event: 'postal_lookup_unavailable',
      provider: 'pochta',
      errorCode,
      correlationId,
      failure: diagnoseFailure(undefined, {
        code: errorCode,
        message: 'Не удалось получить индекс от Почты России.',
        operation: 'works.lookupPostalCode',
      }),
      ...(statusCode !== undefined && { statusCode }),
    });
    return { status: 'unavailable' } as const;
  };
  return async (address, correlationId) => {
    if (!config) return { status: 'unconfigured' };
    try {
      const response = await request(
        'https://otpravka-api.pochta.ru/1.0/clean/address',
        {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(config.timeoutMs),
          headers: {
            Authorization: `AccessToken ${config.token}`,
            'X-User-Authorization': `Basic ${config.userKey}`,
            'Content-Type': 'application/json;charset=UTF-8',
          },
          body: JSON.stringify([
            { id: 'address', 'original-address': address },
          ]),
        },
      );
      if (!response.ok)
        return unavailable('POCHTA_HTTP_ERROR', correlationId, response.status);
      const result = normalizedAddresses.safeParse(await response.json());
      if (!result.success)
        return unavailable('POCHTA_INVALID_RESPONSE', correlationId);
      const [match] = result.data;
      if (
        result.data.length !== 1 ||
        match?.id !== 'address' ||
        match['quality-code'] !== 'GOOD' ||
        match['validation-code'] !== 'VALIDATED' ||
        !match.index ||
        !/^\d{6}$/u.test(match.index)
      )
        return { status: 'notFound' };
      return { status: 'found', postalCode: match.index };
    } catch (error) {
      return unavailable(
        error instanceof SyntaxError
          ? 'POCHTA_INVALID_RESPONSE'
          : error instanceof Error && error.name === 'TimeoutError'
            ? 'POCHTA_TIMEOUT'
            : 'POCHTA_REQUEST_FAILED',
        correlationId,
      );
    }
  };
}
