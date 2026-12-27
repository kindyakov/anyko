export function literalScanQuote(source: string | undefined, quote: string) {
  const value = quote.trim();
  if (!source || !value) return undefined;
  const content = value.split(/\s+/u).map(RegExp.escape).join('\\s+');
  const start = /^\p{N}/u.test(value)
    ? '(?<![\\p{L}\\p{N}+−-]|\\p{N}[.,:/ -])'
    : /^\p{L}/u.test(value)
      ? '(?<![\\p{L}\\p{N}]|[\\p{L}\\p{N}]-)'
      : '';
  const end = /\p{N}$/u.test(value)
    ? '(?![\\p{L}\\p{N}]|[.,:/ -]\\p{N})'
    : /\p{L}$/u.test(value)
      ? '(?![\\p{L}\\p{N}]|-[\\p{L}\\p{N}])'
      : '';
  const match = new RegExp(start + content + end, 'u').exec(source)?.[0];
  return match && match.length <= 2000 ? match : undefined;
}

export function literalSourceQuote(source: string | undefined, quote: string) {
  if (!quote.trim() || source === undefined) return undefined;
  if (source.includes(quote)) return quote;
  const pattern = quote.trim().split(/\s+/u).map(RegExp.escape).join('\\s+');
  const match = new RegExp(pattern, 'u').exec(source)?.[0];
  return match && match.length <= 2000 ? match : undefined;
}
