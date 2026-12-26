import type { PackageDescription } from '../../../../package-description';

const contractEvidence = ['debts', 'businessDebts'].flatMap((field) => [
  { field, columns: ['contractNumber'], source: 'Договор', repeatRead: true },
  {
    field,
    columns: ['amount', 'amountDate'],
    source: 'Подтверждение задолженности на указанную дату',
    repeatRead: true,
  },
]);

export const pilotEvidence: NonNullable<
  PackageDescription['authoring']
>['evidence'] = [
  {
    field: 'documentNumber',
    source: 'Разворот паспорта должника',
    repeatRead: true,
  },
  {
    field: 'registrationAddress',
    source: 'Штамп регистрации в паспорте должника',
    repeatRead: true,
  },
  ...contractEvidence,
  {
    field: 'majorTransactionsAnswer',
    source: 'Явный ответ юриста',
    repeatRead: false,
  },
];
