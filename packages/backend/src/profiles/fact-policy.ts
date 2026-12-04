import type { z } from 'zod';

import type { createAnalysisDiscrepancySchemas } from './analysis-discrepancy';
import type { Candidate } from './candidate';
import type {
  FieldDefinition,
  FieldKey,
  FieldValue,
  FieldValues,
} from './field-values';
import type { WorkFacts } from './work-facts';

type AnalysisSchemas = ReturnType<
  typeof createAnalysisDiscrepancySchemas<string>
>;
type Row = Record<string, string | null>;

export interface FactSourceText {
  documentId: string;
  text: string;
}

export interface SourceChecks {
  hasNewerBalance(row: Row): boolean;
  supportsBalance(row: Row, evidence: Candidate['evidence']): boolean;
}

export interface FactPolicy {
  readonly fieldDefinitions: readonly FieldDefinition[];
  readonly fieldKeySchema: z.ZodType<string>;
  readonly fieldValuesSchema: z.ZodType<FieldValues>;
  readonly candidateSchema: z.ZodType<Candidate>;
  readonly analysisDiscrepancySchema: AnalysisSchemas['analysisDiscrepancySchema'];
  readonly analysisMissingFieldSchema: AnalysisSchemas['analysisMissingFieldSchema'];
  readonly extractedCandidateSchema: z.ZodType<
    Pick<Candidate, 'field' | 'value' | 'evidence' | 'origin'>
  >;
  readonly factsSchema: z.ZodType<WorkFacts>;
  modelFields?(fields: readonly FieldDefinition[]): readonly FieldDefinition[];
  modelRowCount?(field: FieldDefinition): 'one' | 'at-most-one' | undefined;
  requiresCourtLookup?(key: FieldKey): boolean;
  emptyFieldValues: () => FieldValues;
  readFieldValues: (input: unknown) => FieldValues;
  fieldIdentity: (key: string) => readonly string[];
  isCalendarDateField: (key: string) => boolean;
  isRublesField: (key: string) => boolean;
  isRublesColumn: (field: string, column: string) => boolean;
  compareText(key: string, value: string): string;
  automaticValue: (
    candidate: Candidate,
    context?: { sources?: readonly FactSourceText[] | undefined },
  ) => FieldValue;
  valueWithRemainingEvidence: (candidate: Candidate) => FieldValue;
  debtSourceChecks: (sources: readonly FactSourceText[]) => SourceChecks;
  requiresSourceTextForAbsence: (field: FieldKey) => boolean;
  passportCitation: (text: string) => string | undefined;
  readonly employmentIncomeField?: FieldKey;
  readonly citizenshipField?: FieldKey;
  readonly previousNamesField?: FieldKey;
  usesBankObligations: (key: string, values: FieldValue[]) => boolean;
  reconcileObligations: (
    saved: FieldValue,
    found: Candidate[],
    checks?: SourceChecks,
    sources?: readonly FactSourceText[],
  ) => { value: FieldValue; missingCurrentBalance: boolean };
  containsObligations: (saved: FieldValue, proposed: FieldValue) => boolean;
  fillsObligationType: (row: Row, old: Row) => boolean;
  supersedesObligation: (row: Row, old: Row) => boolean;
  hasUnknownObligationType: (value: FieldValue) => boolean;
  isKnownObligationType: (value: Row[string] | undefined) => boolean;
}
