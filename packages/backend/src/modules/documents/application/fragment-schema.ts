import { z } from 'zod';

export const fragmentEntry = 'source-fragments.json';
export const fragmentEntryLimit = 384 * 1024;
const positiveInt = z.number().int().positive();
const coordinate = z.number().min(0).max(1);
const bounds = z
  .tuple([coordinate, coordinate, coordinate, coordinate])
  .refine(([left, top, right, bottom]) => left < right && top < bottom);

const position = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('pdf'),
    page: positiveInt,
    bbox: bounds.optional(),
  }),
  z.strictObject({
    type: z.literal('raster'),
    frame: positiveInt,
    bbox: bounds.optional(),
  }),
  z.strictObject({
    type: z.literal('docx'),
    block: positiveInt,
    visual: positiveInt.optional(),
  }),
  z.strictObject({ type: z.literal('source') }),
]);
const fragmentId = z.string().regex(/^[a-z][a-z0-9.]{0,63}$/u);
const imagePath = z
  .string()
  .max(240)
  .regex(/^images\/[a-zA-Z0-9_.-]+\.(?:jpg|jpeg|png|webp)$/iu);
const cell = z.strictObject({
  text: z.string().max(4000),
  header: z.literal(true).optional(),
  colspan: positiveInt.max(999).optional(),
  rowspan: positiveInt.max(999).optional(),
});
const fragment = z
  .strictObject({
    id: fragmentId,
    position,
    origin: z.enum(['native', 'ocr', 'unverified', 'unread']),
    kind: z.enum(['text', 'table', 'image', 'gap']),
    text: z.string().min(1).max(4000).optional(),
    rows: z.array(z.array(cell)).optional(),
    imagePath: imagePath.optional(),
    continuationOf: fragmentId.optional(),
    partial: z.literal(true).optional(),
    reason: z
      .enum([
        'text-unread',
        'table-unread',
        'image-unavailable',
        'structure-unavailable',
      ])
      .optional(),
  })
  .refine((item) => {
    if ((item.kind === 'gap') !== (item.origin === 'unread')) return false;
    if ((item.kind === 'gap') !== (item.reason !== undefined)) return false;
    if ((item.kind === 'text') !== (item.text !== undefined)) return false;
    return item.kind === 'table' || (!item.rows && !item.continuationOf);
  });

export const fragmentCatalogSchema = z
  .strictObject({
    version: z.literal(1),
    fragments: z.array(fragment).max(4096),
    truncated: z.boolean(),
  })
  .refine(({ fragments }) => {
    const found = new Map<string, z.infer<typeof fragment>>();
    for (const item of fragments) {
      if (found.has(item.id)) return false;
      if (item.continuationOf) {
        const start = found.get(item.continuationOf);
        if (
          start?.kind !== 'table' ||
          start.position.type !== 'pdf' ||
          item.position.type !== 'pdf' ||
          start.position.page >= item.position.page
        )
          return false;
      }
      found.set(item.id, item);
    }
    return true;
  });

export type SourceFragmentCatalog = z.infer<typeof fragmentCatalogSchema>;
export type SourceFragment = SourceFragmentCatalog['fragments'][number];
