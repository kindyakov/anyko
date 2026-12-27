import { obligationFields } from '@anyko/document-values/obligations';

import type { WorkFacts } from '../schemas';

export function draftSourceFields(facts: WorkFacts, documentId: string) {
  const hasSource = ({ documentId: id }: { documentId: string }) =>
    id === documentId;
  const fields = new Set(
    facts.candidates
      .filter(({ evidence }) => evidence.some(hasSource))
      .map(({ field }) => field),
  );
  for (const { field, evidence, previousEvidence } of facts.questions ?? [])
    if (evidence.some(hasSource) || previousEvidence.some(hasSource))
      fields.add(field);
  const attachments = facts.values.submittedAttachments;
  if (
    Array.isArray(attachments) &&
    attachments.some((row) => row.documentId === documentId)
  )
    fields.add('submittedAttachments');
  for (const field of obligationFields) {
    const collection = facts.obligations?.[field];
    if (
      collection?.rows.some(
        ({ balanceEvidence, cellEvidence }) =>
          balanceEvidence?.documentId === documentId ||
          Object.values(cellEvidence ?? {}).some((entries) =>
            entries.some((entry) => entry.documentId === documentId),
          ),
      ) ||
      collection?.history.some(
        ({ beforeEvidence, afterEvidence }) =>
          beforeEvidence?.documentId === documentId ||
          afterEvidence?.documentId === documentId,
      )
    )
      fields.add(field);
  }
  return fields;
}

export function draftUsesSource(facts: WorkFacts, documentId: string) {
  return draftSourceFields(facts, documentId).size > 0;
}
