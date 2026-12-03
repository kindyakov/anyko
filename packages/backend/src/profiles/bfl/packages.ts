import { z } from 'zod';

import {
  approvedStatementTemplate,
  datedBankruptcyPackage,
} from '@anyko/document-values/bankruptcy-statement';
import { employmentFields } from '@anyko/document-values/employment';
import { inventorySectionKeys } from '@anyko/document-values/inventory-layout';
import {
  creditorRegistryColumns,
  obligationColumns,
} from '@anyko/document-values/obligations';
import {
  bflLayoutPackage,
  bflLayoutTemplates,
  revisedBankruptcyPackages,
} from '@anyko/document-values/statement-layout';

import { createPackageSchemas } from '../package-schema';

import {
  fieldDefinitions,
  fieldKeySchema,
  isCalendarDateField,
  isRublesField,
} from './fields';
import manifest from './template-assets.json';

const { documentPackageSchema, templatePlaceholderSchema } =
  createPackageSchemas(
    fieldKeySchema,
    z.union([fieldKeySchema, z.enum(inventorySectionKeys)]),
    isCalendarDateField,
    isRublesField,
  );
export { templatePlaceholderSchema };
export type DocumentPackage = z.infer<typeof documentPackageSchema>;
export type TemplatePlaceholder = z.infer<typeof templatePlaceholderSchema>;

const isCadastralColumn = (field: string, column: string) =>
  field === 'realEstate' && column === 'identifier';

