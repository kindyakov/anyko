import type { WorkFacts } from '../schemas';

export function draftUsesSource(facts: WorkFacts, documentId: string) {
  const hasSource = ({ documentId: id }: { documentId: string }) =>
    id === documentId;
  if (facts.candidates.some(({ evidence }) => evidence.some(hasSource)))
    return true;
  if (
    facts.questions?.some(
      ({ evidence, previousEvidence }) =>
        evidence.some(hasSource) || previousEvidence.some(hasSource),
    )
  )
    return true;
  const attachments = facts.values.submittedAttachments;
  if (
    Array.isArray(attachments) &&
    attachments.some((row) => row.documentId === documentId)
  )
    return true;
  return Object.values(facts.obligations ?? {}).some(
    (collection) =>
      collection?.rows.some(
        ({ balanceEvidence }) => balanceEvidence?.documentId === documentId,
      ) ||
      collection?.history.some(
        ({ beforeEvidence, afterEvidence }) =>
          beforeEvidence?.documentId === documentId ||
          afterEvidence?.documentId === documentId,
      ),
  );
}
