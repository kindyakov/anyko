import type { Tx } from '#backend/platform/transactions/index';

import type { DocumentAgents } from './application/model-ports';
import type { AgentSessionStore } from './application/session/port';

export type { FieldDefinition } from '#backend/profiles/field-values';
export type { ChecklistSuggestion } from './application/analysis/checklist-suggestion';
export {
  checklistWriteTool,
  fieldWriteTool,
} from './application/chat/contracts';
export {
  chatProgressSchema,
  type ChatDelta,
  type ChatProgress,
  type ChatProgressFeed,
} from './application/chat/progress';
export {
  type AnalysisStepInput,
  type DocumentAgents,
  extractionPromptRevision,
  visionPromptRevision,
  type WorkReadContext,
  type WorkSourceReader,
} from './application/model-ports';
export type {
  AgentSessionContext,
  WorkFacts,
} from './application/session/schemas';

// Фасад агентов: сессия работы (контекст и согласование кандидатов) для процессов. Внешние вызовы
// модели (DocumentAgents выше) идут через порт вне UnitOfWork и не входят в фасад транзакции.
export interface AgentsPorts {
  // Внутренние операции сессии: право проверяет процесс, который их вызывает.
  readonly internal: AgentSessionStore;
}
export interface AgentsModule extends AgentsPorts {
  readonly model: DocumentAgents;
  in(tx: Tx): AgentsPorts;
}
