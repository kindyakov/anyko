import type { FactPolicy } from '../../../profiles/fact-policy';
import type { FieldDefinition, FieldKey } from '../../../profiles/fields';
import type { AgentDraftReview, DraftQuestion } from '../questions';
import type { WorkFacts } from '../schemas';

import { obligationFieldEvidence } from './obligation-evidence';
import {
  type FactEvidence,
  markSelectedCandidates,
  sameFactValue,
} from './values';

export function priorQuestionValue(
  current: WorkFacts,
  fields: readonly FieldDefinition[],
  policy: FactPolicy | undefined,
) {
  const sources = markSelectedCandidates(current, fields, policy).filter(
    ({ selected }) => selected,
  );
  const byField = new Map<FieldKey, FactEvidence[]>();
  for (const { field, evidence } of sources) {
    const saved = byField.get(field);
    if (saved) saved.push(...evidence);
    else byField.set(field, [...evidence]);
  }
  return (field: FieldKey) => ({
    previous: current.values[field] ?? null,
    previousEvidence: [
      ...(byField.get(field) ?? []),
      ...obligationFieldEvidence(current, field),
    ],
  });
}

export function discrepanciesForDraft(
  { runId, discrepancies }: AgentDraftReview,
  fields: readonly FieldDefinition[],
  newId: () => string,
  prior: ReturnType<typeof priorQuestionValue>,
): DraftQuestion[] {
  const keys = new Set(fields.map(({ key }) => key));
  return discrepancies.flatMap(({ fields: reported, proposed, ...details }) =>
    reported
      .filter((field) => keys.has(field))
      .map((field) => ({
        id: newId(),
        field,
        runId,
        ...prior(field),
        ...details,
        ...(reported.length === 1 && proposed !== undefined && { proposed }),
      })),
  );
}

export function mergeDraftQuestions(
  saved: readonly DraftQuestion[] | undefined,
  reported: readonly DraftQuestion[],
) {
  const questions = [...(saved ?? [])];
  for (const question of reported) {
    if (
      !questions.some(
        (prior) =>
          prior.field === question.field &&
          prior.explanation === question.explanation &&
          prior.proposalRejection === question.proposalRejection &&
          sameFactValue(prior.proposed ?? null, question.proposed ?? null) &&
          JSON.stringify(prior.evidence) === JSON.stringify(question.evidence),
      )
    )
      questions.push(question);
  }
  return questions;
}
