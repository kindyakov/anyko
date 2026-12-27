import { literalSourceQuote } from '../../../platform/source-quote';

import { observeToolResponses } from './observe-tool-responses';

export function createFilledFieldReadProof(
  budget: Parameters<typeof observeToolResponses>[0],
) {
  const nextFieldOffset = new Map<string, number>();
  const fields = new Set<string>();
  const sources: {
    documentId: string;
    imagePath: string | null;
    text: string;
  }[] = [];

  const { processor, record } = observeToolResponses(budget);
  return {
    processor,
    onFieldPage: (
      field: string,
      offset: number,
      next: number | null,
      toolCallId?: string,
    ) => {
      record(toolCallId, () => {
        if (offset !== (nextFieldOffset.get(field) ?? 0)) return;
        if (next === null) fields.add(field);
        else nextFieldOffset.set(field, next);
      });
    },
    onSourcePage: (
      documentId: string,
      text: string,
      imagePath: string | null,
      toolCallId?: string,
    ) => {
      record(toolCallId, () => {
        sources.push({ documentId, text, imagePath });
      });
    },
    hasReadField(field: string) {
      return fields.has(field);
    },
    hasReadQuote(entry: {
      documentId: string;
      imagePath: string | null;
      quote: string;
    }) {
      return sources.some(
        ({ documentId, imagePath, text }) =>
          documentId === entry.documentId &&
          imagePath === entry.imagePath &&
          literalSourceQuote(text, entry.quote) !== undefined,
      );
    },
  };
}
