import type { createWorkContextBudget } from './context-budget';

type BudgetProcessor = ReturnType<typeof createWorkContextBudget>['processor'];

export function observeToolResponses(budget: BudgetProcessor) {
  const pending = new Map<string, () => void>();
  const issued = new Set<string>();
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
    record,
  };
}
