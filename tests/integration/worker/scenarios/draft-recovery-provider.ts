import { z } from 'zod';

const operationTool = 'applyDraftOperations';
const request = z.object({
  model: z.string(),
  stream: z.boolean().optional(),
  messages: z.array(
    z.object({
      role: z.string(),
      content: z.unknown(),
      tool_call_id: z.string().optional(),
    }),
  ),
});
export const waitQuestion = 'Уточните, какой договор относится к пятому банку?';
export const waitRemaining = 'Сверить основание по пятому банку.';
export const recoveryAnswer =
  'Проверены пять результатов. В черновике пять строк.';
export const scanQuote = 'Договор № SYN-005';
export const scanFragment = 'scan.2';
export const leadingScanQuestion = 'Подтверди, что номер договора SYN-005.';
export const decisionIds = ['first', 'second', 'third', 'fourth', 'fifth'];
export const followingDecisionIds = [
  'sixth',
  'seventh',
  'eighth',
  'ninth',
  'tenth',
];

export function recoveryProvider() {
  let decision:
    | {
        documentId: string;
        interrupted: boolean;
        readScan: boolean;
        leadingPrompt: boolean;
        multipleBatches: boolean;
        waitForLawyer: boolean;
        beforeDecision?:
          | ((signal: AbortSignal | null | undefined) => Promise<void>)
          | undefined;
      }
    | undefined;
  const visualRequests: z.infer<typeof request>['messages'][] = [];
  const calls: z.infer<typeof request>['messages'][] = [];
  const fetchFixture = Object.assign(
    async (_request: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (init?.method !== 'POST') return Response.json({ data: [] });
      if (!decision) throw new Error('DRAFT_DECISION_EXPECTED');
      const { model, messages, stream } = request.parse(
        JSON.parse(z.string().parse(init.body)),
      );
      if (model === 'fixture-vision') {
        visualRequests.push(messages);
        if (stream) {
          const content = JSON.stringify({ description: scanQuote });
          const chunk = { id: 'controlled-draft-visual', model };
          return new Response(
            [
              {
                ...chunk,
                choices: [
                  {
                    index: 0,
                    delta: { role: 'assistant', content },
                    finish_reason: null,
                  },
                ],
              },
              {
                ...chunk,
                choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
              },
            ]
              .map((part) => 'data: ' + JSON.stringify(part) + '\n\n')
              .join('') + 'data: [DONE]\n\n',
            { headers: { 'content-type': 'text/event-stream' } },
          );
        }
        return Response.json({
          id: 'controlled-draft-visual',
          model,
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: JSON.stringify({ description: scanQuote }),
              },
            },
          ],
        });
      }
      calls.push(messages);
      await decision.beforeDecision?.(
        init.signal ??
          (_request instanceof Request ? _request.signal : undefined),
      );
      const hasFirstResults = messages.some(
        ({ tool_call_id }) => tool_call_id === 'fifth',
      );
      const hasResults = decision.multipleBatches
        ? messages.some(({ tool_call_id }) => tool_call_id === 'tenth')
        : hasFirstResults;
      const secondBatch = decision.multipleBatches && hasFirstResults;
      const batch = secondBatch ? followingDecisionIds : decisionIds;
      const readOriginal = decision.readScan && calls.length === 1;
      const data = (choice: Record<string, unknown>) =>
        'data: ' +
        JSON.stringify({
          id: 'controlled-draft-provider',
          model: 'fixture',
          choices: [{ index: 0, ...choice }],
        }) +
        '\n\n';
      const operations = batch.map((id, index) => {
        const name =
          'Банк ' + String(index + 1 + (secondBatch ? decisionIds.length : 0));
        return {
          index,
          id,
          type: 'function',
          function: {
            name: operationTool,
            arguments: JSON.stringify({
              changes: [
                {
                  field: 'debts',
                  rowId: 'new:' + id,
                  column: 'name',
                  value: name,
                  evidence: [
                    {
                      documentId: decision?.documentId,
                      fragmentId: 'fixture.1',
                      quote: name,
                    },
                  ],
                },
                ...(decision?.readScan && id === 'fifth'
                  ? [
                      {
                        field: 'debts',
                        rowId: 'new:' + id,
                        column: 'contractNumber',
                        value: 'SYN-005',
                        evidence: [
                          {
                            documentId: decision.documentId,
                            fragmentId: scanFragment,
                            quote: scanQuote,
                          },
                        ],
                      },
                    ]
                  : []),
              ],
            }),
          },
        };
      });
      const requestedRead = [
        {
          index: 0,
          id: 'read-original-fixture',
          type: 'function',
          function: {
            name: decision.leadingPrompt ? 'readOriginal' : 'repeatOriginal',
            arguments: JSON.stringify({
              documentId: decision.documentId,
              fragmentId: scanFragment,
              ...(decision.leadingPrompt && { question: leadingScanQuestion }),
            }),
          },
        },
      ];
      const remaining =
        decision.waitForLawyer && !hasResults
          ? [
              ...operations,
              {
                index: operations.length,
                id: 'wait-for-lawyer',
                type: 'function',
                function: {
                  name: 'waitForLawyer',
                  arguments: JSON.stringify({
                    question: waitQuestion,
                    remaining: waitRemaining,
                  }),
                },
              },
            ]
          : operations;
      const chunk = data({
        delta: hasResults
          ? { role: 'assistant', content: recoveryAnswer }
          : {
              role: 'assistant',
              tool_calls: readOriginal ? requestedRead : remaining,
            },
        finish_reason: null,
      });
      const result = decision.interrupted
        ? chunk
        : chunk +
          data({
            delta: {},
            finish_reason: hasResults ? 'stop' : 'tool_calls',
          }) +
          'data: [DONE]\n\n';
      return new Response(result, {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
    { preconnect: fetch.preconnect },
  );
  return {
    calls,
    fetch: fetchFixture,
    visualRequests,
    visionCalls: () => visualRequests.length,
    configure: (
      documentId: string,
      options: {
        interrupted?: boolean;
        readScan?: boolean;
        leadingPrompt?: boolean;
        multipleBatches?: boolean;
        waitForLawyer?: boolean;
        beforeDecision?: (
          signal: AbortSignal | null | undefined,
        ) => Promise<void>;
      } = {},
    ) => {
      decision = {
        documentId,
        interrupted: options.interrupted ?? false,
        readScan: options.readScan ?? false,
        leadingPrompt: options.leadingPrompt ?? false,
        multipleBatches: options.multipleBatches ?? false,
        waitForLawyer: options.waitForLawyer ?? false,
        beforeDecision: options.beforeDecision,
      };
      calls.splice(0);
      visualRequests.splice(0);
    },
  };
}
