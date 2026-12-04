import type { Reconciliation } from '../analysis/reconciliation-result';
import type { AgentChatStore } from '../chat/contracts';
import type { AgentHistoryStore } from '../history/contracts';

import type { AgentSession, AgentSessionContext } from './schemas';

export interface AgentThreadStore {
  register: (
    workspaceId: string,
    workId: string,
    threadId: string,
  ) => Promise<void>;
  list: (workspaceId: string, workId: string) => Promise<string[]>;
  // Only remove registrations whose Mastra memory has already been erased.
  erase: (workspaceId: string, threadIds: readonly string[]) => Promise<void>;
}

export interface AgentSessionStore {
  threads: AgentThreadStore;
  history: AgentHistoryStore;
  chat: AgentChatStore;
  get(workspaceId: string, workId: string): Promise<AgentSession | null>;
  ensure(workspaceId: string, workId: string): Promise<AgentSession>;
  accept(input: {
    workspaceId: string;
    workId: string;
    sessionId: string;
    expectedRevision: number;
    runId: string;
    threadId: string;
    context: AgentSessionContext;
    output: Reconciliation;
  }): Promise<void>;
  erase(workspaceId: string, workId: string): Promise<void>;
}
