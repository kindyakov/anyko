import { LlmError } from '@anyko/llm';

import type {
  DocumentAgents,
  FieldDefinition,
  WorkFacts,
} from '../../modules/agents';
import type { WorkAttempt } from '../../modules/processing';
import type { AnalysisPlan } from '../../profiles/analysis-plan';
import type { FactPolicy } from '../../profiles/fact-policy';
import type { WorkDependencies } from '../work-dependencies';
import { callModel } from '../work-execution/model-call';

type Review = NonNullable<DocumentAgents['reviewFilledFields']>;
type ReviewInput = Parameters<Review>[0];
const resultPublicationReserveMs = 15_000;

export async function runFilledFieldReview(input: {
  deps: Pick<WorkDependencies, 'agents' | 'logger' | 'newId'>;
  run: WorkAttempt['run'];
  plan: AnalysisPlan;
  instructions?: string | undefined;
  fields: readonly FieldDefinition[];
  facts: WorkFacts;
  factPolicy: FactPolicy;
  documents: ReviewInput['documents'];
  history: ReturnType<
    WorkDependencies['agents']['internal']['history']['record']
  >;
  assertCurrent: ReviewInput['assertCurrent'];
  readSource: ReviewInput['readSource'];
  signal: AbortSignal;
  deadline: number;
  readConnection(): ReturnType<
    WorkDependencies['connections']['internal']['connection']
  >;
}) {
  const { deps, run, instructions, facts, signal } = input;
  const review = deps.agents.model.reviewFilledFields;
  if (!review || !instructions) return undefined;
  const automatic = new Set(input.plan.steps.flatMap(({ fields }) => fields));
  const protectedFields = new Set([...facts.manual, ...facts.confirmed]);
  const sourceIds = new Set(input.documents.map(({ id }) => id));
  const affected = run.automaticUpload
    ? new Set(
        facts.candidates
          .filter(({ evidence }) =>
            evidence.some(({ documentId }) => sourceIds.has(documentId)),
          )
          .map(({ field }) => field),
      )
    : undefined;
  const fields = input.fields.filter(
    ({ key }) =>
      automatic.has(key) &&
      (!affected || affected.has(key)) &&
      !protectedFields.has(key) &&
      facts.values[key] != null,
  );
  if (!fields.length) return undefined;

  const interaction = {
    stage: 'filled-field-review' as const,
    interactionId: deps.newId(),
  };
  const remainingMs = input.deadline - Date.now() - resultPublicationReserveMs;
  if (remainingMs <= 0) {
    return {
      interaction,
      errorCode: 'LLM_TIMEOUT',
      cause: new LlmError('LLM_TIMEOUT'),
    };
  }
  const timeLimit = AbortSignal.timeout(remainingMs);
  const reviewSignal = AbortSignal.any([signal, timeLimit]);
  try {
    await input.assertCurrent();
    const config = await input.readConnection();
    const result = await callModel({
      logger: deps.logger,
      callId: interaction.interactionId,
      runId: run.id,
      correlationId: run.correlationId,
      stage: interaction.stage,
      provider: config.connection.id,
      model: config.extractionModel,
      execute: () =>
        review({
          instructions,
          fields,
          facts,
          factPolicy: input.factPolicy,
          // Existing candidates are available through the read-only field tool.
          candidates: [],
          documents: input.documents,
          observe: input.history.observe({
            ...interaction,
            provider: config.connection.id,
            model: config.extractionModel,
          }),
          trace: {
            correlationId: run.correlationId,
            jobId: run.id,
            stage: interaction.stage,
          },
          connection: config.connection,
          modelId: config.extractionModel,
          enableReasoning: config.extractionEnableReasoning,
          signal: reviewSignal,
          assertCurrent: input.assertCurrent,
          readSource: input.readSource,
        }),
    });
    const checked = result.checks.filter(
      ({ status }) => status !== 'unverified',
    );
    const labels = new Map(fields.map(({ key, label }) => [key, label]));
    const filenames = new Map(
      input.documents.map(({ id, filename }) => [id, filename]),
    );
    return {
      interaction,
      usage: result.usage,
      output: JSON.stringify({
        total: fields.length,
        checked: checked.length,
        findings: checked
          .filter(({ status }) => status === 'mismatch')
          .map(({ field, explanation, evidence }) => {
            const value = facts.values[field];
            const display =
              typeof value === 'string' ? value : JSON.stringify(value ?? null);
            return {
              field,
              label: labels.get(field),
              reviewedValue:
                display.length > 800 ? display.slice(0, 800) + '…' : display,
              explanation,
              evidence: evidence?.map((entry) => ({
                ...entry,
                filename: filenames.get(entry.documentId),
              })),
            };
          }),
        unverified: result.checks
          .filter(({ status }) => status === 'unverified')
          .map(({ field }) => ({ field, label: labels.get(field) })),
      }),
    };
  } catch (error) {
    signal.throwIfAborted();
    await input.readConnection();
    return {
      interaction,
      errorCode: timeLimit.aborted
        ? 'LLM_TIMEOUT'
        : error instanceof LlmError
          ? error.code
          : 'FILLED_FIELD_REVIEW_FAILED',
      cause: error,
    };
  }
}
