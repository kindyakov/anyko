import { z } from 'zod';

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
): PostalCodeLookup {
  return async (address) => {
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
      if (!response.ok) return { status: 'unavailable' };
      const result = normalizedAddresses.safeParse(await response.json());
      if (!result.success) return { status: 'unavailable' };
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
    } catch {
      return { status: 'unavailable' };
    }
  };
}
