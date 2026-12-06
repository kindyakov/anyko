import { formatPreviousNames } from '@anyko/document-values/bankruptcy-projection';
import { creditorRegistryColumns } from '@anyko/document-values/obligations';

import type { FactPolicy } from '../fact-policy';

import {
  automaticValue,
  debtSourceChecks,
  identifierDigits,
  valueWithRemainingEvidence,
} from './evidence/automatic-value';
import { businessAbsenceRule } from './evidence/business-absence';
import { russianPassportCitation } from './evidence/passport-evidence';
import { factsSchema } from './facts-schema';
import {
  emptyFieldValues,
  fieldDefinitions,
  fieldIdentity,
  fieldKeySchema,
  fieldValuesSchema,
  isCalendarDateField,
  isRublesColumn,
  isRublesField,
  readFieldValues,
} from './fields';
import { isKnownObligationType } from './obligations/obligation-type';
import {
  containsObligations,
  fillsObligationType,
  hasUnknownObligationType,
  reconcileObligations,
  supersedesObligation,
  usesBankObligations,
} from './obligations/reconcile-obligations';
import {
  analysisDiscrepancySchema,
  analysisMissingFieldSchema,
  candidateSchema,
  extractedCandidateSchema,
} from './schemas';

export const bflFactPolicy: FactPolicy = {
  fieldDefinitions,
  fieldKeySchema,
  fieldValuesSchema,
  requiresCourtLookup: (key) => key === 'courtAddress' || key === 'courtName',
  modelFields: (fields) =>
    fields
      .filter(({ key }) => key !== 'submittedAttachments')
      .map((field) => ({
        ...field,
        columns: field.columns.filter(
          ({ key }) => !Object.hasOwn(creditorRegistryColumns, key),
        ),
      })),
  modelRowCount: ({ key, columns }) =>
    columns.some(({ key }) => key === 'debtStatus')
      ? key === 'businessDebts'
        ? 'at-most-one'
        : 'one'
      : undefined,
  candidateSchema,
  extractedCandidateSchema,
  factsSchema,
  analysisDiscrepancySchema,
  analysisMissingFieldSchema,
  emptyFieldValues,
  readFieldValues,
  fieldIdentity,
  isCalendarDateField,
  isRublesColumn,
  isRublesField,
  automaticValue,
  valueWithRemainingEvidence,
  debtSourceChecks,
  requiresSourceTextForAbsence: (field) => Boolean(businessAbsenceRule(field)),
  passportCitation: russianPassportCitation,
  compareText: (key, value) => {
    if (key === 'previousNames') return formatPreviousNames(value);
    if (key === 'snils') return identifierDigits(value);
    return value;
  },
  previousNamesField: 'previousNames',
  citizenshipField: 'citizenship',
  employmentIncomeField: 'employmentIncome',
  usesBankObligations,
  reconcileObligations,
  containsObligations,
  fillsObligationType,
  supersedesObligation,
  hasUnknownObligationType,
  isKnownObligationType,
};
