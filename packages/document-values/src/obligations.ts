import { canonicalCalendarDate, formatCalendarDate } from './calendar-date';
import { canonicalMoneyAmount, formatMoneyAmount } from './money';

type DebtRow = Record<string, string | null>;
type DebtValue = string | DebtRow[] | null | undefined;

export const obligationFields = ['debts', 'businessDebts'] as const;
export const obligationStatuses = {
  active: 'Действует',
  repaid: 'Погашен',
  closed: 'Закрыт',
} as const;

export const obligationColumns = {
  contractNumber: 'Номер договора',
  contractDate: 'Дата договора',
  amountDate: 'Дата расчёта суммы',
  debtStatus: 'Статус: Действует, Погашен или Закрыт',
  interest: 'Проценты, руб.',
} as const;

export const creditorRegistryColumns = {
  creditorLegalName: 'Полное наименование по реестру',
  creditorShortName: 'Краткое наименование по реестру',
  kpp: 'КПП',
  bic: 'БИК',
} as const;
const registryKeys = [
  ...Object.keys(creditorRegistryColumns),
  'inn',
  'ogrn',
  'address',
];

export const obligationTemplate = (version: string | undefined) =>
  version === 'statement' || version === 'creditors';

export function isBankObligation(row: DebtRow) {
  return Object.keys(obligationColumns).some((column) => row[column]?.trim());
}

const normalized = (value: string | null | undefined) =>
  value?.normalize('NFKC').toLocaleLowerCase('ru').replace(/ё/g, 'е').trim() ??
  '';

