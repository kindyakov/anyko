import { expect, test } from 'bun:test';

import { getWorkAgentHistory } from '@anyko/contracts/works';

import { brandDocumentId } from '../../../packages/backend/src/platform/ids';

import { withBflDraftAgent } from './support/bfl-draft-agent';

const image = process.env.ANYKO_TEST_CALCULATION_IMAGE;
const program = [
  'from decimal import Decimal',
  'import json',
  'print(json.dumps({"result": str(sum(Decimal(r["cells"][1]) for r in rows)), "excludedRows": []}))',
].join('\n');
let documentId: string;
let received = false;

test(
  'a question about returns records the exact input and outcome without changing draft values',
  withBflDraftAgent(
    [
      {
        id: 'table.1',
        kind: 'table',
        origin: 'native',
        position: { type: 'pdf', page: 1 },
        rows: [
          [{ text: 'Operation' }, { text: 'Amount' }],
          [{ text: 'Payment' }, { text: '75.00' }],
          [{ text: 'Return' }, { text: '-20.00' }],
        ],
      },
    ],
    async ({ api, app, scope, workId, upload, finished }) => {
      documentId = await upload();
      const before = await api.workHttp.views.get(scope, workId);
      const { runId } = await api.workHttp.chat.send(scope, {
        workId,
        correlationId: crypto.randomUUID(),
        userText: 'Рассчитай сумму с учётом возвратов в таблице.',
        mode: 'question',
      });
      expect(await finished(runId)).toMatchObject({ status: 'succeeded' });
      expect(received).toBe(true);
      const after = await api.workHttp.views.get(scope, workId);
      expect(after.work.revision).toBe(before.work.revision);
      expect(after.facts.values).toEqual(before.facts.values);

      const historyUrl = `http://localhost/api/v1/workspaces/${scope.workspaceId}/works/${workId}/runs/${runId}/agent-history`;
      const readHistory = () => app.handle(new Request(historyUrl));
      const response = await readHistory();
      expect(response.status).toBe(200);
      const history = getWorkAgentHistory.response.schema.parse(
        await response.json(),
      );
      const event = history.items.find(
        ({ kind, input }) =>
          kind === 'tool' && input?.includes('calculate-work-table'),
      );
      expect(JSON.parse(event?.input ?? 'null')).toMatchObject({
        arguments: { documentId, program },
      });
      expect(JSON.parse(event?.output ?? 'null')).toMatchObject({
        outcome: {
          ...(image
            ? { status: 'calculated', result: '55.00' }
            : { status: 'environment_error', reason: 'unavailable' }),
          source: { documentId, fragmentId: 'table.1', revision: 1 },
        },
        rows: [
          { row: 2, cells: ['Payment', '75.00'] },
          { row: 3, cells: ['Return', '-20.00'] },
        ],
      });
      await api.workHttp.intake.removeDocument(scope, {
        workId,
        documentId: brandDocumentId(documentId),
        revision: after.work.revision,
      });
      for (let retry = 0; retry < 150; retry++) {
        const view = await api.workHttp.views.get(scope, workId);
        if (!view.cleanupPending) break;
        await Bun.sleep(50);
      }
      expect((await readHistory()).status).toBe(404);
    },
    {
      context: 131072,
      question: true,
      markdown: 'Payment 75.00; Return -20.00',
      calculationImage: image ?? 'python@sha256:' + '0'.repeat(64),
      calls(body) {
        const toolNames = body.tools?.map(({ function: tool }) => tool.name);
        expect(toolNames).toContain('calculateTable');
        expect(toolNames).not.toContain('applyDraftOperations');
        expect(toolNames).not.toContain('setWorkField');
        const result = body.messages.find(({ role }) => role === 'tool');
        if (result) {
          expect(JSON.stringify(result.content)).toContain(
            image ? '55.00' : 'environment_error',
          );
          received = true;
          return [];
        }
        return [
          {
            name: 'calculateTable',
            args: {
              documentId,
              fragmentId: 'table.1',
              firstRow: 2,
              rowCount: 2,
              program,
            },
          },
        ];
      },
    },
  ),
);
