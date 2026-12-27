import { fingerprintInput, IdempotencyFailure } from '../modules/idempotency';
import type { ProcessingPorts, WorkRunCommandKey } from '../modules/processing';
import { WorkError } from '../modules/works';
import { brandGenerationId } from '../platform/ids';

export async function workRunRequest(
  processing: ProcessingPorts,
  command: WorkRunCommandKey & { workId: string },
  body: unknown,
) {
  const { workspaceId, workId, kind, key } = command;
  const ref = { workspaceId, kind, key };
  const fingerprint = await fingerprintInput({
    params: { workspaceId, workId },
    body,
  });
  async function acceptedReceipt() {
    const accepted = await processing.internal.commandReceipt(ref);
    if (!accepted) return;
    if (accepted.workId !== workId || accepted.fingerprint !== fingerprint)
      throw new IdempotencyFailure('IDEMPOTENCY_CONFLICT');
    if (!accepted.runAvailable) throw new WorkError('NOT_FOUND');
    return accepted;
  }
  return {
    fingerprint,
    async replay() {
      return (await acceptedReceipt())?.runId;
    },
    async replayGeneration() {
      const accepted = await acceptedReceipt();
      if (!accepted) return;
      if (!accepted.generationId) throw new WorkError('NOT_FOUND');
      return brandGenerationId(accepted.generationId);
    },
    async remember(ports: ProcessingPorts, runId: string) {
      if (
        !(await ports.internal.rememberCommand({
          ...ref,
          workId,
          fingerprint,
          runId,
        }))
      )
        throw new IdempotencyFailure('IDEMPOTENCY_CONFLICT');
    },
  };
}
