import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

import type { AnalysisStepInput } from '#backend/modules/agents/index';
import type { FactPolicy } from '#backend/profiles/fact-policy';
import type { FieldDefinition } from '#backend/profiles/field-values';

import type { createAnalysisEvidenceBinder } from './analysis-evidence';

export function createReviewTools(
  input: AnalysisStepInput,
  options: {
    fields: readonly FieldDefinition[];
    available: readonly FieldDefinition[];
    factPolicy: FactPolicy;
    bindEvidence: ReturnType<
      typeof createAnalysisEvidenceBinder
    >['bindEvidence'];
  },
) {
  const { fields, available, factPolicy, bindEvidence } = options;
  const { analysisMissingFieldSchema, analysisDiscrepancySchema } = factPolicy;
  const { review } = input;

  const recordMissingFields = createTool({
    id: 'record-missing-fields',
    description:
      'Запиши причину по полям, которые всё ещё пусты: not_in_sources — сведений нет в источниках, unreadable_source — источник неразборчив, lawyer_required — поле заполняет юрист.',
    inputSchema: z.strictObject({
      fields: z
        .array(
          analysisMissingFieldSchema.extend({
            field: z.enum(fields.map(({ key }) => key)),
          }),
        )
        .min(1)
        .max(100),
    }),
    execute: async ({ fields }, { agent }) => {
      if (!review || !agent?.toolCallId)
        throw new Error('ANALYSIS_REVIEW_REQUIRED');
      await input.assertCurrent();
      const result = await review.recordReasons(agent.toolCallId, fields);
      await input.traceTool?.({
        input: JSON.stringify({ tool: 'record-missing-fields', fields }),
        output: JSON.stringify(result),
        status: result.includes('saved') ? 'succeeded' : 'failed',
      });
      return result;
    },
  });
  const reportDiscrepancy = createTool({
    id: 'report-discrepancy',
    description:
      'Отметить расхождение для юриста с полями, объяснением и двумя дословными цитатами.',
    inputSchema: analysisDiscrepancySchema,
    execute: async (discrepancy, { agent }) => {
      if (!agent?.toolCallId) throw new Error('MISSING_TOOL_CALL_ID');
      await input.assertCurrent();
      const { evidence } = await bindEvidence(discrepancy.evidence);
      if (
        !evidence ||
        new Set(
          evidence.map(({ documentId, imagePath, quote }) =>
            JSON.stringify([documentId, imagePath, quote]),
          ),
        ).size < 2
      )
        return 'quote_not_found';
      if (
        !discrepancy.fields.every((field) =>
          available.some(({ key }) => key === field),
        )
      )
        return 'field_not_allowed';
      const result = await input.reportDiscrepancy(agent.toolCallId, {
        ...discrepancy,
        evidence,
      });
      await input.traceTool?.({
        input: JSON.stringify({ tool: 'report-discrepancy', discrepancy }),
        output: JSON.stringify(result),
        status: 'succeeded',
      });
      return result;
    },
  });
  const closure = { complete: false };
  const finishReview = createTool({
    id: 'finish-review',
    description:
      'Заверши сверку после того, как у каждого пустого поля есть значение или сохранённая причина.',
    inputSchema: z.strictObject({}),
    execute: async () => {
      if (!review) throw new Error('ANALYSIS_REVIEW_REQUIRED');
      await input.assertCurrent();
      const fields = review.uncoveredFields();
      closure.complete = fields.length === 0;
      const result = closure.complete
        ? { status: 'complete' }
        : {
            status: 'incomplete',
            fields,
            guidance:
              'Сверка не закрыта. Для каждого указанного поля сохрани значение с цитатой или причину пропуска.',
          };
      await input.traceTool?.({
        input: JSON.stringify({ tool: 'finish-review' }),
        output: JSON.stringify(result),
        status: 'succeeded',
      });
      return result;
    },
  });

  return {
    recordMissingFields,
    reportDiscrepancy,
    finishReview,
    isComplete: () => closure.complete,
  };
}
