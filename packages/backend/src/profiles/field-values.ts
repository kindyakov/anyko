import { z } from 'zod';

const fieldRowSchema = z.record(
  z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,39}$/),
  z.string().max(4000).nullable(),
);
export const fieldValueSchema = z
  .union([z.string().max(12000), z.array(fieldRowSchema).max(100)])
  .nullable();
export type FieldRow = z.infer<typeof fieldRowSchema>;
export type FieldValue = z.infer<typeof fieldValueSchema>;

export interface FieldDefinition<Field extends string = string> {
  key: Field;
  label: string;
  multiline: boolean;
  kind: 'text' | 'rows';
  valueType?: 'date' | 'money' | undefined;
  limits: { maxLength?: number | undefined; maxRows?: number | undefined };
  columns: { key: string; label: string; maxLength: number }[];
}

export type FieldKey = string;
export type FieldValues = Record<FieldKey, FieldValue>;
