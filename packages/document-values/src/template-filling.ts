import { attachmentDescriptions, type PackageAttachment } from './attachments';
import {
  formatBankruptcyMoney,
  formatBankruptcyScalar,
} from './bankruptcy-format';
import {
  bankruptcyCollectionCell,
  employmentStatement,
  formatPreviousNames,
  projectBankruptcyCollections,
  statementDefaults,
  usesBankruptcyProjection,
} from './bankruptcy-projection';
import {
  bankruptcyStatement,
  statementRequestValues,
  statementSroValues,
} from './bankruptcy-statement';
import { assessEmployment, hasEmploymentFields } from './employment';
import { inventorySections } from './inventory-layout';
import { obligationFields, obligationTemplate } from './obligations';
import { recordedObligations } from './recorded-obligations';
import {
  filingMoneyWords,
  omittedStatementAttachments,
  statementDebtNarratives,
  statementLayout,
  withFilingDateSuffix,
} from './statement-layout';
import { formatTemplateValue, missingTemplateValue } from './template-value';

type Row = Record<string, string | null>;
type Values = Readonly<Partial<Record<string, string | Row[] | null>>>;
type FillingField = { key: string; columns: readonly { key: string }[] };

const bflFillingLayouts = ['statement', 'inventory', 'creditors'] as const;
type BflParameters = {
  layout: (typeof bflFillingLayouts)[number];
  splitAttachments?: boolean | undefined;
  monthlyIncomeWording?: boolean | undefined;
};

export type TemplateFilling = BflParameters &
  (
    | { functionId: 'bfl-v1' }
    | {
        functionId: 'bfl-v2';
        transactionWording?: { yes: string; no: string } | undefined;
      }
  );

type Definition = {
  filling?: TemplateFilling | undefined;
  fields: readonly FillingField[];
  attachments?: readonly PackageAttachment[] | undefined;
  placeholders?:
    readonly { tag: string; field: string; placeholder: string }[] | undefined;
};

const creditorHeaderColumns = ['name', 'inn', 'ogrn', 'address'];
const descriptionColumns = ['description'];

function acceptsParameters(parameters: Record<string, unknown>) {
  return (
    bflFillingLayouts.some((layout) => layout === parameters.layout) &&
    (parameters.splitAttachments === undefined ||
      typeof parameters.splitAttachments === 'boolean') &&
    (parameters.monthlyIncomeWording === undefined ||
      (parameters.layout === 'statement' &&
        typeof parameters.monthlyIncomeWording === 'boolean')) &&
    Object.keys(parameters).every(
      (key) =>
        (key === 'transactionWording' && parameters.functionId === 'bfl-v2') ||
        [
          'functionId',
          'layout',
          'splitAttachments',
          'monthlyIncomeWording',
        ].includes(key),
    )
  );
}

function acceptsTransactionWording(wording: unknown): boolean {
  return (
    typeof wording === 'object' &&
    wording !== null &&
    'yes' in wording &&
    typeof wording.yes === 'string' &&
    !!wording.yes.trim() &&
    'no' in wording &&
    typeof wording.no === 'string' &&
    !!wording.no.trim() &&
    Object.keys(wording).length === 2
  );
}

function bflOutputs(filling: TemplateFilling, fields: readonly FillingField[]) {
  const { layout, splitAttachments } = filling;
  const scalars = new Set(['signerName']);
  const builtInFormats = new Map<
    string,
    { field: string; placeholder: string }
  >();
  const repeats = new Map<string, readonly string[]>();
  const ownFields = new Set<string>();
  if (obligationTemplate(layout)) {
    scalars.add('debtTotal');
    scalars.add('debtTotalWords');
    // These catalog bindings describe outputs formatted by the filler.
    builtInFormats.set('debtTotal', {
      field: 'debtTotal',
      placeholder: 'RUB_DECIMAL',
    });
    builtInFormats.set('debtTotalWords', {
      field: 'debtTotal',
      placeholder: 'RUB_WORDS',
    });
    repeats.set('creditorHeaders', creditorHeaderColumns);
    for (const key of obligationFields) {
      const columns = fields.find((field) => field.key === key)?.columns ?? [];
      repeats.set(key, [...columns.map((column) => column.key), 'rowNumber']);
      if (columns.length) ownFields.add(key);
    }
  }
  if (bankruptcyStatement(layout)) {
    if (hasEmploymentFields(fields)) scalars.add('employmentDetails');
    for (const key of Object.keys({
      ...statementValues(filling, {}),
    }))
      scalars.add(key);
    repeats.set('attachments', descriptionColumns);
    repeats.set('statementDebts', descriptionColumns);
    const attachments = fields.find(({ key }) => key === 'attachments');
    // Legacy BFL keeps this checklist field and projects it into the
    // statement using the submitted attachment choices.
    if (
      attachments?.columns.length === 2 &&
      attachments.columns.some(({ key }) => key === 'description') &&
      attachments.columns.some(({ key }) => key === 'category')
    )
      ownFields.add('attachments');
    if (splitAttachments) {
      repeats.set('attachmentTail', descriptionColumns);
      scalars.add('attachmentHeading');
    }
  }
  for (const [key, rows] of Object.entries(
    inventorySections(layout, {}, fields) ?? {},
  ))
    repeats.set(key, Object.keys(rows[0] ?? {}));
  return {
    scalars,
    builtInFormats,
    repeats,
    ownFields,
    sourceRowColumns({ key, columns }: FillingField) {
      return [
        ...collectionColumns(key, columns).map((column) => column.key),
        'rowNumber',
      ];
    },
  };
}

