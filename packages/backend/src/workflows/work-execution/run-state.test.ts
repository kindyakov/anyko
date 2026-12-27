import { expect, test } from 'bun:test';

import { createLogger } from '@anyko/logger';

import type { WorkSummary } from '../../modules/works';

import { createRunState } from './run-state';

test('a late analysis attempt cannot publish against a different package version', async () => {
  const workspaceId = crypto.randomUUID();
  const workId = crypto.randomUUID();
  const date = '2026-12-27T00:00:00.000Z';
  let work: WorkSummary = {
    id: workId,
    title: 'Проверка перехода',
    revision: 5,
    inputRevision: 2,
    packageVersion: 'bfl-bankruptcy-v15',
    confirmedRevision: null,
    defaultDocumentDate: null,
    createdAt: date,
    updatedAt: date,
  };
  const state = createRunState(
    {
      works: {
        internal: {
          get: () => Promise.resolve(work),
          documents: () => Promise.resolve([]),
          event: () => Promise.resolve(),
        },
      },
      logger: createLogger(
        {
          service: 'worker',
          environment: 'test',
          release: 'test',
          level: 'error',
        },
        { write() {} },
      ),
    },
    {
      run: {
        id: crypto.randomUUID(),
        attempts: 1,
        workspaceId,
        workId,
        kind: 'analysis',
        inputRevision: 2,
        documentIds: [],
        settingsRevision: 1,
        generationId: null,
        correlationId: crypto.randomUUID(),
      },
      assertCurrent: () => Promise.resolve(),
      step: () => Promise.resolve(),
    },
  );
  expect((await state.current()).packageVersion).toBe('bfl-bankruptcy-v15');

  // Source additions remain valid within a package.
  work = { ...work, revision: 6, inputRevision: 3 };
  expect((await state.current()).revision).toBe(6);

  // A package switch bumps both counters, also preserving their difference.
  work = {
    ...work,
    revision: 7,
    inputRevision: 4,
    packageVersion: 'bfl-bankruptcy-v16',
  };
  const result = await state.current().catch((error: unknown) => error);
  expect(result).toBeInstanceOf(Error);
  expect(result).toMatchObject({ message: 'STALE_WORK_ATTEMPT' });
});
