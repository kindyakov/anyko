export {
  createAccess,
  provisionLocalAccess,
  provisionProductionAccess,
} from './infrastructure/auth';
export {
  createWorkspaceActorNames,
  createWorkspaceActorScope,
  type WorkspaceActorScope,
} from './infrastructure/workspace-actor-scope';
export type { AccessSession } from './domain/scope';
export { scopeFor } from './domain/scope';
