import { isAppError } from '../../../platform/errors';
import { literalScanQuote } from '../../../platform/source-quote';
import type { AgentDraftTarget } from '../../../profiles/agent-draft-target';
import { validateDiscrepancyProposal } from '../../../profiles/analysis-discrepancy';
import {
  type FieldDefinition,
  type FieldValue,
  packageValuesSchema,
  type ValueDefinition,
} from '../../../profiles/fields';
import {
  type ScanRequisite,
  scanRequisiteSchema,
} from '../../../profiles/scan-reading';
import { canonicalScalar, typedEvidence } from '../../../profiles/value-types';
import {
  type AgentDraftChange,
  agentDraftOperationSchema,
  type AgentEvidenceRef,
} from '../agent-draft-input';
import type { ObligationField } from '../obligation-schema';
import type { DraftQuestion } from '../questions';
import type { WorkFacts } from '../schemas';

import { draftAgentObligations } from './agent-draft-obligations';
import { candidateIdentity, combineCandidates } from './candidates';
import {
  trackedObligationFields,
  withObligationRows,
} from './obligation-draft';
import { obligationFieldEvidence } from './obligation-evidence';
import { excludedObligationRows } from './obligation-exclusions';
import { sameFactValue } from './values';

type Evidence = WorkFacts['candidates'][number]['evidence'][number];

type VerifyEvidence = (
  reference: AgentEvidenceRef,
  requisite?: ScanRequisite,
) => Promise<Evidence | { missingRepeat: Evidence } | null>;
type Rule = {
  field: string;
  columns?: readonly string[] | undefined;
  repeatRead: boolean;
};
interface EditContext {
  fields: readonly FieldDefinition[];
  readableFields: readonly FieldDefinition[];
  target?: AgentDraftTarget | undefined;
  userText?: string | undefined;
  rules: readonly Rule[];
  actorId: string;
  runId: string;
  revision: number;
  reviewMaterialChanges?: boolean;
  newId(): string;
  verifyEvidence: VerifyEvidence;
}

function isCellChange(
  change: AgentDraftChange,
): change is Extract<AgentDraftChange, { rowId: string }> {
  return 'rowId' in change && 'value' in change;
}

function targetMatches(target: AgentDraftTarget, change: AgentDraftChange) {
  const row = 'rowId' in change ? change : undefined;
  return (
    target.field === change.field &&
    target.rowId === row?.rowId &&
    (target.column === undefined || target.column === row?.column)
  );
}

function normalizedValue(definition: ValueDefinition, value: string) {
  const canonical = canonicalScalar(definition, value);
  if (!canonical?.trim()) return undefined;
  if (definition.valueType === 'inn' || definition.valueType === 'snils')
    return typedEvidence(definition)?.(value, value) ? canonical : undefined;
  return canonical;
}

function userSupplied(
  context: EditContext,
  item: AgentDraftChange,
  definition: ValueDefinition,
) {
  if (!context.userText || !('value' in item)) return false;
  if (item.value === null) return Boolean(context.target);
  if (typeof item.value !== 'string') return false;
  const typed = typedEvidence(definition);
  if (typed) return typed(item.value, context.userText);
  return context.userText.includes(item.value);
}

const questionReason = {
  EVIDENCE_REQUIRED: 'Для изменения не найдено допустимое основание.',
  SCAN_REPEAT_REQUIRED: 'Реквизит нужно повторно прочитать по оригиналу скана.',
};

function addQuestion(
  facts: WorkFacts,
  field: string,
  explanation: string,
  evidence: Evidence[],
  context: EditContext,
  details: Pick<
    DraftQuestion,
    'rowId' | 'column' | 'proposed' | 'proposalRejection'
  > = {},
) {
  if (
    facts.questions?.some(
      (question) =>
        !question.resolved &&
        question.field === field &&
        question.rowId === details.rowId &&
        question.column === details.column &&
        question.explanation === explanation,
    )
  )
    return facts;
  const obligation =
    field === 'debts' || field === 'businessDebts'
      ? facts.obligations?.[field]
      : undefined;
  const rowIndex =
    obligation?.rows.findIndex(({ id }) => id === details.rowId) ?? -1;
  const values = facts.values[field];
  const previous = details.column
    ? ((Array.isArray(values)
        ? values[rowIndex]?.[details.column]
        : undefined) ?? null)
    : (values ?? null);
  const previousEvidence = facts.candidates
    .filter(
      (candidate) =>
        candidate.field === field && sameFactValue(candidate.value, previous),
    )
    .flatMap((candidate) => candidate.evidence);
  return {
    ...facts,
    questions: [
      ...(facts.questions ?? []),
      {
        id: context.newId(),
        runId: context.runId,
        field,
        explanation,
        evidence,
        previous,
        previousEvidence: [
          ...previousEvidence,
          ...obligationFieldEvidence(facts, field),
        ],
        ...details,
      },
    ],
  };
}

