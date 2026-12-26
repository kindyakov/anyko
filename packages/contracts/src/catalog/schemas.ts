import { z } from 'zod';

import { fieldKeySchema } from './fields';

export const previewParagraphSchema = z.object({
  text: z.string(),
  align: z.enum(['left', 'center', 'right', 'justify']),
  bold: z.boolean(),
  fontSize: z.number(),
  indent: z.number(),
  after: z.number(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  boldFields: z.array(z.string()).optional(),
  left: z.number().optional(),
  right: z.number().optional(),
  marker: z.object({ list: z.string(), pattern: z.string() }).optional(),
});
export const previewCellSchema = z.object({
  paragraphs: z.array(previewParagraphSchema),
  span: z.number().int().min(1),
  rowSpan: z.number().int().min(1).default(1),
  merge: z.enum(['none', 'start', 'continue']),
});
export const previewRowSchema = z.object({
  repeat: fieldKeySchema.nullable(),
  cells: z.array(previewCellSchema),
});
export const previewBlockSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('paragraph'), paragraph: previewParagraphSchema }),
  z.object({
    kind: z.literal('table'),
    widths: z.array(z.number()),
    bordered: z.boolean().default(true),
    rows: z.array(previewRowSchema),
  }),
]);
export const documentTemplateSchema = z.object({
  id: z.string(),
  version: z.string(),
  title: z.string(),
  filename: z.string(),
  checksum: z.string().regex(/^[a-f0-9]{64}$/),
  margins: z
    .object({
      top: z.number().nonnegative(),
      right: z.number().nonnegative(),
      bottom: z.number().nonnegative(),
      left: z.number().nonnegative(),
    })
    .optional(),
  blocks: z.array(previewBlockSchema),
  filling: z
    .object({
      functionId: z.enum(['bfl-v1', 'bfl-v2']),
      layout: z.enum(['statement', 'inventory', 'creditors']),
      splitAttachments: z.boolean().optional(),
      monthlyIncomeWording: z.boolean().optional(),
      transactionWording: z
        .object({ yes: z.string(), no: z.string() })
        .optional(),
    })
    .optional(),
  placeholders: z
    .array(
      z.union([
        z.object({
          tag: z.string(),
          field: fieldKeySchema,
          placeholder: z.string(),
        }),
        z.object({
          tag: z.string(),
          field: z.string(),
          placeholder: z.literal('identity'),
        }),
      ]),
    )
    .optional(),
});
export const documentPackageSchema = z.object({
  id: z.string(),
  version: z.string(),
  title: z.string(),
  technical: z.boolean(),
  defaultDocumentDate: z.boolean().optional(),
  attachments: z
    .array(
      z.object({
        documentId: z.string().regex(/^package:[a-z-]+$/u),
        description: z.string().min(1),
        category: z.string().min(1),
        originalOnly: z.boolean(),
      }),
    )
    .optional(),
  fields: z.array(
    z.object({
      key: fieldKeySchema,
      label: z.string(),
      multiline: z.boolean(),
      kind: z.enum(['text', 'rows']),
      choices: z
        .array(z.object({ value: z.string(), label: z.string() }))
        .optional(),
      valueType: z
        .enum(['inn', 'snils', 'passport', 'address', 'date', 'money'])
        .optional(),
      limits: z.object({
        maxLength: z.number().int().positive().optional(),
        maxRows: z.number().int().positive().optional(),
      }),
      columns: z.array(
        z.object({
          key: fieldKeySchema,
          label: z.string(),
          maxLength: z.number().int().positive(),
        }),
      ),
    }),
  ),
  documents: z.array(documentTemplateSchema).min(1).max(30),
});
export const packagesResponseSchema = z.object({
  packages: z.array(documentPackageSchema),
});
export type DocumentPackage = z.infer<typeof documentPackageSchema>;
export type DocumentTemplate = z.infer<typeof documentTemplateSchema>;
export type PreviewBlock = z.infer<typeof previewBlockSchema>;
export type PreviewParagraph = z.infer<typeof previewParagraphSchema>;
export type PreviewRow = z.infer<typeof previewRowSchema>;
export const generationFileSchema = z.object({
  id: z.uuid(),
  templateVersion: z.string(),
  title: z.string(),
  filename: z.string(),
  status: z.enum(['queued', 'succeeded', 'failed']),
  errorCode: z.string().nullable(),
});
