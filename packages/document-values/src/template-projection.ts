import { attachmentDescriptions } from './attachments';
import { formatBankruptcyScalar } from './bankruptcy-format';
import {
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
import {
  bflContentTemplate,
  filingMoneyWords,
  revisedStatementTemplate,
  statementDebtNarratives,
  statementLayout,
  withFilingDateSuffix,
} from './statement-layout';
import { missingTemplateValue } from './template-value';

type Row = Record<string, string | null>;
type Values = Readonly<Partial<Record<string, string | Row[] | null>>>;
type Fields = readonly { key: string; columns?: readonly { key: string }[] }[];

export function prepareTemplateValues(
  assetVersion: string | undefined,
  values: Values,
  fields?: Fields,
  source: Values = values,
) {
  const version = assetVersion && bflContentTemplate(assetVersion);
  const statement = bankruptcyStatement(version);
  const modern = usesBankruptcyProjection(version, fields);
  const revised = revisedStatementTemplate(version);
  const obligations = version
    ? projectBankruptcyCollections(version, values, modern)
    : null;
  const defaults: Record<string, string> = statement
    ? statementDefaults(values)
    : {};
  const text: Record<string, string> = {
    ...(statement && statementRequestValues(values)),
    ...statementLayout(version, source),
  };
  const attachments = statement
    ? attachmentDescriptions(values.submittedAttachments).map(
        ({ description }) => ({
          description: revised
            ? withFilingDateSuffix(description)
            : description,
        }),
      )
    : [];
  return {
    version,
    statement,
    modern,
    obligations,
    attachments,
    debtTotal: obligations
      ? (obligations.total ?? missingTemplateValue)
      : undefined,
    debtTotalWords: obligations
      ? revised && obligations.total
        ? filingMoneyWords(obligations.total)
        : (obligations.totalWords ?? missingTemplateValue)
      : undefined,
    narratives: statementDebtNarratives(version, source),
    inventory: inventorySections(version, source, fields),
    sro: statementSroValues(values),
    defaults,
    text,
    translateText: (key: string, value: string) =>
      key === 'previousNames' &&
      (version === 'bfl-creditors-v3' || version === 'bfl-inventory-v2')
        ? formatPreviousNames(value)
        : value,
  };
}

export function templateSignerName(values: Values, modern = false): string {
  const surname =
    typeof values.lastName === 'string'
      ? (modern
          ? formatBankruptcyScalar('lastName', values.lastName)
          : values.lastName
        ).trim()
      : '';
  const initials = [values.firstName, values.middleName]
    .map((value) =>
      typeof value === 'string'
        ? value.trim().match(/^\p{L}/u)?.[0]
        : undefined,
    )
    .flatMap((initial) => (initial ? [`${initial.toUpperCase()}.`] : []))
    .join('');
  return surname
    ? `${surname}${initials ? ` ${initials}` : ''}`
    : missingTemplateValue;
}

export function projectTemplateEmployment(
  values: Values,
  fields: Fields,
  options: {
    version?: string | undefined;
    useStatementWording: boolean;
    referenceDate?: string | undefined;
    needsReview?: readonly string[] | undefined;
  },
) {
  if (!hasEmploymentFields(fields)) return undefined;
  const employment = assessEmployment(
    values,
    options.referenceDate,
    options.needsReview,
  );
  return options.useStatementWording
    ? employmentStatement(
        values,
        employment,
        revisedStatementTemplate(options.version),
      )
    : employment.statement;
}
