import type { Database } from '@anyko/database';

import type { AgentThreadStore } from '../../application/session/port';

export function createAgentThreadStore(
  db: Pick<Database, 'workAgentThread'>,
): AgentThreadStore {
  return {
    async register(workspaceId, workId, id) {
      await db.workAgentThread.create({ data: { id, workspaceId, workId } });
    },
    async list(workspaceId, workId) {
      const threads = await db.workAgentThread.findMany({
        where: { workspaceId, workId },
        select: { id: true },
      });
      return threads.map(({ id }) => id);
    },
    async erase(workspaceId, threadIds) {
      if (!threadIds.length) return;
      await db.workAgentThread.deleteMany({
        where: { workspaceId, id: { in: [...threadIds] } },
      });
    },
  };
}
