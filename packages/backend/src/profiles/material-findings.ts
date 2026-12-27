import { z } from 'zod';

export const maxMaterialFindings = 100;

export const materialFindingSchema = z.object({
  requirementKey: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u),
  documentId: z.uuid(),
  page: z.number().int().positive().optional(),
  fragmentId: z
    .string()
    .regex(/^[a-z][a-z0-9.]{0,63}$/u)
    .optional(),
});

export function readMaterialFindingList<T>(
  input: unknown,
  schema: z.ZodType<T>,
): T[] {
  if (!Array.isArray(input)) return [];
  return input.slice(0, maxMaterialFindings).flatMap((item: unknown) => {
    const finding = schema.safeParse(item);
    return finding.success ? [finding.data] : [];
  });
}
