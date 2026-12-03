import { z } from 'zod';

export const registrySourceFields = {
  creditorSource: z
    .strictObject({
      registry: z.enum(['cbr', 'fns']),
      url: z
        .url()
        .regex(
          /^https:\/\/(?:www\.cbr\.ru\/finorg\/foinfo\/\?ogrn=|pb\.nalog\.ru\/search\.html#mode=search-ul&queryUl=)[15]\d{12}$/u,
        ),
      checkedAt: z.iso.datetime(),
    })
    .optional(),
  courtSources: z
    .strictObject({
      catalogueUrl: z.literal('https://arbitr.ru/'),
      contactUrl: z
        .url()
        .regex(/^https:\/\/[a-z0-9-]+\.arbitr\.ru\/about\/mode$/u),
      checkedAt: z.iso.datetime(),
      courtName: z.string().trim().min(1).max(250).optional(),
    })
    .optional(),
};

type SourceFields = {
  field: string;
  origin?: string | undefined;
  creditorSource?: unknown;
  courtSources?: unknown;
};

export function validateCreditorSource(
  { field, origin, creditorSource }: SourceFields,
  ctx: z.RefinementCtx,
) {
  if (
    creditorSource &&
    (origin !== 'inference' || (field !== 'debts' && field !== 'businessDebts'))
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['creditorSource'],
      message: 'Registry sources require a creditor inference',
    });
  }
}

export function validateCourtSources(
  { field, origin, courtSources }: SourceFields,
  ctx: z.RefinementCtx,
) {
  if (
    courtSources &&
    (origin !== 'inference' ||
      (field !== 'courtName' && field !== 'courtAddress'))
  )
    ctx.addIssue({
      code: 'custom',
      path: ['courtSources'],
      message: 'Court sources require an inferred court field',
    });
}