const creditorName = (value: string | null | undefined) =>
  normalized(value)
    .replace(/[«»"„“”]/g, '')
    .replace(/\s+/g, ' ');

function sameCreditor(a: DebtRow, b: DebtRow) {
  if (creditorIdentifiersConflict(a, b)) return false;
  if (a.inn && b.inn)
    return a.inn.replace(/\s/g, '') === b.inn.replace(/\s/g, '');
  if (a.ogrn && b.ogrn)
    return a.ogrn.replace(/\s/g, '') === b.ogrn.replace(/\s/g, '');
  const name = creditorName(a.name);
  return !!name && name === creditorName(b.name);
}

function creditorIdentifiersConflict(a: DebtRow, b: DebtRow): boolean {
  return ['inn', 'ogrn'].some((key) => {
    const left = a[key]?.replace(/\s/gu, '');
    const right = b[key]?.replace(/\s/gu, '');
    return !!left && !!right && left !== right;
  });
}

export function groupCreditorObligations(
  rows: readonly DebtRow[],
): DebtRow[][] {
  const groups: DebtRow[][] = [];
  for (const row of rows) {
    const group = groups.find(
      (entries) =>
        entries.some((existing) => sameCreditor(existing, row)) &&
        entries.every(
          (existing) => !creditorIdentifiersConflict(existing, row),
        ),
    );
    if (group) group.push(row);
    else groups.push([row]);
  }
  return groups;
}

export function normalizeObligationContractNumber(
  value: string | null | undefined,
) {
  return normalized(value?.trimStart().replace(/^№\s*/u, '')).replace(
    /\s+/gu,
    '',
  );
}

const contractNumber = (row: DebtRow) =>
  normalizeObligationContractNumber(row.contractNumber);

export function sameObligation(a: DebtRow, b: DebtRow) {
  if (!sameCreditor(a, b)) return false;
  const first = contractNumber(a);
  const second = contractNumber(b);
  if (first && second) {
    if (first !== second) return false;
    const firstDate = canonicalCalendarDate(a.contractDate ?? '');
    const secondDate = canonicalCalendarDate(b.contractDate ?? '');
    return firstDate !== undefined && firstDate === secondDate;
  }
  const basis = normalized(a.basis);
  return !!basis && basis === normalized(b.basis);
}

/** A missing date can be filled during review if this identifies exactly one row. */
export function matchesObligationForReview(a: DebtRow, b: DebtRow): boolean {
  if (sameObligation(a, b)) return true;
  const number = contractNumber(a);
  return (
    !!number &&
    number === contractNumber(b) &&
    sameCreditor(a, b) &&
    (!a.contractDate?.trim() || !b.contractDate?.trim())
  );
}

function sameRecordedObligation(a: DebtRow, b: DebtRow): boolean {
  if (!sameCreditor(a, b)) return false;
  const number = contractNumber(a);
  const date = canonicalCalendarDate(a.contractDate ?? '');
  const datedContract =
    !!number &&
    number === contractNumber(b) &&
    date !== undefined &&
    date === canonicalCalendarDate(b.contractDate ?? '');
  if (!number && !normalized(a.basis) && !normalized(a.proof)) return false;
  const columns = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...columns].every((key) => {
    if (key === 'name' || registryKeys.includes(key)) return true;
    if (key === 'contractNumber')
      return contractNumber(a) === contractNumber(b);
    if (datedContract && (key === 'basis' || key === 'proof')) return true;
    if (key === 'contractDate' || key === 'amountDate') {
      const left = canonicalCalendarDate(a[key] ?? '');
      const right = canonicalCalendarDate(b[key] ?? '');
      if (left !== undefined && right !== undefined) return left === right;
    }
    if (key === 'amount') {
      const left = canonicalMoneyAmount(a.amount ?? '');
      const right = canonicalMoneyAmount(b.amount ?? '');
      if (left !== undefined && right !== undefined) return left === right;
    }
    if (datedContract && key === 'debtStatus') {
      const active = normalized(obligationStatuses.active);
      return (normalized(a[key]) || active) === (normalized(b[key]) || active);
    }
    if (datedContract && key === 'interest') {
      const left = canonicalMoneyAmount(a[key]?.trim() || '0');
      const right = canonicalMoneyAmount(b[key]?.trim() || '0');
      if (left !== undefined && right !== undefined) return left === right;
    }
    return normalized(a[key]) === normalized(b[key]);
  });
}

/** Registry details belong to the creditor even when only one contract carries them. */
export function creditorRegistryDetails(rows: readonly DebtRow[]): DebtRow {
  return Object.fromEntries(
    registryKeys.map((key) => {
      const values = new Set(
        rows.flatMap((row) => (row[key]?.trim() ? [row[key].trim()] : [])),
      );
      return [
        key,
        values.size === 1 ? (values.values().next().value ?? null) : null,
      ];
    }),
  );
}

export function hasOverlappingObligations(rows: readonly DebtRow[]): boolean {
  return rows.some((row, index) =>
    rows.slice(index + 1).some((other) => {
      if (sameObligation(row, other)) return true;
      if (creditorIdentifiersConflict(row, other)) return false;
      const number = contractNumber(row);
      const firstDate = canonicalCalendarDate(row.contractDate ?? '');
      const nextDate = canonicalCalendarDate(other.contractDate ?? '');
      const names = [row.name, row.creditorLegalName, row.creditorShortName]
        .map(creditorName)
        .filter(Boolean);
      return (
        !!number &&
        number === contractNumber(other) &&
        (!firstDate || !nextDate || firstDate === nextDate) &&
        (sameCreditor(row, other) ||
          [other.name, other.creditorLegalName, other.creditorShortName].some(
            (name) => names.includes(creditorName(name)),
          ))
      );
    }),
  );
}

/** Registry choices change only organisation details of a previously linked obligation. */
export function applyCreditorRegistryCandidate(
  saved: DebtValue,
  proposed: DebtRow[],
) {
  if (
    !Array.isArray(saved) ||
    !canApplyCreditorRegistryCandidate(saved, proposed)
  )
    return saved;
  return saved.map((current) => {
    const match = proposed.find((row) =>
      matchesObligationForReview(current, row),
    );
    return match
      ? {
          ...current,
          ...Object.fromEntries(
            registryKeys.flatMap((key) =>
              match[key] ? [[key, match[key]]] : [],
            ),
          ),
        }
      : current;
  });
}

export function containsCreditorRegistryCandidate(
  saved: DebtValue,
  proposed: DebtValue,
) {
  return (
    Array.isArray(saved) &&
    Array.isArray(proposed) &&
    proposed.length > 0 &&
    proposed.every((row) =>
      saved.some(
        (current) =>
          matchesObligationForReview(current, row) &&
          registryKeys.every((key) => !row[key] || row[key] === current[key]),
      ),
    )
  );
}

export function canApplyCreditorRegistryCandidate(
  saved: DebtValue,
  proposed: DebtValue,
) {
  return (
    Array.isArray(saved) &&
    Array.isArray(proposed) &&
    proposed.length > 0 &&
    proposed.every(
      (row) =>
        saved.filter((current) => matchesObligationForReview(current, row))
          .length === 1,
    )
  );
}

export function applyObligationCandidate(
  saved: DebtValue,
  proposed: DebtRow[],
) {
  const rows = Array.isArray(saved) ? [...saved] : [];
  for (const row of proposed) {
    const matches = rows.flatMap((current, index) =>
      sameObligation(current, row) || sameRecordedObligation(current, row)
        ? [index]
        : [],
    );
    if (matches.length > 1) continue;
    const index = matches[0];
    const previous = index === undefined ? undefined : rows[index];
    if (index === undefined || !previous) {
      if (!rows.some((current) => matchesObligationForReview(current, row)))
        rows.push(row);
    } else {
      rows[index] = {
        ...row,
        ...(previous.contractDate &&
          !row.contractDate && { contractDate: previous.contractDate }),
        ...Object.fromEntries(
          registryKeys.flatMap((key) =>
            !row[key] && previous[key] ? [[key, previous[key]]] : [],
          ),
        ),
      };
    }
  }
  return rows;
}

export function obligationAmounts(
  debts: DebtValue,
  businessDebts: DebtValue,
  omitBlankRows = false,
) {
  const isSettled = ({ debtStatus }: DebtRow) =>
    [obligationStatuses.closed, obligationStatuses.repaid].some(
      (status) => normalized(status) === normalized(debtStatus),
    );
  const settled = [debts, businessDebts].flatMap((value) =>
    Array.isArray(value) ? value.filter(isSettled) : [],
  );
  const activeRows = (input: DebtValue) => {
    if (!Array.isArray(input)) return null;
    const candidates = omitBlankRows
      ? input.filter((row) => Object.values(row).some((cell) => cell?.trim()))
      : input;
    const groups: DebtRow[][] = [];
    for (const row of candidates) {
      const group = groups.find((entries) =>
        entries.every((previous) => sameRecordedObligation(previous, row)),
      );
      if (group) group.push(row);
      else groups.push([row]);
    }
    const rows = groups.map((group) =>
      group.length > 1
        ? {
            ...group[0],
            ...creditorRegistryDetails(group),
            proof: group.find((row) => row.proof?.trim())?.proof ?? null,
          }
        : (group[0] ?? {}),
    );
    if (omitBlankRows && input.length && !rows.length) return null;
    return rows.flatMap((row) => {
      const status = normalized(row.debtStatus);
      if (isSettled(row)) return [];
      const parsed = canonicalMoneyAmount(row.amount ?? '');
      const amount =
        (status && status !== normalized(obligationStatuses.active)) ||
        parsed?.startsWith('-') ||
        (parsed === '0.00' && isBankObligation(row)) ||
        settled.some((other) => hasOverlappingObligations([row, other]))
          ? undefined
          : parsed;
      const date = row.contractDate
        ? formatCalendarDate(row.contractDate, 'DD.MM.YYYY')
        : '';
      const basis = row.contractNumber
        ? [
            'Договор № ' + row.contractNumber.replace(/^№\s*/, ''),
            date && 'от ' + date,
          ]
            .filter(Boolean)
            .join(' ')
        : row.basis;
      return [
        {
          ...row,
          basis: basis ?? null,
          amount: amount?.replace('.', ',') ?? null,
        },
      ];
    });
  };
  const personal = activeRows(debts);
  const business = activeRows(businessDebts);
  const entries = [...(personal ?? []), ...(business ?? [])];
  const sum = entries.reduce(
    (total, entry) => total + BigInt(entry.amount?.replace(',', '') ?? '0'),
    0n,
  );
  const total =
    entries.some((entry) => entry.amount === null) ||
    hasOverlappingObligations(entries) ||
    (!entries.length && (personal === null || business === null))
      ? null
      : String(sum / 100n) + '.' + String(sum % 100n).padStart(2, '0');
  const withOfficialNames = (rows: DebtRow[] | null): DebtRow[] | null =>
    rows?.map((row) => ({
      ...row,
      name: row.creditorLegalName || row.name || null,
    })) ?? null;
  const headers = groupCreditorObligations(entries).map((rows) => ({
    ...rows[0],
    ...creditorRegistryDetails(rows),
  }));
  return {
    debts: personal,
    businessDebts: business,
    creditorHeaders: withOfficialNames(headers) ?? [],
    total: total === null ? null : formatMoneyAmount(total, 'RUB_DECIMAL'),
    totalWords: total === null ? null : formatMoneyAmount(total, 'RUB_WORDS'),
  };
}
