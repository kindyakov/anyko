import { ApiError } from '@/lib/api/errors';
import { isUnsettledOutcome } from '@/lib/api/idempotency';

export function isUnsettledWorkCommand(error: unknown): boolean {
  return (
    isUnsettledOutcome(error) ||
    (error instanceof ApiError &&
      error.status !== undefined &&
      error.status >= 500)
  );
}
