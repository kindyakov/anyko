import { canonicalCalendarDate } from '@anyko/document-values/calendar-date';

import type { GenerationModule } from '../../modules/generation';
import type { Clock } from '../../platform/clock';

export async function readFillingDates(
  generation: Pick<GenerationModule['internal'], 'readDefaultDocumentDate'>,
  clock: Clock,
  input: { workspaceId: string; workId: string; defaultDocumentDate: boolean },
) {
  const fixedDate = input.defaultDocumentDate
    ? await generation.readDefaultDocumentDate(input.workspaceId, input.workId)
    : null;
  const referenceDate = clock.now().toLocaleDateString('sv-SE', {
    timeZone: 'Europe/Moscow',
  });
  return {
    referenceDate,
    defaultDocumentDate: input.defaultDocumentDate
      ? (fixedDate ?? canonicalCalendarDate(referenceDate) ?? null)
      : null,
  };
}
