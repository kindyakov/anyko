import { z } from 'zod';

const ordinal = z.number().int().positive();
const coordinate = z.number().min(0).max(1);
const bounds = z.tuple([coordinate, coordinate, coordinate, coordinate]);

export const documentFragmentSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9.]{0,63}$/u),
  position: z.discriminatedUnion('type', [
    z.object({
      type: z.literal('pdf'),
      page: ordinal,
      bbox: bounds.optional(),
    }),
    z.object({
      type: z.literal('raster'),
      frame: ordinal,
      bbox: bounds.optional(),
    }),
    z.object({
      type: z.literal('docx'),
      block: ordinal,
      visual: ordinal.optional(),
    }),
    z.object({ type: z.literal('source') }),
  ]),
  origin: z.enum(['native', 'ocr', 'unverified', 'unread']),
  kind: z.enum(['text', 'table', 'image', 'gap']),
  text: z.string().optional(),
  rows: z
    .array(
      z.array(
        z.object({
          text: z.string(),
          header: z.literal(true).optional(),
          colspan: ordinal.optional(),
          rowspan: ordinal.optional(),
        }),
      ),
    )
    .optional(),
  imagePath: z.string().optional(),
  continuationOf: z.string().optional(),
  partial: z.literal(true).optional(),
  reason: z
    .enum([
      'text-unread',
      'table-unread',
      'image-unavailable',
      'structure-unavailable',
    ])
    .optional(),
});

export type DocumentFragment = z.infer<typeof documentFragmentSchema>;
