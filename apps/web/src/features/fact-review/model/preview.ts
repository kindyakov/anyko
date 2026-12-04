import type {
  DocumentPackage,
  FieldKey,
  FieldValue,
  FieldValues,
  PreviewRow,
} from '@anyko/contracts/catalog';
import { statementSroValues } from '@anyko/document-values/bankruptcy-statement';
import { isDatedBankruptcyPackage } from '@anyko/document-values/statement-layout';
import {
  prepareTemplateValues,
  projectTemplateEmployment,
} from '@anyko/document-values/template-projection';
import { missingTemplateValue } from '@anyko/document-values/template-value';

export function previewStatementValues(
  pack: DocumentPackage,
  documentId: string,
  values: FieldValues,
  needsReview?: readonly FieldKey[],
): FieldValues {
  if (documentId !== 'statement') return values;
  const modern = isDatedBankruptcyPackage(pack.version);
  const statementVersion = pack.documents.find(
    ({ id }) => id === documentId,
  )?.version;
  const employment = projectTemplateEmployment(values, pack.fields, {
    version: statementVersion,
    useStatementWording: modern,
    needsReview,
  });
  return {
    ...values,
    ...(modern && statementSroValues(values)),
    ...(employment !== undefined && { employmentDetails: employment }),
  };
}

export function previewDocumentValues(
  assetVersion: string,
  values: FieldValues,
  fields: DocumentPackage['fields'],
) {
  const projection = prepareTemplateValues(assetVersion, values, fields);
  const { modern, obligations, statement, text } = projection;
  if (!modern && !obligations) return null;
  const rows: FieldValues = {
    ...(obligations && {
      debts: obligations.debts,
      businessDebts: obligations.businessDebts,
      creditorHeaders: obligations.creditorHeaders,
    }),
    ...(statement && { attachments: projection.attachments }),
    ...(projection.narratives && { statementDebts: projection.narratives }),
    ...projection.inventory,
  };
  const isCollection = (key: string | undefined) =>
    key !== undefined && Object.hasOwn(rows, key);
  return {
    modern,
    isCollection,
    emptyNote: (key: string, collection: FieldValue) =>
      key === 'creditorHeaders' || collection !== null
        ? null
        : missingTemplateValue,
    value: (key: string) => (isCollection(key) ? rows[key] : values[key]),
    defaultText: (key: string) =>
      values[key] == null && Object.hasOwn(projection.defaults, key)
        ? projection.defaults[key]
        : undefined,
    translatedText: projection.translateText,
    text: (key: string) => {
      if (key === 'debtTotal' && obligations) return projection.debtTotal;
      if (key === 'debtTotalWords' && obligations)
        return projection.debtTotalWords;
      return Object.hasOwn(text, key) ? text[key] : undefined;
    },
  };
}

export function mentions(
  blocks: DocumentPackage['documents'][number]['blocks'],
) {
  const text = blocks
    .flatMap((block) =>
      block.kind === 'paragraph'
        ? [block.paragraph.text]
        : block.rows.flatMap((row) => [
            row.repeat ? `{#${row.repeat}}` : '',
            ...row.cells.flatMap((cell) => cell.paragraphs.map((p) => p.text)),
          ]),
    )
    .join(' ');
  return text;
}

export function previewEntries(
  row: PreviewRow,
  collection: FieldValue | undefined,
) {
  return row.repeat
    ? Array.isArray(collection)
      ? collection
      : [
          Object.fromEntries(
            row.cells.flatMap((cell) =>
              cell.paragraphs.flatMap((p) =>
                [...p.text.matchAll(/\{([^{}#/]+)\}/g)].map((m) => [
                  m[1] ?? '',
                  null,
                ]),
              ),
            ),
          ),
        ]
    : [undefined];
}
