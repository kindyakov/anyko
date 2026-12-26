import { canonicalMoneyAmount, formatMoneyAmount } from './money';
import { creditorRegistryDetails, obligationStatuses } from './obligations';

type Row = Record<string, string | null>;
type Value = string | Row[] | null | undefined;

function recordedRows(value: Value): Row[] | null {
  if (!Array.isArray(value)) return null;
  const rows = value.filter((row) =>
    Object.values(row).some((cell) => cell?.trim()),
  );
  if (!rows.length && value.length) return null;
  return rows.flatMap((row) => {
    if (
      row.debtStatus === obligationStatuses.closed ||
      row.debtStatus === obligationStatuses.repaid
    )
      return [];
    const parsedAmount = canonicalMoneyAmount(row.amount ?? '');
    return [
      {
        ...row,
        amount: parsedAmount?.startsWith('-') ? null : (parsedAmount ?? null),
      },
    ];
  });
}

function groupByRecordedLink(entries: readonly Row[]): Row[][] {
  const groups: Row[][] = [];
  const links = new Map<string, Row[]>();
  for (const row of entries) {
    const reference = row.creditorRef;
    const linked = reference ? links.get(reference) : undefined;
    if (linked) linked.push(row);
    else {
      const group = [row];
      groups.push(group);
      if (reference) links.set(reference, group);
    }
  }
  return groups;
}

export function recordedObligations(personal: Value, business: Value) {
  const debts = recordedRows(personal);
  const businessDebts = recordedRows(business);
  const entries = [...(debts ?? []), ...(businessDebts ?? [])];
  const groups = groupByRecordedLink(entries);
  const creditorHeaders = groups.map((group): Row => {
    const details = creditorRegistryDetails(group);
    const names = new Set(group.flatMap(({ name }) => (name ? [name] : [])));
    const name =
      details.creditorLegalName ??
      (names.size === 1 ? (names.values().next().value ?? null) : null);
    return { ...details, name };
  });
  const cents =
    debts !== null &&
    businessDebts !== null &&
    entries.every(({ amount }) => amount != null)
      ? entries.reduce(
          (sum, { amount }) => sum + BigInt(amount?.replace('.', '') ?? '0'),
          0n,
        )
      : null;
  const total =
    cents === null
      ? null
      : `${String(cents / 100n)}.${String(cents % 100n).padStart(2, '0')}`;
  return {
    debts,
    businessDebts,
    creditorHeaders,
    total: total === null ? null : formatMoneyAmount(total, 'RUB_DECIMAL'),
    totalWords: total === null ? null : formatMoneyAmount(total, 'RUB_WORDS'),
    groups,
  };
}
