import { z } from 'zod';

import { fieldKeySchema, fieldValueSchema } from './fields';
import { scanCheckSchema } from './scan-check';

export const factEvidenceQuoteMaxLength = 2000;

const candidateBaseSchema = z
  .object({
    field: fieldKeySchema,
    value: fieldValueSchema.refine(
      (value) =>
        value !== null &&
        (typeof value !== 'string' || value.trim().length > 0),
    ),
    evidence: z
      .array(
        z
          .object({
            documentId: z.uuid(),
            imagePath: z.string().max(240).nullable(),
            quote: z.string().max(factEvidenceQuoteMaxLength),
            scanCheck: scanCheckSchema.optional(),
            page: z.number().int().min(1).optional(),
            fragment: z
              .strictObject({
                revision: z.number().int().positive(),
                id: z.string().regex(/^[a-z][a-z0-9.]{0,63}$/u),
              })
              .optional(),
          })
          .strict(),
      )
      .min(1)
      .max(12),
  })
  .strict();

export const extractedCandidateSchema = candidateBaseSchema.safeExtend({
  origin: z.enum(['document', 'context']).optional(),
});

export const candidateSchema = candidateBaseSchema
  .safeExtend({
    origin: z.enum(['document', 'context', 'inference']).optional(),
    explanation: z.string().trim().min(1).max(2000).optional(),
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
  })
  .superRefine(
    ({ field, origin, explanation, courtSources, creditorSource }, ctx) => {
      if (
        creditorSource &&
        (origin !== 'inference' ||
          (field !== 'debts' && field !== 'businessDebts'))
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['creditorSource'],
          message: 'Registry sources require a creditor inference',
        });
      }
      if ((origin === 'inference') !== (explanation !== undefined))
        ctx.addIssue({
          code: 'custom',
          path: ['explanation'],
          message: 'Only inferred values require an explanation',
        });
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
    },
  );