export function isTemplateFilling(value: unknown): value is TemplateFilling {
  if (typeof value !== 'object' || !value || !('functionId' in value))
    return false;
  if (!acceptsParameters(value)) return false;
  if (value.functionId === 'bfl-v1') return true;
  if (value.functionId !== 'bfl-v2') return false;
  const wording =
    'transactionWording' in value ? value.transactionWording : undefined;
  return 'layout' in value && value.layout === 'statement'
    ? acceptsTransactionWording(wording)
    : wording === undefined;
}

export function templateFillingOutputs(
  filling: Definition['filling'],
  fields: readonly FillingField[],
) {
  return filling && bflOutputs(filling, fields);
}

function statementValues(
  filling: TemplateFilling,
  values: Values,
  input = values,
) {
  const request = statementRequestValues(values);
  const layout = statementLayout(filling.layout, input);
  if (filling.functionId === 'bfl-v1') return { ...request, ...layout };
  const answer = input.majorTransactionsAnswer;
  const wording = filling.transactionWording;
  const details = input.majorTransactionsDetails;
  return {
    requestDebtorName: request.requestDebtorName,
    requestInsolvency: request.requestInsolvency,
    debtorCitizenship: layout.debtorCitizenship,
    requestCitizenship: layout.requestCitizenship,
    statementAttachmentReferences: layout.statementAttachmentReferences,
    majorTransactionsParagraph:
      answer === 'yes' && wording
        ? [wording.yes, typeof details === 'string' ? details.trim() : '']
            .filter(Boolean)
            .join(' ')
        : answer === 'no' && wording
          ? wording.no
          : missingTemplateValue,
  };
}

function signerName(values: Values, modern: boolean): string {
  const surname = typeof values.lastName === 'string' ? values.lastName : '';
  const last = (
    modern ? formatBankruptcyScalar('lastName', surname) : surname
  ).trim();
  const initials = [values.firstName, values.middleName]
    .flatMap((value) => {
      const initial =
        typeof value === 'string' && value.trim().match(/^\p{L}/u)?.[0];
      return initial ? [initial.toUpperCase() + '.'] : [];
    })
    .join('');
  return last
    ? [last, initials].filter(Boolean).join(' ')
    : missingTemplateValue;
}

function collectionColumns(key: string, columns: FillingField['columns']) {
  return columns.filter(
    ({ key: column }) => key !== 'attachments' || column !== 'category',
  );
}

function collectionSlots(
  fields: readonly FillingField[],
  values: Values,
  modern: boolean,
  emptyCell: string,
) {
  const repeating = new Map<string, Row[]>();
  for (const { key, columns } of fields) {
    if (!columns.length) continue;
    const value = Object.hasOwn(values, key) ? values[key] : null;
    const rows =
      Array.isArray(value) && value.length
        ? value
        : [
            Object.fromEntries(
              columns.map(({ key: cell }, index) => [
                cell,
                index === 0
                  ? value == null
                    ? missingTemplateValue
                    : 'Отсутствует'
                  : emptyCell,
              ]),
            ),
          ];
    repeating.set(
      key,
      rows.map((row, index) => ({
        ...Object.fromEntries(
          collectionColumns(key, columns).map(({ key: cell }) => [
            cell,
            bankruptcyCollectionCell(cell, row[cell], value, modern),
          ]),
        ),
        rowNumber:
          row.rowNumber ??
          (modern && Array.isArray(value) && !value.length
            ? '-'
            : String(index + 1)),
      })),
    );
  }
  return repeating;
}

export interface TemplateContext {
  referenceDate: string;
  defaultDocumentDate?: string | null;
  needsReview?: readonly string[] | undefined;
}

