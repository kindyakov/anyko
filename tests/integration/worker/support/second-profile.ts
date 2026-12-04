import { createHash } from 'node:crypto';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { strToU8, zipSync } from 'fflate';
import { z } from 'zod';

import type { Database } from '@anyko/database';

import { createAnalysisDiscrepancySchemas } from '../../../../packages/backend/src/profiles/analysis-discrepancy';
import { validateAnalysisPlan } from '../../../../packages/backend/src/profiles/analysis-plan';
import {
  extractedCandidateFields,
  storedCandidateSchema,
} from '../../../../packages/backend/src/profiles/candidate';
import type { FactPolicy } from '../../../../packages/backend/src/profiles/fact-policy';
import type { FieldDefinition } from '../../../../packages/backend/src/profiles/field-values';
import { createPackageSchemas } from '../../../../packages/backend/src/profiles/package-schema';
import type { ProcessingProfile } from '../../../../packages/backend/src/profiles/processing-profile';
import { createFactsSchema } from '../../../../packages/backend/src/profiles/work-facts';

export const sourceFields = {
  plaintiffInn: ['ИНН истца', '1100000001'],
  defendantInn: ['ИНН ответчика', '2200000002'],
  courtName: ['Суд', 'Учебный районный суд'],
  courtAddress: ['Адрес суда', 'Учебная улица, дом 7'],
  claimReference: ['Номер требования', 'ТЕСТ-17'],
} as const;

export const claimRequirement = {
  key: 'claim-details',
  label: 'Реквизиты учебного иска',
  documentKind: 'claim-details',
  applicability: 'usual',
} as const;

const fieldKeySchema = z.enum([
  'plaintiffInn',
  'defendantInn',
  'courtName',
  'courtAddress',
  'claimReference',
]);
const fieldDefinitions: FieldDefinition[] = Object.entries(sourceFields).map(
  ([key, [label]]) => ({
    key,
    label,
    multiline: false,
    kind: 'text',
    limits: {},
    columns: [],
  }),
);
const emptyFieldValues = () => ({});
const fieldValuesSchema = z.partialRecord(
  fieldKeySchema,
  z.string().nullable(),
);
const candidateSchema = storedCandidateSchema.safeExtend({
  field: fieldKeySchema,
  value: z.string().min(1),
});
const genericAnalysisSchemas = createAnalysisDiscrepancySchemas(fieldKeySchema);
const negative = () => false;
const factPolicy: FactPolicy = {
  fieldDefinitions,
  fieldKeySchema,
  fieldValuesSchema,
  candidateSchema,
  extractedCandidateSchema: candidateSchema.safeExtend(
    extractedCandidateFields,
  ),
  ...genericAnalysisSchemas,
  factsSchema: createFactsSchema({
    fieldKeySchema,
    fieldValuesSchema,
    candidateSchema,
    emptyFieldValues,
  }),
  emptyFieldValues,
  readFieldValues: (input) => fieldValuesSchema.parse(input),
  fieldIdentity: () => [],
  isCalendarDateField: negative,
  isRublesField: negative,
  isRublesColumn: negative,
  compareText: (_key, value) => value,
  automaticValue: ({ value }) => value,
  valueWithRemainingEvidence: ({ value, evidence }) =>
    evidence.length ? value : null,
  requiresSourceTextForAbsence: negative,
  passportCitation: () => undefined,
  debtSourceChecks: () => ({
    hasNewerBalance: negative,
    supportsBalance: negative,
  }),
  usesBankObligations: negative,
  reconcileObligations: (value) => ({ value, missingCurrentBalance: false }),
  containsObligations: negative,
  fillsObligationType: negative,
  supersedesObligation: negative,
  hasUnknownObligationType: negative,
  isKnownObligationType: negative,
};

const { documentPackageSchema, templatePlaceholderSchema } =
  createPackageSchemas(fieldKeySchema, z.string(), negative, negative);
