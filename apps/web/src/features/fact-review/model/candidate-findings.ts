import type { FieldValue } from '@anyko/contracts/catalog';
import { containsCreditorRegistryCandidate } from '@anyko/document-values/obligations';

import {
  normalizedReviewValue,
  type ReviewField,
  sameReviewValue,
} from './review';

type Candidate = ReviewField['candidates'][number];
export type Origin = NonNullable<Candidate['origin']>;
type CourtSources = NonNullable<Candidate['courtSources']>;
type CreditorSource = NonNullable<Candidate['creditorSource']>;

export type Findings = {
  origin: Origin;
  evidence: Candidate['evidence'];
  explanations: Set<string>;
  courtSources: Map<string, CourtSources>;
  creditorSources: Map<string, CreditorSource>;
};

export function candidateFindingGroups(
  field: ReviewField['field'],
  candidates: ReviewField['candidates'],
  comparable: FieldValue | undefined,
  isSelected: (candidate: ReviewField['candidates'][number]) => boolean,
) {
  const groups: (Findings & {
    value: FieldValue;
    included: boolean;
  })[] = [];

  for (const candidate of candidates) {
    const origin = candidate.origin ?? 'document';
    const value = normalizedReviewValue(field, candidate.value);
    const existing = groups.find(
      (group) => group.origin === origin && sameReviewValue(group.value, value),
    );
    const group = existing ?? {
      origin,
      value,
      included: false,
      evidence: [],
      explanations: new Set<string>(),
      courtSources: new Map<string, CourtSources>(),
      creditorSources: new Map<string, CreditorSource>(),
    };
    if (!existing) groups.push(group);
    group.included ||= candidate.creditorSource
      ? containsCreditorRegistryCandidate(comparable, value)
      : isSelected({ ...candidate, value });
    if (candidate.creditorSource)
      group.creditorSources.set(
        candidate.creditorSource.url,
        candidate.creditorSource,
      );
    group.evidence.push(...candidate.evidence);
    if (candidate.explanation) group.explanations.add(candidate.explanation);
    if (candidate.courtSources)
      group.courtSources.set(
        JSON.stringify([
          candidate.courtSources.contactUrl,
          candidate.courtSources.courtName,
        ]),
        candidate.courtSources,
      );
  }
  return groups;
}
