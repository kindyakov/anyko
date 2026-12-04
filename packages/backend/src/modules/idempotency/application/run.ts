import type { Logger } from '@anyko/logger';

import type { Clock } from '#backend/platform/clock';

import {
  afterMs,
  CAPTURE_LEASE_MS,
  RESULT_RETENTION_MS,
} from '../domain/policy';
import { IdempotencyFailure } from '../errors';

import type {
  CommandResponse,
  IdempotencyKeyRef,
  IdempotencyStore,
  StoredOutcome,
} from './ports';

export interface IdempotentCommand extends IdempotencyKeyRef {
  readonly fingerprint: string;
}

export interface IdempotencyDeps {
  readonly store: IdempotencyStore;
  readonly clock: Clock;
  readonly newToken: () => string;
  readonly logger: Logger;
}

export type IdempotentResult = StoredOutcome & {
  readonly replayed: boolean;
};

// Захват → выполнение → сохранение ответа. Повтор с тем же входом получает сохранённый ответ и
// сценарий не запускается. Ошибка выполнения снимает захват: повтор с тем же ключом выполнится заново.
export async function runIdempotent(
  deps: IdempotencyDeps,
  command: IdempotentCommand,
  execute: () => Promise<CommandResponse>,
): Promise<IdempotentResult> {
  const ref: IdempotencyKeyRef = {
    workspaceId: command.workspaceId,
    command: command.command,
    key: command.key,
  };
  const token = deps.newToken();
  const now = deps.clock.now();
  const outcome = await deps.store.acquire({
    ...ref,
    fingerprint: command.fingerprint,
    token,
    now,
    expiresAt: afterMs(now, RESULT_RETENTION_MS),
    lockedUntil: afterMs(now, CAPTURE_LEASE_MS),
  });
  switch (outcome.kind) {
    case 'replay':
      return { ...outcome.outcome, replayed: true };
    case 'conflict':
      throw new IdempotencyFailure('IDEMPOTENCY_CONFLICT');
    case 'in_progress':
      throw new IdempotencyFailure('IDEMPOTENCY_IN_PROGRESS');
    case 'acquired':
      break;
  }
  let completed: CommandResponse;
  try {
    completed = await execute();
  } catch (error) {
    await deps.store.release(ref, token);
    throw error;
  }
  const outcomeToStore = {
    kind: 'response',
    response: completed.response,
  } as const;
  const saved = await deps.store.complete(
    ref,
    token,
    outcomeToStore,
    completed.resource,
    deps.clock.now(),
  );
  if (!saved)
    // Захват перехвачен после истечения срока: ответ уже выполненной команды отдаём, но
    // сохранить его для повтора нельзя. Событие нужно для разбора возможного повторного запуска.
    deps.logger.warn({
      event: 'idempotency_lease_lost',
      route: command.command,
    });
  return { ...outcomeToStore, replayed: false };
}
