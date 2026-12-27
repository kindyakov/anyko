import type { WorkView } from '@anyko/contracts/works';

export function sourceReviewLabel(changes: WorkView['sourceChanges']) {
  if (changes?.added.length) return 'Учесть новые';
  if (changes?.recognitionUpdated.length) return 'Пересмотреть основания';
  return undefined;
}
