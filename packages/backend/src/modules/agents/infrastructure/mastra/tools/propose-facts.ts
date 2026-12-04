import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

import type {
  AnalysisStepInput,
  WorkFacts,
} from '#backend/modules/agents/index';
import type { FactPolicy, FactSourceText } from '#backend/profiles/fact-policy';
import type { FieldDefinition } from '#backend/profiles/field-values';

import {
  decodeModelFieldValue,
  modelCandidateSchema,
} from '../model/model-field-value';

import type { createAnalysisEvidenceBinder } from './analysis-evidence';
import {
  type createCourtLookupTool,
  reviewCourtCandidates,
} from './court-lookup-tool';

type Candidate = WorkFacts['candidates'][number];

export function createProposeFactsTool(
  input: AnalysisStepInput,
  options: {
    fields: readonly FieldDefinition[];
    factPolicy: FactPolicy;
    evidence: ReturnType<typeof createAnalysisEvidenceBinder>;
    court: ReturnType<typeof createCourtLookupTool>;
  },
) {
  const { fields, factPolicy, evidence, court } = options;
  const { bindEvidence, hasEvidence } = evidence;
  const { candidateSchema, automaticValue, requiresSourceTextForAbsence } =
    factPolicy;
  const { review } = input;

  return createTool({
    id: 'propose-facts',
    description:
      'Сохранить кандидатов текущего шага. evidence — массив объектов с documentId, imagePath (null для текста), quote (дословная копия фрагмента) и page, если физическая страница известна. explanation — null для document, для inference объясни вывод. В feedback проверь статус каждого кандидата и осталось ли поле пустым.',
    inputSchema: z.strictObject({
      candidates: z
        .array(modelCandidateSchema(fields, true, factPolicy))
        .min(1)
        .max(40),
    }),
    execute: async ({ candidates }, { agent }) => {
      if (!agent?.toolCallId) throw new Error('MISSING_TOOL_CALL_ID');
      await input.assertCurrent();
      const accepted: { candidate: Candidate; index: number }[] = [];
      const statuses = [];
      const rejectedEvidence: {
        index: number;
        fragment: Candidate['evidence'][number];
      }[] = [];
      for (const raw of candidates) {
        const { value, explanation, ...proposal } = raw;
        const checked = candidateSchema.safeParse({
          ...proposal,
          value: decodeModelFieldValue(value),
          ...(typeof explanation === 'string' && { explanation }),
        });
        if (!checked.success) {
          statuses.push('invalid_candidate');
          continue;
        }
        const directBusinessAbsence =
          checked.data.origin === 'document' &&
          Array.isArray(checked.data.value) &&
          checked.data.value.length === 0 &&
          requiresSourceTextForAbsence(checked.data.field);
        const sources = directBusinessAbsence
          ? new Map<string, FactSourceText>()
          : undefined;
        const { evidence, missing } = await bindEvidence(
          checked.data.evidence,
          sources,
        );
        if (!evidence) {
          rejectedEvidence.push({
            index: statuses.length + 1,
            fragment: missing,
          });
          statuses.push('quote_not_found');
          continue;
        }
        const candidate = { ...checked.data, evidence };
        if (
          sources &&
          automaticValue(candidate, { sources: [...sources.values()] }) === null
        ) {
          statuses.push('business_absence_not_supported');
          continue;
        }
        if (
          factPolicy.requiresCourtLookup?.(candidate.field) &&
          candidate.origin === 'inference'
        ) {
          const facts = (await input.currentFacts?.()) ?? input.facts;
          const verified = await reviewCourtCandidates(
            {
              factPolicy,
              facts,
              candidates: [
                ...input.candidates,
                ...accepted.map((entry) => entry.candidate),
              ],
            },
            court,
            [candidate],
            hasEvidence,
          );
          if (
            !verified.some(
              (item) =>
                item.field === candidate.field &&
                item.value === candidate.value,
            )
          ) {
            statuses.push('court_not_verified');
            continue;
          }
          accepted.push(
            ...verified.map((candidate) => ({
              candidate,
              index: statuses.length,
            })),
          );
        } else accepted.push({ candidate, index: statuses.length });
        statuses.push('saved');
      }
      const saved = await input.proposeFacts(
        agent.toolCallId,
        accepted,
        statuses,
        candidates.map(({ field }) => field),
      );
      const result = {
        ...saved,
        ...(review && { remainingFields: review.remainingFields() }),
        ...(rejectedEvidence.length && {
          rejectedEvidence,
          guidance:
            'Фрагмент не найден. Перечитай указанный источник. Цитата должна быть дословной копией фрагмента, включая знаки препинания.',
        }),
      };
      await input.traceTool?.({
        input: JSON.stringify({ tool: 'propose-facts', candidates }),
        output: JSON.stringify(result),
        status: 'succeeded',
      });
      return result;
    },
  });
}
