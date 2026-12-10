import { expect, test } from 'bun:test';

import { createFilledFieldReadProof } from './filled-field-read-proof';

type Args = Parameters<
  ReturnType<
    typeof createFilledFieldReadProof
  >['processor']['processLLMRequest']
>[0];
type ToolMessage = Extract<Args['prompt'][number], { role: 'tool' }>;

const toolResult = (toolCallId: string): ToolMessage => ({
  role: 'tool',
  content: [
    {
      type: 'tool-result',
      toolCallId,
      toolName: 'read',
      output: { type: 'text', value: 'page' },
    },
  ],
});

test('filled field proof ignores tool results dropped by the context budget', async () => {
  const proof = createFilledFieldReadProof({
    id: 'fixture-budget',
    processLLMRequest: ({ prompt }) =>
      Promise.resolve({ prompt: prompt.slice(2) }),
  });
  const imagePath = 'page-1';
  const quote = {
    documentId: 'source',
    imagePath,
    quote: 'Отчество: Иванович',
  };
  proof.onFieldPage('dropped', 0, null, 'dropped-field');
  proof.onSourcePage(
    quote.documentId,
    quote.quote,
    imagePath,
    'dropped-source',
  );
  proof.onFieldPage('retained', 0, null, 'retained-field');
  proof.onFieldPage('partly-read', 100, null, 'last-page');
  const prompt = [
    'dropped-field',
    'dropped-source',
    'retained-field',
    'last-page',
  ].map(toolResult);

  // The fake budget handles only the prompt. No model or SDK state is needed.
  await proof.processor.processLLMRequest({ prompt } as Args);

  expect(proof.hasReadField('retained')).toBe(true);
  expect(proof.hasReadField('dropped')).toBe(false);
  expect(proof.hasReadField('partly-read')).toBe(false);
  expect(proof.hasReadQuote(quote)).toBe(false);
});
