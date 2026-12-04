import type { Tx } from '#backend/platform/transactions/index';

import type { AgentSessionStore } from './application/session/port';

import type { AgentsModule, AgentsPorts, DocumentAgents } from './';

export interface AgentsDeps {
  store: AgentSessionStore;
  model: DocumentAgents;
  // Хранилище сессии внутри транзакции действия (infrastructure).
  storeFor: (tx: Tx) => AgentSessionStore;
}

export function createAgentsModule(deps: AgentsDeps): AgentsModule {
  const bind = (store: AgentSessionStore): AgentsPorts => ({ internal: store });
  return {
    ...bind(deps.store),
    model: deps.model,
    in: (tx) => bind(deps.storeFor(tx)),
  };
}
