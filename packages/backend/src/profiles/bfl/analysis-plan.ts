import { bflLayoutPackage } from '@anyko/document-values/statement-layout';

import { type AnalysisPlan, validateAnalysisPlan } from '../analysis-plan';
import type { FieldDefinition } from '../field-values';
import { instructionSections } from '../instructions';

import stepsMarkdown from './instructions/analysis-steps.md' with { type: 'text' };
import {
  attachmentInstructions,
  employmentInstructions,
  factInstructions,
  obligationInstructions,
} from './instructions/select';

const stepInstruction = instructionSections(stepsMarkdown);

const manualFields = new Set([
  'documentDate',
  'sroName',
  'sroAddress',
  'sroPostalAddress',
  'sroContacts',
  'submittedAttachments',
  'registrationAddress',
]);

export function bflAnalysisPlan(
  version: string,
  fields: readonly FieldDefinition[],
): AnalysisPlan | undefined {
  if (version !== 'bfl-bankruptcy-v13' && version !== bflLayoutPackage)
    return undefined;
  const definitions = fields.filter(({ key }) => !manualFields.has(key));
  const forKeys = (keys: readonly string[]) =>
    definitions.filter(({ key }) => keys.includes(key));
  const steps: AnalysisPlan['steps'] = [
    {
      key: 'identity',
      title: 'Личность и паспорт',
      kind: 'collect',
      fields: [
        'documentNumber',
        'lastName',
        'firstName',
        'middleName',
        'previousNames',
        'birthDate',
        'birthPlace',
        'citizenship',
        'passportIssuer',
        'passportIssuedAt',
        'passportDepartment',
        'snils',
        'inn',
      ],
      instructions: stepInstruction('identity'),
    },
    {
      key: 'registration',
      title: 'Регистрация и суд',
      kind: 'collect',
      fields: [
        'postalCode',
        'region',
        'district',
        'city',
        'locality',
        'street',
        'house',
        'building',
        'apartment',
        'courtName',
        'courtAddress',
      ],
      instructions: stepInstruction('registration'),
      lookups: ['court'],
    },
    {
      key: 'obligations',
      title: 'Кредиторы и обязательства',
      kind: 'collect',
      fields: [
        'debts',
        'businessDebts',
        'receivables',
        'businessReceivables',
        'mandatoryPayments',
        'businessPayments',
        'refunds',
        'businessRefunds',
      ],
      instructions: obligationInstructions(definitions),
      lookups: ['creditor'],
    },
    {
      key: 'employment',
      title: 'Работа и доход',
      kind: 'collect',
      fields: ['employmentHistory', 'employmentIncome'],
      instructions: employmentInstructions(definitions),
    },
    {
      key: 'family',
      title: 'Семья',
      kind: 'collect',
      fields: ['familyDetails'],
      instructions: stepInstruction('family'),
    },
    {
      key: 'property',
      title: 'Имущество и сделки',
      kind: 'collect',
      fields: [
        'realEstate',
        'vehicles',
        'accounts',
        'equity',
        'securities',
        'valuables',
        'cashOnHand',
        'propertyDetails',
        'majorTransactionsDetails',
        'companyParticipationDetails',
      ],
      instructions: attachmentInstructions(fields, 'property'),
    },
    {
      key: 'circumstances',
      title: 'Ответственность и обстоятельства',
      kind: 'collect',
      fields: ['liabilityDetails', 'criminalCasesDetails', 'insolvencyDetails'],
      instructions: stepInstruction('circumstances'),
    },
    {
      key: 'attachments',
      title: 'Приложения',
      kind: 'collect',
      fields: ['attachments'],
      instructions: attachmentInstructions(fields, 'attachments'),
    },
    {
      key: 'consistency',
      title: 'Сверка согласованности',
      kind: 'review',
      fields: [],
      instructions: stepInstruction('consistency'),
    },
  ];
  return validateAnalysisPlan(
    {
      revision: 'bfl-v13-steps-3',
      steps: steps.map((step) => ({
        ...step,
        instructions: [
          step.instructions,
          factInstructions(forKeys(step.fields)),
        ]
          .filter(Boolean)
          .join(' '),
      })),
    },
    definitions.map(({ key }) => key),
  );
}
