import { z } from 'zod';

export const scanCheckSchema = z.strictObject({
  status: z.enum([
    'matching',
    'different',
    'required',
    'unavailable',
    'missing_first',
  ]),
  first: z.enum(['ocr', 'unverified', 'unread', 'native']),
  reads: z.array(
    z.strictObject({
      text: z.string().max(2000).nullable(),
      shared: z.literal(true).optional(),
      costs: z.array(z.number().nonnegative().nullable()),
    }),
  ),
});
