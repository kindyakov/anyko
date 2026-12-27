import { z } from 'zod';

const findingSchema = z.object({
  requirementKey: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u),
  documentId: z.uuid(),
  page: z.number().int().positive().optional(),
  fragmentId: z
    .string()
    .regex(/^[a-z][a-z0-9.]{0,63}$/u)
    .optional(),
});

export type MaterialType = { key: string; label: string };
export type MaterialLocation = {
  id: string;
  page?: number | undefined;
  block?: number | undefined;
  excerpt?: string | undefined;
  imagePath?: string | undefined;
};

function findings<T>(input: unknown, schema: z.ZodType<T>): T[] {
  if (!Array.isArray(input)) return [];
  return input.slice(0, 100).flatMap((raw: unknown) => {
    const parsed = schema.safeParse(raw);
    return parsed.success ? [parsed.data] : [];
  });
}

export function parseMaterialFindings(input: unknown) {
  return findings(input, findingSchema);
}
