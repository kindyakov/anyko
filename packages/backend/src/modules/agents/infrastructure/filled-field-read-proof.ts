import { literalSourceQuote } from '../../../platform/source-quote';

import type { createWorkContextBudget } from './context-budget';

type BudgetProcessor = ReturnType<typeof createWorkContextBudget>['processor'];

export function createFilledFieldReadProof(budget: BudgetProcessor) {
  const pending = new Map<string, () => void>();
  const issued = new Set<string>();
  const nextFieldOffset = new Map<string, number>();
  const fields = new Set<string>();
  const sources: {
    documentId: string;
    imagePath: string | null;
    text: string;
  }[] = [];

  const record = (toolCallId: string | undefined, apply: () => void) => {
    if (!toolCallId) return;
    if (issued.has(toolCallId)) {
      pending.delete(toolCallId);
      return;
    }
    issued.add(toolCallId);
    pending.set(toolCallId, apply);
  };
  return {
    processor: {
      ...budget,
      async processLLMRequest(
        args: Parameters<BudgetProcessor['processLLMRequest']>[0],
      ) {
        const result = await budget.processLLMRequest(args);
        // Tool execution alone does not count: an oversized result can be removed from the request.
        for (const message of result?.prompt ?? args.prompt) {
          if (message.role !== 'tool') continue;
          for (const part of message.content) {
            pending.get(part.toolCallId)?.();
            pending.delete(part.toolCallId);
          }
        }
        return result;
      },
    },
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
