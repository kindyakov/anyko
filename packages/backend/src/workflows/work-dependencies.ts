import type { Logger } from '@anyko/logger';

import type { AgentsModule, ChatProgressFeed } from '../modules/agents';
import type { ConnectionsModule } from '../modules/connections';
import type {
  DocumentsModule,
  ResourceLocks,
  SourceStorage,
} from '../modules/documents';
import type { FactsModule } from '../modules/facts';
import type { GenerationModule } from '../modules/generation';
import type { ProcessingIo, ProcessingModule } from '../modules/processing';
import type {
  ReadTemplatePlaceholders,
  ReadTemplateRequirements,
} from '../modules/templates';
import type { WorksModule } from '../modules/works';
import type { UnitOfWork } from '../platform/transactions';
import type { ProcessingProfile } from '../profiles/processing-profile';

// Зависимости исполнения работы: собирает runtime. Процессы получают фасады модулей и UnitOfWork,
// а не наборы хранилищ; внешние вызовы модели (model) выполняются вне UnitOfWork.
export interface WorkDependencies {
  processingProfile(version: string): ProcessingProfile | undefined;
  stepwiseAnalysis: boolean;
  chatProgress?: ChatProgressFeed;
  newId(): string;
  uow: UnitOfWork;
  works: WorksModule;
  facts: FactsModule;
  generation: GenerationModule;
  templatePlaceholders: ReadTemplatePlaceholders;
  templateRequirements: ReadTemplateRequirements;
  processing: ProcessingModule;
  connections: ConnectionsModule;
  agents: AgentsModule;
  documents: DocumentsModule;
  locks: ResourceLocks;
  io: ProcessingIo;
  storage: SourceStorage;
  logger: Logger;
}
