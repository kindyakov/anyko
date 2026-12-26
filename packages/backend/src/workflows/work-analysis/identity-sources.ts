export function passportSourceIds(
  sources: readonly { id: string; text: string }[],
  passportCitation?: (text: string) => string | undefined,
) {
  return new Set(
    sources.filter(({ text }) => passportCitation?.(text)).map(({ id }) => id),
  );
}
