export function comparableText(value: string): string {
  return value.trim().replace(/\s+/gu, ' ').toLowerCase();
}

export function isRussianCitizenship(value: string): boolean {
  return /^(?:российская федерация|российской федерации|росси[яи]|рф|643)$/u.test(
    comparableText(value),
  );
}
