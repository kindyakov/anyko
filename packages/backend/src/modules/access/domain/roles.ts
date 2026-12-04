import { type Right, rightCatalog } from '#backend/platform/scope/index';

// Owner получает все права, member — права за вычетом действий владельца.
const ownerOnlyRights: readonly Right[] = [
  'works.delete',
  'documents.deleteLinked',
  'connections.manage',
  'members.invite',
];

export function rightsForRole(role: string): readonly Right[] {
  if (role === 'owner') return rightCatalog;
  if (role === 'member')
    return rightCatalog.filter((right) => !ownerOnlyRights.includes(right));
  return [];
}
