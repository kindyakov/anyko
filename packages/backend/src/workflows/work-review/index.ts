import type { AuditModule } from '../../modules/audit';
import type { ReadTemplateRequirements } from '../../modules/templates';
import type { PostalCodeLookup } from '../../modules/works';
import type { WorkDependencies } from '../work-dependencies';

import { confirmFacts } from './confirm-facts';
import { resolveDraftQuestion } from './draft-questions';
import {
  type DraftReviewAccess,
  readRevisions,
  restoreRevision,
} from './draft-revisions';
import { editChecklistLink } from './edit-checklist';
import { editValues, restoreField } from './edit-values';
import { lookupPostalCode } from './lookup-postal-code';
import {
  comparePackage,
  type PackageComparisonDeps,
} from './package-comparison';
import { upgradePackage } from './upgrade-package';

type WorkReviewDeps = Pick<
  WorkDependencies,
  | 'resolvePackage'
  | 'uow'
  | 'works'
  | 'facts'
  | 'processing'
  | 'locks'
  | 'agents'
  | 'documents'
>;

// Процесс «проверка сведений»: юрист правит и подтверждает сведения работы.
export function createWorkReview(
  deps: WorkReviewDeps &
    DraftReviewAccess &
    PackageComparisonDeps & {
      postalCodeLookup: PostalCodeLookup;
      audit: AuditModule;
      templateRequirements: ReadTemplateRequirements;
    },
) {
  return {
    editValues: editValues(deps),
    restoreField: restoreField(deps),
    confirmFacts: confirmFacts(deps),
    revisions: readRevisions(deps),
    comparePackage: comparePackage(deps),
    upgradePackage: upgradePackage(deps),
    restoreRevision: restoreRevision(deps),
    resolveQuestion: resolveDraftQuestion(deps),
    editChecklistLink: editChecklistLink(deps),
    lookupPostalCode: lookupPostalCode(deps),
  };
}
export type WorkReview = ReturnType<typeof createWorkReview>;
