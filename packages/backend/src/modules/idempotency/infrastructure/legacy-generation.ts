import type { Database } from '@anyko/database';

import type { Clock } from '../../../platform/clock';
import { IdempotencyFailure } from '../errors';

export function createLegacyGenerationReplay(
  db: Pick<Database, 'idempotencyKey'>,
  clock: Clock,
) {
  return async (workspaceId: string, key: string, fingerprint: string) => {
    const row = await db.idempotencyKey.findUnique({
      where: {
        workspaceId_command_key: {
          workspaceId,
          key,
          command: 'POST /workspaces/:workspaceId/works/:workId/generate',
        },
      },
      select: {
        fingerprint: true,
        expiresAt: true,
        state: true,
        status: true,
      },
    });
    if (!row || row.expiresAt <= clock.now()) return false;
    if (row.fingerprint !== fingerprint)
      throw new IdempotencyFailure('IDEMPOTENCY_CONFLICT');
    if (row.state === 'in_progress')
      throw new IdempotencyFailure('IDEMPOTENCY_IN_PROGRESS');
    // Старый ответ подтверждает принятие команды, но не содержит ID выпуска.
    return row.state === 'completed' && row.status === 202;
  };
}
