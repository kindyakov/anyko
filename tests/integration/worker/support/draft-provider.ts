import type { DocumentAgents } from '../../../../packages/backend/src/modules/agents';
import type { DocumentParser } from '../../../../packages/backend/src/modules/documents';

export const draftFragment = 'fixture.1';

export function draftMaterial(
  markdown: string,
): Awaited<ReturnType<DocumentParser['parseDocument']>> {
  return {
    markdown,
    processorVersion: 'fixture',
    images: [],
    fragmentCatalog: {
      version: 1,
      truncated: false,
      fragments: [
        {
          id: draftFragment,
          kind: 'text',
          origin: 'native',
          position: { type: 'pdf', page: 1 },
          text: markdown,
        },
      ],
    },
  };
}

export function draftModelReply(
  changes: Record<string, unknown>[],
  answer = 'Подготовил черновик.',
): DocumentAgents['chat'] {
  return async ({ draftOperations }) => {
    if (!draftOperations) throw new Error('DRAFT_OPERATIONS_EXPECTED');
    await draftOperations.accept(
      changes.map((change) => ({
        toolCallId: crypto.randomUUID(),
        input: JSON.stringify({ changes: [change] }),
      })),
    );
    return { answer, usage: { inputTokens: 1, outputTokens: 1 } };
  };
}
