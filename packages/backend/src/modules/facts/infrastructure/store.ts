import type { Database } from '@anyko/database';

import {
  transactionHandle,
  type Tx,
} from '#backend/platform/transactions/index';
import { bflFactPolicy } from '#backend/profiles/bfl/fact-policy';
import type { FactPolicy } from '#backend/profiles/fact-policy';

import { createFactRules, type FactsStore } from '..';

export function createFactsStore(
  db: Pick<Database, 'workFacts' | 'work'>,
  resolve: (version: string) => FactPolicy = () => bflFactPolicy,
): FactsStore {
  const policy = async (workspaceId: string, workId: string) => {
    const work = await db.work.findFirst({
      where: { id: workId, workspaceId },
      select: { packageVersion: true },
    });
    return work ? resolve(work.packageVersion) : bflFactPolicy;
  };
  return {
    policy,
    async get(workspaceId, workId, factPolicy) {
      const row = await db.workFacts.findFirst({
        where: { workspaceId, workId },
      });
      const rules = factPolicy ?? (await policy(workspaceId, workId));
      return row
        ? rules.factsSchema.parse(row.payload)
        : createFactRules(rules).emptyFacts();
    },
    async save(workspaceId, workId, facts, factPolicy) {
      const rules = factPolicy ?? (await policy(workspaceId, workId));
      const payload = {
        ...rules.factsSchema.parse(facts),
      };
      await db.workFacts.upsert({
        where: { workId },
        create: { workspaceId, workId, payload },
        update: { payload },
      });
    },
    async erase(workspaceId, workId) {
      await db.workFacts.deleteMany({ where: { workspaceId, workId } });
    },
  };
}

// Сведения внутри транзакции действия: токен превращается в клиент транзакции драйвера.
export function factsStoreFor(
  tx: Tx,
  resolve?: (version: string) => FactPolicy,
): FactsStore {
  return createFactsStore(
    transactionHandle<Pick<Database, 'workFacts' | 'work'>>(tx),
    resolve,
  );
}
