import { expect } from 'bun:test';

import { brandDocumentId } from '../../../../packages/backend/src/platform/ids';
import type { BflDraftFixture } from '../support/bfl-draft-agent';

export const questionFragmentId = 'question.11';
export const questionQuote = 'Ольга указана в старой анкете.';

export async function verifyManualScalarDetachment({
  api,
  scope,
  workId,
  sourceId,
  configure,
  checkingDraft,
  finished,
}: BflDraftFixture & { sourceId: string }) {
  const { chat, intake, review, views } = api.workHttp;
  const read = () => views.get(scope, workId);
  const fromSource = await read();
  checkingDraft(async () => {
    expect((await read()).work.revision).toBe(fromSource.work.revision);
  });
  configure(
    [
      {
        changes: [
          {
            field: 'firstName',
            question: 'Уточнить имя по старой анкете.',
            proposed: 'Ольга',
            evidence: [
              {
                documentId: sourceId,
                fragmentId: questionFragmentId,
                quote: questionQuote,
              },
            ],
          },
        ],
      },
    ],
    ['applied'],
  );
  const turn = await chat.send(scope, {
    workId,
    correlationId: crypto.randomUUID(),
    userText: 'Уточни, требуется ли менять имя по старой анкете.',
    mode: 'edit',
  });
  expect((await finished(turn.runId)).status).toBe('succeeded');
  const withQuestion = await read();
  const question = withQuestion.facts.questions?.find(
    ({ field }) => field === 'firstName',
  );
  expect(question).toMatchObject({ proposed: 'Ольга' });
  if (!question) throw new Error('DRAFT_FIRST_NAME_QUESTION_MISSING');
  await review.resolveQuestion(scope, {
    workId,
    revision: withQuestion.work.revision,
    questionId: question.id,
    action: 'keep',
  });
  const retained = await read();
  expect(retained.facts.values.firstName).toBe('Семён');
  await review.editValues(scope, {
    workId,
    revision: retained.work.revision,
    values: { firstName: 'Ольга' },
  });
  const corrected = await read();
  expect(corrected.facts.values).toMatchObject({
    firstName: 'Ольга',
    lastName: 'Лабораторный',
  });
  await intake.removeDocument(scope, {
    workId,
    documentId: brandDocumentId(sourceId),
    revision: corrected.work.revision,
  });
  for (let retry = 0; retry < 150; retry++) {
    const current = await read();
    if (current.cleanupPending) {
      await Bun.sleep(50);
      continue;
    }
    expect(current.facts.values).toMatchObject({
      firstName: 'Ольга',
      lastName: null,
    });
    await review.restoreRevision(scope, {
      workId,
      revision: current.work.revision,
      targetRevision: corrected.work.revision,
    });
    const restored = await read();
    expect(restored.facts.values).toMatchObject({
      firstName: 'Ольга',
      lastName: null,
    });
    const revisions = await review.revisions(scope, {
      workId,
      page: 1,
      pageSize: 10,
    });
    for (const data of [restored.facts, revisions]) {
      const serialized = JSON.stringify(data);
      expect(serialized).not.toContain('Семён');
      expect(serialized).not.toContain('Лабораторный');
    }
    return;
  }
  throw new Error('DRAFT_SOURCE_NOT_DETACHED');
}
