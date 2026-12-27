import { isAppError } from '../../../platform/errors';
import type { AgentDraftTarget } from '../../../profiles/agent-draft-target';
import {
  type AnalysisDiscrepancy,
  validateDiscrepancyProposal,
} from '../../../profiles/analysis-discrepancy';
import {
  type FieldDefinition,
  type FieldValue,
  packageValuesSchema,
  type ValueDefinition,
} from '../../../profiles/fields';
import { canonicalScalar, typedEvidence } from '../../../profiles/value-types';
import {
  type AgentDraftChange,
  agentDraftOperationSchema,
  type AgentEvidenceRef,
} from '../agent-draft-input';
import {
  balanceEvidenceKey,
  type ObligationEdit,
  type ObligationEdits,
  type ObligationField,
} from '../obligation-schema';
import type { WorkFacts } from '../schemas';

import { candidateIdentity, combineCandidates } from './candidates';
import {
  editObligations,
  trackedObligationFields,
  withObligationRows,
} from './obligation-draft';
import { sameFactValue } from './values';

type Evidence = WorkFacts['candidates'][number]['evidence'][number];

type VerifyEvidence = (
  reference: AgentEvidenceRef,
  repeat: boolean,
) => Promise<Evidence | 'SCAN_REPEAT_REQUIRED' | null>;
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
  newId(): string;
  verifyEvidence: VerifyEvidence;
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
  proposal: Pick<AnalysisDiscrepancy, 'proposed' | 'proposalRejection'> = {},
) {
  if (
    facts.questions?.some(
      (question) =>
        !question.resolved &&
        question.field === field &&
        question.explanation === explanation,
    )
  )
    return facts;
  const previous = facts.values[field] ?? null;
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
        previousEvidence,
        ...proposal,
      },
    ],
  };
}

function copyRows(facts: WorkFacts, field: ObligationField): ObligationEdit[] {
  const values = facts.values[field];
  return (
    facts.obligations?.[field]?.rows.map(({ id }, index) => ({
      id,
      cells: Array.isArray(values) ? { ...values[index] } : {},
    })) ?? []
  );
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
  const edits: ObligationEdits = {};
  const nextRowIds = new Map<string, string>();
  const rowProofs = new Map<
    string,
    { field: ObligationField; row: ObligationEdit; evidence: Evidence[] }
  >();
  const quotes = new Map<string, string>();
  const changed = new Set<string>();
  const candidates: WorkFacts['candidates'] = [];
  let proposalRejection: AnalysisDiscrepancy['proposalRejection'];
  for (const item of operation.data.changes) {
    const { field } = item;
    const isCell = 'rowId' in item;
    const isQuestion = 'question' in item;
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
    const isNew = isCell && item.rowId.startsWith('new:');
    const previousRow =
      isCell &&
      base.obligations?.[rowField]?.rows.find(({ id }) => id === item.rowId);
    if (isCell && !isNew && !previousRow)
      return { errorCode: 'ROW_NOT_FOUND', field } as const;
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

    const repeat = context.rules.some(
      (rule) =>
        rule.field === field &&
        rule.repeatRead &&
        (!rule.columns || (isCell && rule.columns.includes(item.column))),
    );
    const verified = await Promise.all(
      item.evidence.map((ref) => context.verifyEvidence(ref, repeat)),
    );
    const evidence = verified.filter(
      (proof): proof is Evidence =>
        proof !== null && proof !== 'SCAN_REPEAT_REQUIRED',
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
        (context.target && affected.length > 1)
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
          evidence,
          context,
          proposal,
        );
        changed.add(key);
      }
      continue;
    }
    const explicit = userSupplied(context, item, column ?? definition);
    const missing =
      repeat && verified.includes('SCAN_REPEAT_REQUIRED')
        ? 'SCAN_REPEAT_REQUIRED'
        : 'EVIDENCE_REQUIRED';
    if (
      (item.evidence.length > 0 && verified.length !== evidence.length) ||
      (!evidence.length && !explicit)
    ) {
      return {
        errorCode: missing,
        field,
        facts: addQuestion(
          facts,
          field,
          questionReason[missing],
          evidence,
          context,
        ),
      } as const;
    }
    if (isCell) {
      if (Array.isArray(value))
        return { errorCode: 'INVALID_FORMAT', field } as const;
      const rows = edits[rowField] ?? copyRows(base, rowField);
      edits[rowField] = rows;
      const newRowKey = field + '/' + item.rowId;
      let id = nextRowIds.get(newRowKey) ?? item.rowId;
      if (isNew && !nextRowIds.has(newRowKey)) {
        id = context.newId();
        nextRowIds.set(newRowKey, id);
      }
      const existing = rows.find((row) => row.id === id);
      const row: ObligationEdit = existing ?? { id, cells: {} };
      if (!existing) rows.push(row);
      if ((row.cells[item.column] ?? null) === value && !evidence.length)
        continue;
      row.cells[item.column] = value;
      const rowProof = rowProofs.get(id) ?? {
        field: rowField,
        row,
        evidence: [],
      };
      rowProof.evidence.push(...evidence);
      rowProofs.set(id, rowProof);
      if (item.column === 'amount' || item.column === 'amountDate') {
        const proof = evidence[0];
        row.balanceEvidence = proof?.fragment
          ? {
              documentId: proof.documentId,
              revision: proof.fragment.revision,
              fragmentId: proof.fragment.id,
            }
          : null;
        if (row.balanceEvidence && proof)
          quotes.set(balanceEvidenceKey(row.balanceEvidence), proof.quote);
      }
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
      if (addEvidence) candidates.push(candidate);
    }
    changed.add(field);
  }
  next = { ...next, values };
  if (Object.keys(edits).length) {
    try {
      next = editObligations(next, edits, context.readableFields, {
        authorKind: 'agent',
        actorId: context.actorId,
        revision: context.revision,
        quotes,
      });
    } catch (error) {
      if (!isAppError(error)) throw error;
      return { errorCode: 'INVALID_FORMAT' } as const;
    }
  }
  for (const { field, row, evidence } of rowProofs.values()) {
    if (evidence.length)
      candidates.push({
        field,
        value: [row.cells],
        evidence: evidence.slice(0, 12),
        origin: 'document',
      });
  }
  if (changed.size === 0) return { facts, changed: [] } as const;
  if (next.candidates.length + candidates.length > 500)
    return { errorCode: 'EVIDENCE_LIMIT' } as const;
  return {
    facts: {
      ...next,
      candidates: combineCandidates(next.candidates, candidates),
    },
    changed: [...changed],
    ...(nextRowIds.size && { createdRows: Object.fromEntries(nextRowIds) }),
    ...(proposalRejection && { proposalRejection }),
  };
}