const historicalPackage: DocumentPackage = documentPackageSchema.parse({
  id: 'bfl-bankruptcy',
  version: 'bfl-bankruptcy-v1',
  title: 'Банкротство гражданина',
  technical: false,
  fields: fieldDefinitions
    .filter(
      ({ key }) =>
        ![
          'personName',
          'registrationAddress',
          'observations',
          'cashOnHand',
          ...employmentFields,
          'submittedAttachments',
        ].includes(key),
    )
    .map((field) => ({
      ...field,
      columns: field.columns.filter(
        ({ key }) =>
          !Object.hasOwn(obligationColumns, key) &&
          !Object.hasOwn(creditorRegistryColumns, key) &&
          key !== 'category' &&
          !isCadastralColumn(field.key, key),
      ),
    })),
  documents: ['bfl-statement-v1', 'bfl-inventory-v1', 'bfl-creditors-v1'].map(
    (version) => manifest.find((doc) => doc.version === version),
  ),
});
const previousPackage: DocumentPackage = documentPackageSchema.parse({
  ...historicalPackage,
  version: 'bfl-bankruptcy-v2',
  documents: ['bfl-statement-v2', 'bfl-inventory-v1', 'bfl-creditors-v1'].map(
    (version) => manifest.find((doc) => doc.version === version),
  ),
});
const thirdPackage: DocumentPackage = documentPackageSchema.parse({
  ...historicalPackage,
  version: 'bfl-bankruptcy-v3',
  documents: ['bfl-statement-v3', 'bfl-inventory-v1', 'bfl-creditors-v1'].map(
    (version) => manifest.find((doc) => doc.version === version),
  ),
});
const fourthPackage: DocumentPackage = documentPackageSchema.parse({
  ...historicalPackage,
  version: 'bfl-bankruptcy-v4',
  documents: ['bfl-statement-v4', 'bfl-inventory-v1', 'bfl-creditors-v1'].map(
    (version) => manifest.find((doc) => doc.version === version),
  ),
});
const bankruptcyPackage: DocumentPackage = documentPackageSchema.parse({
  ...historicalPackage,
  version: 'bfl-bankruptcy-v5',
  documents: ['bfl-statement-v5', 'bfl-inventory-v1', 'bfl-creditors-v1'].map(
    (version) => manifest.find((doc) => doc.version === version),
  ),
});
// The binding format changed. The document body and its approved asset are the same.
const amountPackage: DocumentPackage = documentPackageSchema.parse({
  ...bankruptcyPackage,
  version: 'bfl-bankruptcy-v6',
  fields: bankruptcyPackage.fields.filter(
    ({ key }) => key !== 'debtTotalWords',
  ),
  documents: bankruptcyPackage.documents.map((document) =>
    document.version === 'bfl-statement-v5'
      ? { ...document, version: 'bfl-statement-v6' }
      : document,
  ),
});
const obligationPackage: DocumentPackage = documentPackageSchema.parse({
  ...amountPackage,
  version: 'bfl-bankruptcy-v7',
  fields: fieldDefinitions
    .filter(
      ({ key }) =>
        !['debtTotal', 'employmentDetails'].includes(key) &&
        (amountPackage.fields.some((field) => field.key === key) ||
          employmentFields.some((field) => field === key)),
    )
    .map((field) => ({
      ...field,
      columns: field.columns.filter(
        ({ key }) => key !== 'category' && !isCadastralColumn(field.key, key),
      ),
    })),
  documents: ['bfl-statement-v7', 'bfl-inventory-v1', 'bfl-creditors-v2'].map(
    (version) => manifest.find((doc) => doc.version === version),
  ),
});
const datedPackage: DocumentPackage = documentPackageSchema.parse({
  ...obligationPackage,
  version: datedBankruptcyPackage,
  fields: [
    ...obligationPackage.fields
      .filter(
        ({ key }) =>
          !['debtAsOfDate', 'requestsDetails', 'attachments'].includes(key),
      )
      .map((field) =>
        field.key === 'documentDate'
          ? { ...field, label: 'Дата заполнения комплекта' }
          : field,
      ),
    ...fieldDefinitions.filter(
      ({ key }) => key === 'attachments' || key === 'submittedAttachments',
    ),
  ],
  documents: obligationPackage.documents.map((document) =>
    document.id === 'statement'
      ? manifest.find(({ version }) => version === approvedStatementTemplate)
      : document,
  ),
});
const revisedStatementVersions = [
  'bfl-statement-v9',
  'bfl-statement-v10',
  'bfl-statement-v10',
  'bfl-statement-v11',
  'bfl-statement-v11',
];
const cadastralPackage = 'bfl-bankruptcy-v13';
const revisedPackages = revisedBankruptcyPackages.map((version, index) =>
  documentPackageSchema.parse({
    ...datedPackage,
    version,
    fields:
      index < 2
        ? datedPackage.fields
        : [
            ...datedPackage.fields.map((field) => {
              if (!['realEstate', 'vehicles', 'valuables'].includes(field.key))
                return field;
              const definition =
                fieldDefinitions.find(({ key }) => key === field.key) ?? field;
              return version === cadastralPackage
                ? definition
                : {
                    ...definition,
                    columns: definition.columns.filter(
                      ({ key }) => !isCadastralColumn(field.key, key),
                    ),
                  };
            }),
            ...fieldDefinitions.filter(({ key }) => key === 'cashOnHand'),
          ],
    documents: [
      manifest.find(
        ({ version }) => version === revisedStatementVersions[index],
      ),
      manifest.find(
        ({ version }) =>
          version === (index >= 2 ? 'bfl-inventory-v2' : 'bfl-inventory-v1'),
      ),
      manifest.find(
        ({ version }) =>
          version === (index >= 2 ? 'bfl-creditors-v3' : 'bfl-creditors-v2'),
      ),
    ],
  }),
);
const layoutPredecessor = revisedPackages.find(
  ({ version }) => version === cadastralPackage,
);
export const defaultBflPackage = documentPackageSchema.parse({
  ...layoutPredecessor,
  version: bflLayoutPackage,
  fields: [
    ...(layoutPredecessor?.fields ?? []),
    ...fieldDefinitions
      .filter(({ key }) => key === 'registrationAddress')
      .map((field) => ({
        ...field,
        label: 'Адрес регистрации дословно из паспорта',
      })),
  ],
  documents: Object.keys(bflLayoutTemplates).map((version) =>
    manifest.find((document) => document.version === version),
  ),
});
export const bflPackages = [
  defaultBflPackage,
  ...revisedPackages,
  datedPackage,
  obligationPackage,
  amountPackage,
  bankruptcyPackage,
  fourthPackage,
  thirdPackage,
  previousPackage,
  historicalPackage,
];

export const bflTemplateAssets = manifest.flatMap(({ version, checksum }) => {
  const asset = {
    version,
    checksum,
    path: 'bfl/' + version.replace(/^bfl-/, '') + '.docx',
  };
  return version === 'bfl-statement-v5'
    ? [asset, { ...asset, version: 'bfl-statement-v6' }]
    : [asset];
});