function validateCellValue(value: string | null, field: ValueDefinition) {
  return value === null ? null : normalizedValue(field, value);
}

function validateWholeValue(
  values: FieldValue,
  definition: FieldDefinition,
): FieldValue | undefined {
  if (
    !packageValuesSchema([definition]).safeParse({ [definition.key]: values })
      .success
  )
    return undefined;
  if (typeof values === 'string') return normalizedValue(definition, values);
  if (
    values?.some((row) =>
      definition.columns.some((column) => {
        const value = row[column.key];
        return (
          typeof value === 'string' &&
          normalizedValue(column, value) === undefined
        );
      }),
    )
  )
    return undefined;
  return values;
}

export async function applyAgentDraftOperation(
  facts: WorkFacts,
  raw: unknown,
  context: EditContext,
) {
  const operation = agentDraftOperationSchema.safeParse(raw);
  if (!operation.success) return { errorCode: 'INVALID_FORMAT' } as const;
  const base = withObligationRows(facts, context.readableFields);
  let next = facts;
  const values = { ...facts.values };
  const tracked = new Set<string>(trackedObligationFields(context.fields));
  const obligations = draftAgentObligations(base, context);
  const changed = new Set<string>();
  const candidates: WorkFacts['candidates'] = [];
  const refreshed = new Set<string>();
  let proposalRejection: DraftQuestion['proposalRejection'];
  for (const item of operation.data.changes) {
    const { field } = item;
    const isQuestion = 'question' in item;
    const isCell = isCellChange(item);
    const rowId = 'rowId' in item ? item.rowId : undefined;
    const columnKey = 'column' in item ? item.column : undefined;
    const address = {
      ...(rowId && !rowId.startsWith('new:') && { rowId }),
      ...(columnKey && { column: columnKey }),
    };
    const definition = (
      isQuestion ? context.readableFields : context.fields
    ).find(({ key }) => key === field);
    if (!definition || (context.target && !targetMatches(context.target, item)))
      return { errorCode: 'ADDRESS_NOT_ALLOWED', field } as const;
    const column = isCell
      ? definition.columns.find(({ key }) => key === item.column)
      : undefined;
    if (isCell && (!column || !tracked.has(field)))
      return { errorCode: 'ADDRESS_NOT_ALLOWED', field } as const;
    if (!isCell && !isQuestion && tracked.has(field))
      return { errorCode: 'ROW_ADDRESS_REQUIRED', field } as const;
    const rowField = field as ObligationField;
    if (
      isQuestion &&
      rowId &&
      (!base.obligations?.[rowField]?.rows.some(({ id }) => id === rowId) ||
        (columnKey && !definition.columns.some(({ key }) => key === columnKey)))
    )
      return { errorCode: 'ADDRESS_NOT_ALLOWED', field } as const;
    const isNew = isCell && item.rowId.startsWith('new:');
    const previousRow =
      isCell &&
      base.obligations?.[rowField]?.rows.find(({ id }) => id === item.rowId);
    if (isCell && !isNew && !previousRow) {
      if (
        context.reviewMaterialChanges &&
        excludedObligationRows(base, rowField).some(
          ({ id }) => id === item.rowId,
        )
      )
        return {
          errorCode: 'OBLIGATION_EXCLUDED',
          field,
          rowId: item.rowId,
        } as const;
      return { errorCode: 'ROW_NOT_FOUND', field } as const;
    }
    if (isCell && !isNew && context.userText && !context.target)
      return { errorCode: 'ROW_ADDRESS_REQUIRED', field } as const;
    if (
      !isQuestion &&
      !context.target?.allowProtected &&
      (base.manual.includes(field) ||
        base.confirmed.includes(field) ||
        (isCell && previousRow && previousRow.manual.includes(item.column)))
    )
      return { errorCode: 'PROTECTED_DECISION', field } as const;

    const value = isQuestion
      ? null
      : isCell
        ? validateCellValue(item.value, column ?? definition)
        : validateWholeValue(item.value, definition);
    if (value === undefined)
      return { errorCode: 'INVALID_FORMAT', field } as const;

    const requiresRepeat = context.rules.some(
      (rule) =>
        rule.field === field &&
        rule.repeatRead &&
        (!rule.columns ||
          (columnKey !== undefined && rule.columns.includes(columnKey))),
    );
    const requisite = requiresRepeat
      ? scanRequisiteSchema.safeParse(columnKey ?? field).data
      : undefined;
    const verified = await Promise.all(
      item.evidence.map((ref) => context.verifyEvidence(ref, requisite)),
    );
    const questionEvidence = verified.flatMap((proof) =>
      proof ? ['missingRepeat' in proof ? proof.missingRepeat : proof] : [],
    );
    const evidence = verified.filter(
      (proof): proof is Evidence =>
        proof !== null && !('missingRepeat' in proof),
    );
    if (isQuestion) {
      const affected = [...new Set([field, ...item.relatedFields])];
      if (
        affected.some(
          (key) =>
            !context.readableFields.some(
              ({ key: available }) => key === available,
            ),
        ) ||
        ((context.target || rowId) && affected.length > 1)
      )
        return { errorCode: 'ADDRESS_NOT_ALLOWED', field } as const;
      const proposal = validateDiscrepancyProposal(
        item.proposed,
        affected.length === 1 ? definition : undefined,
        evidence,
      );
      if (proposal.proposalRejection)
        proposalRejection = proposal.proposalRejection;
      for (const key of affected) {
        next = addQuestion(
          next,
          key,
          item.question,
          questionEvidence,
          context,
          {
            ...address,
            ...proposal,
          },
        );
        changed.add(key);
      }
      continue;
    }
    const explicit = userSupplied(context, item, column ?? definition);
    const missing = verified.some((proof) => proof && 'missingRepeat' in proof)
      ? 'SCAN_REPEAT_REQUIRED'
      : 'EVIDENCE_REQUIRED';
    const scanProofs = evidence.filter(({ scanCheck }) => scanCheck);
    const supportsValue = typedEvidence({
      ...(column ?? definition),
      evidence: undefined,
    });
    if (
      (item.evidence.length > 0 && verified.length !== evidence.length) ||
      (!evidence.length && !explicit) ||
      (typeof value === 'string' &&
        scanProofs.length > 0 &&
        !scanProofs.some(({ quote }) =>
          supportsValue
            ? supportsValue(value, quote)
            : literalScanQuote(quote, value),
        ))
    ) {
      return {
        errorCode: missing,
        field,
        facts: addQuestion(
          facts,
          field,
          questionReason[missing],
          questionEvidence,
          context,
          address,
        ),
      } as const;
    }
    if (isCell) {
      if (Array.isArray(value))
        return { errorCode: 'INVALID_FORMAT', field } as const;
      const cellEvidence = verified.flatMap((proof, index) => {
        if (!proof || 'missingRepeat' in proof) return [];
        const independent = item.evidence[index]?.independent;
        return [{ ...proof, ...(independent && { independent }) }];
      });
      if (!obligations.write(rowField, { ...item, value }, cellEvidence))
        continue;
    } else {
      const candidate =
        value !== null && evidence.length
          ? { field, value, evidence, origin: 'document' as const }
          : undefined;
      const addEvidence =
        candidate &&
        !next.candidates.some(
          (previous) =>
            candidateIdentity(previous) === candidateIdentity(candidate),
        );
      if (sameFactValue(values[field] ?? null, value) && !addEvidence) continue;
      values[field] = value;
      if (addEvidence) {
        candidates.push(candidate);
        if (context.reviewMaterialChanges && definition.kind === 'text')
          refreshed.add(field);
      }
    }
    changed.add(field);
  }
  if (context.reviewMaterialChanges) {
    const conflict = obligations.conflictingNewRow();
    if (conflict) return conflict;
  }
  next = { ...next, values };
  try {
    next = obligations.finish(next);
  } catch (error) {
    if (!isAppError(error)) throw error;
    return { errorCode: 'INVALID_FORMAT' } as const;
  }
  if (changed.size === 0) return { facts, changed: [] } as const;
  if (next.candidates.length + candidates.length > 500)
    return { errorCode: 'EVIDENCE_LIMIT' } as const;
  const createdRows = obligations.createdRows();
  return {
    facts: {
      ...next,
      candidates: combineCandidates(next.candidates, candidates),
      ...(next.needsReview &&
        refreshed.size && {
          needsReview: next.needsReview.filter(
            (field) => !refreshed.has(field),
          ),
        }),
    },
    changed: [...changed],
    ...(createdRows && { createdRows }),
    ...(proposalRejection && { proposalRejection }),
  };
}