export function prepareTemplate(
  {
    filling,
    fields,
    attachments: packageAttachments,
    placeholders = [],
  }: Definition,
  input: Values,
  context: TemplateContext,
) {
  const layout = filling?.layout;
  const statement = bankruptcyStatement(layout);
  const modern = usesBankruptcyProjection(layout);
  const values = { ...input };
  if (values.documentDate == null && context.defaultDocumentDate)
    values.documentDate = context.defaultDocumentDate;
  const defaults: Record<string, string> =
    statement && filling?.functionId === 'bfl-v1'
      ? statementDefaults(values)
      : {};
  const sro = statement ? statementSroValues(values) : {};
  Object.assign(values, sro);
  const employment =
    filling && hasEmploymentFields(fields)
      ? assessEmployment(values, context.referenceDate, context.needsReview)
      : undefined;
  const employmentDetails = employment
    ? statement
      ? employmentStatement(values, employment, filling?.monthlyIncomeWording)
      : employment.statement
    : undefined;
  if (statement && employmentDetails !== undefined)
    values.employmentDetails = employmentDetails;
  if (layout === 'inventory' || layout === 'creditors') {
    if (typeof values.previousNames === 'string')
      values.previousNames = formatPreviousNames(values.previousNames);
  }

  const scalars = new Map<string, string>();
  for (const { key, columns } of fields) {
    if (columns.length) continue;
    const value =
      (Object.hasOwn(values, key) ? values[key] : null) ??
      (Object.hasOwn(defaults, key) ? defaults[key] : null);
    scalars.set(
      key,
      typeof value === 'string'
        ? modern
          ? formatBankruptcyScalar(key, value)
          : value
        : missingTemplateValue,
    );
  }
  for (const { tag, field, placeholder } of placeholders) {
    if (placeholder === 'identity') continue;
    const value = Object.hasOwn(values, field) ? values[field] : null;
    scalars.set(
      tag,
      typeof value !== 'string'
        ? missingTemplateValue
        : modern && placeholder === 'RUB_DECIMAL'
          ? formatBankruptcyMoney(value)
          : formatTemplateValue(value, placeholder),
    );
  }

  const repeating = filling
    ? collectionSlots(
        fields,
        values,
        modern,
        layout === 'creditors' ? '-' : '—',
      )
    : new Map(
        fields
          .filter(({ columns }) => columns.length)
          .map(({ key }) => {
            const value = Object.hasOwn(values, key) ? values[key] : null;
            return [key, Array.isArray(value) ? value : []] as const;
          }),
      );
  const computed = new Map<string, Row[]>();
  const recorded =
    filling?.functionId === 'bfl-v2' && obligationTemplate(layout)
      ? recordedObligations(input.debts, input.businessDebts)
      : undefined;
  const obligations = layout
    ? projectBankruptcyCollections(layout, values, recorded)
    : null;
  if (obligations) {
    for (const key of obligationFields) {
      const columns = fields.find((field) => field.key === key)?.columns ?? [];
      const rows = obligations[key];
      computed.set(
        key,
        rows.map((row, index) => ({
          ...Object.fromEntries(
            [
              ...new Set([
                ...columns.map(({ key }) => key),
                ...Object.keys(row),
              ]),
            ].map((cell) => [
              cell,
              bankruptcyCollectionCell(cell, row[cell], rows, modern),
            ]),
          ),
          rowNumber: row.rowNumber ?? String(index + 1),
        })),
      );
    }
    computed.set(
      'creditorHeaders',
      obligations.creditorHeaders.map((row) =>
        Object.fromEntries(
          creditorHeaderColumns.map((key) => [
            key,
            row[key] ?? missingTemplateValue,
          ]),
        ),
      ),
    );
    scalars.set('debtTotal', obligations.total ?? missingTemplateValue);
    scalars.set(
      'debtTotalWords',
      statement && obligations.total
        ? filingMoneyWords(obligations.total)
        : (obligations.totalWords ?? missingTemplateValue),
    );
  }
  if (statement && filling) {
    const attachments = attachmentDescriptions(
      input.submittedAttachments,
      packageAttachments,
    ).map(({ description }) => ({
      description: withFilingDateSuffix(description),
    }));
    if (filling.splitAttachments) {
      const tail = attachments.splice(-1);
      computed.set('attachmentTail', tail);
      scalars.set('attachmentHeading', tail.length ? 'Приложения:' : '');
    }
    computed.set('attachments', attachments);
    if (employmentDetails !== undefined)
      scalars.set(
        'employmentDetails',
        employmentDetails ?? missingTemplateValue,
      );
    for (const [key, value] of Object.entries(
      statementValues(filling, values, input),
    ))
      if (value !== undefined) scalars.set(key, value);
  }
  const narratives = statementDebtNarratives(layout, input, recorded?.groups);
  if (narratives) computed.set('statementDebts', narratives);
  for (const [key, rows] of Object.entries(
    inventorySections(layout, input, fields) ?? {},
  ))
    computed.set(key, rows);
  if (filling) scalars.set('signerName', signerName(values, modern));

  return {
    scalars: Object.fromEntries(scalars),
    repeating: Object.fromEntries([...repeating, ...computed]),
    computedRepeats: [...computed.keys()],
    defaults,
    sro,
    omittedAttachments: omittedStatementAttachments(layout, input),
  };
}
