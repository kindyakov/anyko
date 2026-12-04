import {
  formatBankruptcyMoney,
  formatBankruptcyScalar,
} from '@anyko/document-values/bankruptcy-format';
import { bankruptcyCollectionCell } from '@anyko/document-values/bankruptcy-projection';
import { obligationFields } from '@anyko/document-values/obligations';
import {
  prepareTemplateValues,
  projectTemplateEmployment,
  templateSignerName,
} from '@anyko/document-values/template-projection';
import {
  formatTemplateValue,
  missingTemplateValue,
} from '@anyko/document-values/template-value';

import { bflFactPolicy } from '../../profiles/bfl/fact-policy';
import type { FactPolicy } from '../../profiles/fact-policy';
import type { FieldValues } from '../../profiles/field-values';

import type { TemplatePlaceholder } from './schemas';

/** Projection only: unknown values stay visibly unknown; no legal or financial inference. */
export function templateData(
  input: FieldValues,
  assetVersion?: string,
  placeholders: readonly TemplatePlaceholder[] = [],
  context?: {
    fields: readonly { key: string; columns?: readonly { key: string }[] }[];
    referenceDate: string;
    factPolicy?: FactPolicy | undefined;
  },
): FieldValues & {
  creditorHeaders?: FieldValues['debts'];
} {
  const { readFieldValues, emptyFieldValues, fieldDefinitions } =
    context?.factPolicy ?? bflFactPolicy;
  const values = readFieldValues(input);
  const projection = prepareTemplateValues(
    assetVersion,
    values,
    context?.fields,
    input,
  );
  const {
    version: templateVersion,
    statement,
    modern,
    defaults,
    obligations,
  } = projection;
  const emptyCell = templateVersion === 'bfl-creditors-v3' ? '-' : '—';
  if (statement) {
    Object.assign(values, projection.sro);
    values.attachments = projection.attachments;
  }
  if (context) {
    const employment = projectTemplateEmployment(values, context.fields, {
      version: templateVersion,
      useStatementWording: statement,
      referenceDate: context.referenceDate,
    });
    if (employment !== undefined) values.employmentDetails = employment;
  }
  const output = emptyFieldValues();
  if (typeof values.previousNames === 'string')
    values.previousNames = projection.translateText(
      'previousNames',
      values.previousNames,
    );
  if (obligations) {
    for (const field of obligationFields) values[field] = obligations[field];
  }
  for (const field of fieldDefinitions) {
    const value = values[field.key] ?? defaults[field.key] ?? null;
    if (
      (templateVersion === 'bfl-statement-v4' ||
        templateVersion === 'bfl-statement-v5' ||
        templateVersion === 'bfl-statement-v6' ||
        obligations ||
        (statement && field.key === 'attachments')) &&
      Array.isArray(value) &&
      !value.length &&
      ['debts', 'businessDebts', 'attachments'].includes(field.key)
    ) {
      output[field.key] = [];
      continue;
    }
    if (!field.columns.length) {
      output[field.key] =
        typeof value === 'string'
          ? modern
            ? formatBankruptcyScalar(field.key, value)
            : value
          : missingTemplateValue;
      continue;
    }
    const rows =
      Array.isArray(value) && value.length
        ? value
        : [
            Object.fromEntries(
              field.columns.map(({ key }, i) => [
                key,
                i === 0
                  ? value === null
                    ? missingTemplateValue
                    : 'Отсутствует'
                  : emptyCell,
              ]),
            ),
          ];
    output[field.key] = rows.map((row, index) => ({
      ...Object.fromEntries(
        field.columns
          .filter(
            ({ key }) => field.key !== 'attachments' || key !== 'category',
          )
          .map(({ key }) => [
            key,
            bankruptcyCollectionCell(key, row[key], value, modern),
          ]),
      ),
      rowNumber:
        row.rowNumber ??
        (modern && Array.isArray(value) && !value.length
          ? '-'
          : String(index + 1)),
    }));
  }
  for (const { tag, field, placeholder } of placeholders) {
    if (placeholder === 'identity') continue;
    const value = values[field];
    Object.assign(output, {
      [tag]:
        typeof value === 'string'
          ? modern && placeholder === 'RUB_DECIMAL'
            ? formatBankruptcyMoney(value)
            : formatTemplateValue(value, placeholder)
          : missingTemplateValue,
    });
  }
  if (obligations) {
    output.debtTotal = projection.debtTotal ?? missingTemplateValue;
    output.debtTotalWords = projection.debtTotalWords ?? missingTemplateValue;
  }
  const attachmentTail =
    assetVersion === 'bfl-statement-v12' && Array.isArray(output.attachments)
      ? output.attachments.splice(-1)
      : [];
  return {
    ...output,
    ...(assetVersion === 'bfl-statement-v12' && {
      attachmentTail,
      attachmentHeading: attachmentTail.length ? 'Приложения:' : '',
    }),
    ...projection.text,
    ...(projection.narratives && { statementDebts: projection.narratives }),
    ...projection.inventory,
    ...(obligations && {
      creditorHeaders: obligations.creditorHeaders.map((row) =>
        Object.fromEntries(
          ['name', 'inn', 'ogrn', 'address'].map((key) => [
            key,
            row[key] ?? missingTemplateValue,
          ]),
        ),
      ),
    }),
    ...(!(context?.fields ?? fieldDefinitions).some(
      ({ key }) => key === 'signerName',
    ) && {
      signerName: templateSignerName(values, modern),
    }),
  };
}
