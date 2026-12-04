import type { AnalysisGoal } from './analysis-plan';
import type { FieldDefinition } from './field-values';

interface FactInstructionContext {
  fieldValues: string;
  quotes: string;
}

export interface AgentPolicy {
  extraction(
    fields: readonly FieldDefinition[],
    context: FactInstructionContext & { documentId: string },
  ): string;
  extractionSource(source: {
    documentId: string;
    text: string;
    visuals: readonly { path: string; description: string }[];
  }): string;
  reconciliation(
    fields: readonly FieldDefinition[],
    context: FactInstructionContext,
  ): string;
  chat(fields: readonly FieldDefinition[]): string;
  checklist: string;
  filledFieldReview?: string;
  lookups: Readonly<
    Record<'chat' | 'reconciliation', NonNullable<AnalysisGoal['lookups']>>
  >;
}
