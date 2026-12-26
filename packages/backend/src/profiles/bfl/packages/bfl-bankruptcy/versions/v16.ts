import type {
  PackageDescription,
  PackagePublication,
} from '../../../../package-description';
import type { DocumentPackage } from '../../../../template-schema';
import { pilotEvidence } from '../requirements/evidence';
import { pilotAddressParts, pilotDocuments } from '../templates';

export const pilotBflVersion = 'bfl-bankruptcy-v16';
const majorTransactionsAnswer = 'majorTransactionsAnswer';
export const pilotManualFields = [majorTransactionsAnswer] as const;

function pilotFields(
  fields: DocumentPackage['fields'],
): DocumentPackage['fields'] {
  return [
    ...fields
      .filter(({ key }) => !pilotAddressParts.includes(key))
      .map((field) => {
        switch (field.key) {
          case 'registrationAddress':
            return { ...field, label: 'Адрес регистрации' };
          case 'debts':
          case 'businessDebts':
            return {
              ...field,
              columns: [
                ...field.columns,
                {
                  key: 'creditorRef',
                  label: 'Связь с кредитором',
                  maxLength: 80,
                },
              ],
            };
          default:
            return field;
        }
      }),
    {
      key: majorTransactionsAnswer,
      label:
        'Совершались ли сделки с имуществом свыше 300 000 руб. за три года?',
      kind: 'text',
      role: 'debtor',
      multiline: false,
      limits: { maxLength: 3 },
      choices: [
        { value: 'yes', label: 'Да' },
        { value: 'no', label: 'Нет' },
      ],
      columns: [],
    },
  ];
}

export function describePilot(
  previous: PackageDescription,
): Omit<PackagePublication, 'profile'> {
  const fields = pilotFields(previous.package.fields);
  const fieldKeys = new Set(fields.map(({ key }) => key));
  const excludedFields = [
    ...previous.analysis.excludedFields,
    ...pilotManualFields,
  ];
  const plan = previous.analysis.plan;
  return {
    scope: 'production',
    package: {
      ...previous.package,
      version: pilotBflVersion,
      title: 'Банкротство гражданина (пилот)',
      fields,
      documents: pilotDocuments,
    },
    requirements: Object.fromEntries(
      pilotDocuments.map((document) => {
        const earlier = previous.package.documents.find(
          ({ id }) => id === document.id,
        );
        return [
          document.version,
          earlier ? (previous.requirements[earlier.version] ?? []) : [],
        ];
      }),
    ),
    authoring: {
      evidence: pilotEvidence,
      limitations: [
        'Бланки содержат адрес регистрации. Для отдельного адреса проживания и сведений о представителе мест подстановки нет.',
        'При отсутствии ответа о сделках абзац остаётся незаполненным.',
      ],
    },
    analysis: {
      ...previous.analysis,
      excludedFields,
      plan: plan && {
        ...plan,
        revision: 'bfl-v16-steps-1',
        steps: plan.steps.map((step) => ({
          ...step,
          fields: step.fields.filter((key) => fieldKeys.has(key)),
        })),
      },
    },
  };
}
