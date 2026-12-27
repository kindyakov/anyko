import { z } from 'zod';

export const scanRequisiteSchema = z.enum([
  'documentNumber',
  'registrationAddress',
  'contractNumber',
  'amount',
  'amountDate',
]);
export type ScanRequisite = z.infer<typeof scanRequisiteSchema>;

const requisites: Record<ScanRequisite, string> = {
  documentNumber: 'серия и номер паспорта',
  registrationAddress: 'адрес регистрации по штампу',
  contractNumber: 'номер договора',
  amount: 'сумма задолженности',
  amountDate: 'дата, на которую указана задолженность',
};

export function scanReadQuestion(fields: readonly ScanRequisite[]) {
  return [
    'Дословно перепиши читаемый текст указанных реквизитов на изображении.',
    'Сохрани необходимые заголовки и соответствие строк и колонок.',
    'Если реквизит нечитаем или отсутствует, обозначь пропуск.',
    'Остальные реквизиты не переписывай.',
    'Реквизиты: ' + fields.map((field) => requisites[field]).join(', ') + '.',
  ].join(' ');
}