const assetDirectory = fileURLToPath(
  new URL(
    '../../../../packages/backend/src/modules/templates/assets/',
    import.meta.url,
  ),
);

export function secondProfile(assetRoot: string) {
  const packages = ['short', 'reference'].map((kind) => {
    const fields = fieldDefinitions.filter(
      ({ key }) => kind === 'reference' || key !== 'claimReference',
    );
    const version = `test-debt-claim-${kind}-v1`;
    const filename = `${version}.docx`;
    const title = 'Тестовый иск о взыскании долга';
    const paragraphs = [
      title,
      ...fields.map(({ key, label }) => `${label}: {${key}}`),
    ]
      .map((line) => `<w:p><w:r><w:t>${line}</w:t></w:r></w:p>`)
      .join('');
    const bytes = zipSync({
      '[Content_Types].xml': strToU8(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      ),
      '_rels/.rels': strToU8(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}</w:body></w:document>`,
      ),
    });
    const checksum = createHash('sha256').update(bytes).digest('hex');
    const path = relative(
      assetDirectory,
      `${assetRoot}/${filename}`,
    ).replaceAll('\\', '/');
    const slots = fields.map(({ key }) => ({
      field: key,
      tag: key,
      placeholder: 'identity',
    }));
    return {
      pack: documentPackageSchema.parse({
        id: 'test-debt-claim',
        version,
        title,
        technical: true,
        fields,
        documents: [
          {
            id: version,
            version,
            title,
            filename,
            checksum,
            blocks: [],
            placeholders: slots,
          },
        ],
      }),
      asset: { version, path, checksum },
      bytes,
      filename,
      slots,
    };
  });
  const profile: ProcessingProfile = {
    id: 'test-debt-claim',
    revision: '1',
    packages: packages.map(({ pack }) => pack),
    availablePackages: [],
    templateAssets: packages.map(({ asset }) => asset),
    templatePlaceholderSchema,
    factPolicy,
    agentPolicy: {
      extraction: () => 'Извлеки реквизиты сторон учебного иска.',
      extractionSource: ({ text }) => text,
      reconciliation: () => 'Сопоставь реквизиты сторон учебного иска.',
      chat: () => 'Помоги проверить реквизиты учебного иска.',
      checklist: 'Проверь комплектность учебного иска.',
      lookups: { chat: [], reconciliation: [] },
    },
    analysisPlan: (_version, fields) => {
      const keys = fields.map(({ key }) => key);
      return validateAnalysisPlan(
        {
          revision: 'test-debt-claim-1',
          steps: [
            {
              key: 'claim-details',
              title: 'Реквизиты',
              kind: 'collect',
              fields: keys,
              instructions:
                'Различай истца и ответчика. Цитируй реквизиты из учебного иска.',
            },
            {
              key: 'claim-review',
              title: 'Сверка',
              kind: 'review',
              fields: [],
              instructions: 'Проверь заполнение реквизитов.',
            },
          ],
        },
        keys,
      );
    },
  };
  return { profile, packages };
}

export async function publishFixture(
  db: Database,
  fixture: ReturnType<typeof secondProfile>,
) {
  for (const { pack, asset, slots } of fixture.packages) {
    await db.$transaction(async (tx) => {
      await tx.documentPackageVersion.create({
        data: { version: pack.version, packageId: pack.id, title: pack.title },
      });
      await tx.documentTemplateVersion.create({
        data: {
          version: asset.version,
          templateId: asset.version,
          title: pack.title,
          checksum: asset.checksum,
        },
      });
      await tx.packageDocument.create({
        data: {
          packageVersion: pack.version,
          templateVersion: asset.version,
          position: 0,
        },
      });
      await tx.documentTemplatePlaceholder.createMany({
        data: slots.map((slot) => ({
          ...slot,
          templateVersion: asset.version,
        })),
      });
      await tx.documentTemplateRequirement.create({
        data: {
          ...claimRequirement,
          templateVersion: asset.version,
          position: 0,
        },
      });
    });
  }
}
