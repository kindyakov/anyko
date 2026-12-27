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
    DraftReviewAccess & {
      postalCodeLookup: PostalCodeLookup;
      templateRequirements: ReadTemplateRequirements;
    },
) {
  return {
    editValues: editValues(deps),
    restoreField: restoreField(deps),
    confirmFacts: confirmFacts(deps),
    revisions: readRevisions(deps),
    restoreRevision: restoreRevision(deps),
    resolveQuestion: resolveDraftQuestion(deps),
    editChecklistLink: editChecklistLink(deps),
    lookupPostalCode: lookupPostalCode(deps),
  };
}
export type WorkReview = ReturnType<typeof createWorkReview>;
