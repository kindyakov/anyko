import { expect, test } from 'bun:test';

import { brandDocumentId } from '../../../packages/backend/src/platform/ids';

import { bflDraftFragment, withBflDraftAgent } from './support/bfl-draft-agent';

const quote = 'Получатель корреспонденции: Семён';
let recognition = [bflDraftFragment('name.1', quote, 'native', 1)];
let sourceId: string;
let requests = 0;

test(
  'смена OCR оставляет значение на проверке и требует отдельного поручения по новому основанию',
  withBflDraftAgent(
    () => recognition,
    async ({ api, scope, workId, upload, finished }) => {
      sourceId = await upload();
      const documentId = brandDocumentId(sourceId);
      const { intake, views } = api.workHttp;
      const runId = await intake.analyzeWork(scope, {
        workId,
        correlationId: crypto.randomUUID(),
      });
      expect(await finished(runId)).toMatchObject({ status: 'succeeded' });
      const read = () => views.get(scope, workId);
      expect((await read()).facts.values.firstName).toBe('Семён');

      // Одинаковая цитата в новом OCR не переносит адрес прежней редакции.
      recognition = [bflDraftFragment('name.2', quote, 'native', 1)];
      await api.documentHttp.documents.commands.retry(
        scope,
        documentId,
        crypto.randomUUID(),
      );
      for (let retry = 0; retry < 150; retry++) {
        if ((await read()).documents[0]?.readyRevision === 2) break;
        await Bun.sleep(50);
      }
      expect((await read()).documents[0]).toMatchObject({
        readyRevision: 2,
        processingRevision: 1,
      });
      await intake.updateRecognition(scope, {
        workId,
        documentId,
        ocrRevision: 2,
      });
      const updated = await read();
      expect(requests).toBe(2);
      expect(updated.sourceChanges).toEqual({
        processed: 0,
        added: [],
        recognitionUpdated: [{ documentId, previousRevision: 1 }],
      });
      expect(updated.facts.values.firstName).toBe('Семён');
      expect(updated.facts.needsReview).toContain('firstName');
      expect(
        updated.facts.candidates.some(({ field }) => field === 'firstName'),
      ).toBe(false);

      const followUp = await intake.analyzeWork(scope, {
        workId,
        intent: 'include-new',
        correlationId: crypto.randomUUID(),
      });
      expect(await finished(followUp)).toMatchObject({ status: 'succeeded' });
      const checked = await read();
      expect(
        checked.facts.candidates.find(({ field }) => field === 'firstName'),
      ).toMatchObject({
        evidence: [{ documentId, fragment: { id: 'name.2', revision: 2 } }],
      });
      expect(checked.facts.needsReview ?? []).not.toContain('firstName');
      expect(checked.sourceChanges?.recognitionUpdated).toEqual([]);
    },
    {
      context: 131072,
      calls(body) {
        const turn = requests++;
        if (turn % 2 !== 0) return [];
        const fragmentId = turn === 0 ? 'name.1' : 'name.2';
        if (turn === 2) {
          const user = body.messages.find(
            ({ role }) => role === 'user',
          )?.content;
          expect(user).toContain(
            `"recognitionUpdated":[{"documentId":"${sourceId}","previousRevision":1}]`,
          );
          expect(user).not.toContain('name.1');
        }
        return [
          {
            name: 'applyDraftOperations',
            args: {
              changes: [
                {
                  field: 'firstName',
                  value: 'Семён',
                  evidence: [{ documentId: sourceId, fragmentId, quote }],
                },
              ],
            },
          },
        ];
      },
    },
  ),
);
