import { z } from 'zod';

import { documentPackageSchema, fieldValuesSchema } from '../catalog';

const change = z.enum(['added', 'removed', 'changed']);
const form = z.object({ version: z.string(), title: z.string() });
const role = z.object({ label: z.string(), role: z.string().nullable() });
const result = z.object({ version: z.string(), values: fieldValuesSchema });

const rendering = z.object({
  package: documentPackageSchema,
  values: fieldValuesSchema,
  context: z.object({
    referenceDate: z.iso.date(),
    defaultDocumentDate: z.string().nullable(),
  }),
  needsReview: z.array(z.string()),
});

export const comparePackageQuery = z.strictObject({
  targetVersion: z.string().min(1).max(100),
});

export const packageComparisonSchema = z.object({
  fromVersion: z.string(),
  toVersion: z.string(),
  revision: z.number().int().nonnegative(),
  comparison: z.string().regex(/^[a-f0-9]{64}$/u),
  forms: z.array(
    z.object({
      id: z.string(),
      change,
      before: form.nullable(),
      after: form.nullable(),
    }),
  ),
  roles: z.array(
    z.object({
      key: z.string(),
      transfer: z.enum(['keep', 'review', 'new']),
      before: role.nullable(),
      after: role.nullable(),
      hasDecision: z.boolean(),
    }),
  ),
  requirements: z.array(
    z.object({
      key: z.string(),
      change,
      before: z.string().nullable(),
      after: z.string().nullable(),
    }),
  ),
  renderings: z.object({ before: rendering, after: rendering }),
  result: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      before: result.nullable(),
      after: result.nullable(),
    }),
  ),
});
export type PackageComparison = z.infer<typeof packageComparisonSchema>;
