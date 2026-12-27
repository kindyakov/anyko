import type { Clock } from '../../platform/clock';
import type { Tx, UnitOfWork } from '../../platform/transactions';

import { isActive } from './application/is-active';
import { listRuns } from './application/list-runs';
import { startRun } from './application/start-run';
import { claimWorkAttempt } from './application/work-attempt';
import type { WorkProcessingStore } from './application/work-ports';

import type { ProcessingModule, ProcessingPorts } from './index';

export interface ProcessingDeps {
  uow: UnitOfWork;
  store: WorkProcessingStore;
  // Хранилище внутри транзакции действия (infrastructure).
  storeFor: (tx: Tx) => WorkProcessingStore;
  newId: () => string;
  clock: Clock;
}

export function createProcessingModule(deps: ProcessingDeps): ProcessingModule {
  const bind = (store: WorkProcessingStore): ProcessingPorts => {
    const start = startRun({ store, newId: deps.newId });
    return {
      internal: {
        thread: store.thread,
        threads: store.threads,
        cancel: store.cancel,
        getAgentRun: (...args) => store.getAgentRun(...args),
        agentRuns: (...args) => store.agentRuns(...args),
        agentClarifications: (...args) => store.agentClarifications(...args),
        stopAgentRun: (...args) => store.stopAgentRun(...args),
        resumeAgentRun: (...args) => store.resumeAgentRun(...args),
        reviewAgentRun: (...args) => store.reviewAgentRun(...args),
        erase: store.erase,
        eraseThreads: store.eraseThreads,
        sourceVisuals: (...args) => store.sourceVisuals(...args),
        sourceCoverage: (...args) => store.sourceCoverage(...args),
        active: (workspaceId, workId) => store.active(workspaceId, workId),
        analyzedSources: (...args) => store.analyzedSources(...args),
        waitingAnalyses: () => store.waitingAnalyses(),
        releaseAnalysis: (...args) => store.releaseAnalysis(...args),
        commandReceipt: (key) => store.commandReceipt(key),
        rememberCommand: (receipt) => store.rememberCommand(receipt),
      },
      commands: { start },
      queries: {
        activeChatId: (scope, workId) =>
          store.activeChatId(scope.workspaceId, workId),
        isActive: isActive({ store }),
        runs: listRuns({ store }),
      },
    };
  };
  return {
    ...bind(deps.store),
    claimAttempt: claimWorkAttempt(deps),
    in: (tx) => bind(deps.storeFor(tx)),
  };
}
