import { bflFactPolicy } from '#backend/profiles/bfl/fact-policy';

import type {
  AcceptedRunCandidates,
  AcceptRunCandidatesInput,
  FactsStore,
} from '..';
import { candidateIdentity } from '../domain/candidates';
import { createFactRules } from '../domain/values';

import { projectRunFacts } from './project-run-facts';

// Вызывается внутри транзакции после ограждения попытки запуска сценарием.
export const acceptRunCandidates =
  ({ store }: { store: Pick<FactsStore, 'get' | 'save' | 'policy'> }) =>
  async (input: AcceptRunCandidatesInput): Promise<AcceptedRunCandidates> => {
    const { workspaceId, workId, fields } = input;
    const factPolicy =
      input.factPolicy ??
      (await store.policy?.(workspaceId, workId)) ??
      bflFactPolicy;
    const existing = await store.get(workspaceId, workId, factPolicy);
    const { markSelectedCandidates, findFactDiscrepancies } =
      createFactRules(factPolicy);
    const { next, extractionAccepted, contextAccepted, extraction, context } =
      projectRunFacts(existing, { ...input, factPolicy });
    await store.save(workspaceId, workId, next, factPolicy);
    const proposalOutcomes: AcceptedRunCandidates['proposalOutcomes'] = [];
    const applied = new Set<string>();
    for (const [stage, proposals, rejected] of [
      ['extraction', extraction, !extractionAccepted],
      ['reconciliation', context ?? [], !contextAccepted],
    ] as const) {
      const before = markSelectedCandidates({
        ...existing,
        candidates: proposals,
      });
      const after = markSelectedCandidates({ ...next, candidates: proposals });
      for (const [
        index,
        { selected: included, ...candidate },
      ] of after.entries()) {
        const key = candidateIdentity(candidate);
        const status = rejected
          ? 'rejected'
          : !included
            ? 'review'
            : before[index]?.selected
              ? 'retained'
              : candidate.origin === 'inference' || applied.has(key)
                ? 'matched'
                : 'applied';
        proposalOutcomes.push({ stage, candidate, status });
        if (status === 'applied') applied.add(key);
      }
    }
    return {
      contextAccepted,
      proposalOutcomes,
      missingFields: fields.filter((field) => next.values[field] === null),
      discrepancyFields: findFactDiscrepancies(next).filter((field) =>
        fields.includes(field),
      ),
    };
  };
