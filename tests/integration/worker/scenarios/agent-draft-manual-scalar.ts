import { expect } from 'bun:test';

import { brandDocumentId } from '../../../../packages/backend/src/platform/ids';

import type { AddressedDraftScenario } from './agent-draft-address';

export async function verifyManualScalarDetachment({
  api,
  scope,
  workId,
  sourceId,
}: Pick<AddressedDraftScenario, 'api' | 'scope' | 'workId' | 'sourceId'>) {
  const { intake, review, views } = api.workHttp;
  const read = () => views.get(scope, workId);
  const fromSource = await read();
  await review.editValues(scope, {
    workId,
    revision: fromSource.work.revision,
    values: { firstName: 'Анатолий' },
  });
  const corrected = await read();
  expect(corrected.facts.values).toMatchObject({
    firstName: 'Анатолий',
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
      firstName: 'Анатолий',
      lastName: null,
    });
    await review.restoreRevision(scope, {
      workId,
      revision: current.work.revision,
      targetRevision: corrected.work.revision,
    });
    const restored = await read();
    expect(restored.facts.values).toMatchObject({
      firstName: 'Анатолий',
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
