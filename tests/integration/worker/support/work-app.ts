import { type Right, rightCatalog } from '@anyko/backend/scope';
import type { Logger } from '@anyko/logger';

import { createApp } from '../../../../apps/api/src/http/app';
import type { ApiBackend } from '../../../../packages/backend/src/runtime';

export function fixtureWorkApp(
  apiBackend: ApiBackend,
  logger: Logger,
  workspaceId: string,
  userId: string,
  rights: readonly Right[] = rightCatalog,
) {
  const { workHttp, documentHttp } = apiBackend;
  const access = {
    ...workHttp.access,
    session: () =>
      Promise.resolve({
        user: {
          id: userId,
          name: 'Fixture',
          email: 'fixture@example.test',
        },
        memberships: [
          {
            workspace: { id: workspaceId, name: 'Workspace' },
            rights: [...rights],
          },
        ],
      }),
  };
  return createApp({
    environment: 'test',
    logger,
    workHttp: { ...workHttp, access },
    documentHttp: { ...documentHttp, access },
  });
}
