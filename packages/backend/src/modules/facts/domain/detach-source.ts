import { obligationFields } from '@anyko/document-values/obligations';

import type { FactPolicy } from '../../../profiles/fact-policy';
import type {
  FieldDefinition,
  FieldRow,
  FieldValue,
} from '../../../profiles/fields';
import { canonicalScalar } from '../../../profiles/value-types';
import type { ObligationField } from '../obligation-schema';
import type { WorkFacts } from '../schemas';

import {
  balanceColumns,
  changeUsesSource,
  obligationCollectionUsesSource,
  remainingObligationCellEvidence,
} from './obligation-evidence';
import { sameFactValue, supportedFactParts } from './values';

function remainingBalances(
  collection: NonNullable<
    NonNullable<WorkFacts['obligations']>[ObligationField]
  >,
  value: FieldValue | undefined,
  documentId: string,
) {
  const affected = new Set(
    collection.history.flatMap(({ id, beforeEvidence, afterEvidence }) =>
      beforeEvidence?.documentId === documentId ||
      afterEvidence?.documentId === documentId
        ? [id]
        : [],
    ),
  );
  for (const row of collection.rows)
    if (row.balanceEvidence?.documentId === documentId) affected.add(row.id);
  if (!affected.size) return { value, collection };

  const cells = Array.isArray(value)
    ? value.map((row, index) => {
        const decision = collection.rows[index];
        if (
          !decision ||
          !affected.has(decision.id) ||
          (decision.balanceEvidence &&
            decision.balanceEvidence.documentId !== documentId)
        )
          return row;
        return Object.fromEntries(
          Object.entries(row).map(([key, cell]) => {
            const keepsProof = decision.cellEvidence?.[key]?.length;
            const manual =
              !decision.balanceEvidence && decision.manual.includes(key);
            return [
              key,
              balanceColumns.includes(key) && !keepsProof && !manual
                ? null
                : cell,
            ];
          }),
        );
      })
    : value;
  return {
    value: cells,
    collection: {
      rows: collection.rows.map((row) => {
        if (row.balanceEvidence?.documentId !== documentId) return row;
        const decision = {
          ...row,
          manual: row.manual.filter(
            (column) => !balanceColumns.includes(column),
          ),
          balanceEvidence: null,
        };
        delete decision.balanceQuote;
        return decision;
      }),
      history: collection.history.filter(({ id }) => !affected.has(id)),
    },
  };
}

function supportedRows(
  rows: FieldRow[],
  supports: (index: number, column: string) => boolean,
  keepObligation: boolean,
) {
  return rows.flatMap((row, index) => {
    const cells = Object.fromEntries(
      Object.entries(row).map(([column, cell]) => [
        column,
        supports(index, column) ? cell : null,
      ]),
    );
    if (keepObligation && row.creditorRef)
      cells.creditorRef =
        cells.name || cells.creditorLegalName ? row.creditorRef : null;
    if (!Object.values(cells).some((cell) => cell !== null)) return [];
    return [{ index, cells }];
  });
}

export function detachDraftSource(
  current: WorkFacts,
  documentId: string,
  fields: readonly FieldDefinition[],
  policy: FactPolicy,
): WorkFacts {
  const removed = (entry: { documentId: string }) =>
    entry.documentId === documentId;
  const definitions = new Map(fields.map((field) => [field.key, field]));
  const affected = new Set<string>();
  const withdrawnCandidates: WorkFacts['candidates'] = [];
  const dependentDecisions = new Set<string>();
  const candidates = current.candidates.flatMap((candidate) => {
    const evidence = candidate.evidence.filter((entry) => !removed(entry));
    if (evidence.length === candidate.evidence.length) return [candidate];
    affected.add(candidate.field);
    withdrawnCandidates.push(candidate);
    if (!evidence.length || candidate.origin === 'inference') return [];
    const definition = definitions.get(candidate.field);
    if (!definition) return [];
    const value = policy.valueWithRemainingEvidence?.(
      { ...candidate, evidence },
      definition,
    );
    return value == null ? [] : [{ ...candidate, value, evidence }];
  });
  const questions = current.questions?.filter((question) => {
    const key = obligationFields.find((key) => key === question.field);
    const collection = key && current.obligations?.[key];
    const hasPrevious =
      question.previousEvidence.some(removed) ||
      (Array.isArray(question.previous) &&
        collection &&
        obligationCollectionUsesSource(collection, documentId));
    const hasEvidence = question.evidence.some(removed);
    if (!collection) {
      const field = question.field;
      if (hasPrevious || (hasEvidence && question.resolved))
        affected.add(field);
      const saved = current.values[field] ?? null;
      const definition = definitions.get(field);
      const matchesAppliedProposal =
        hasEvidence &&
        question.resolved &&
        question.resolution !== 'keep' &&
        typeof question.proposed === 'string' &&
        typeof saved === 'string' &&
        (canonicalScalar(definition, question.proposed) ??
          question.proposed) === (canonicalScalar(definition, saved) ?? saved);
      if (
        (hasPrevious && sameFactValue(saved, question.previous)) ||
        matchesAppliedProposal
      )
        dependentDecisions.add(field);
    }
    // Даже при доступном предложении пояснение может пересказывать прежнее основание.
    return !hasPrevious && !hasEvidence;
  });
  const supportedCandidates = candidates.flatMap((candidate) => {
    if (!affected.has(candidate.field) || candidate.origin === 'inference')
      return [];
    const definition = definitions.get(candidate.field);
    if (!definition) return [];
    const value = policy.valueWithRemainingEvidence?.(candidate, definition);
    return value == null ? [] : [{ ...candidate, value }];
  });
  const values = { ...current.values };
  const obligations = { ...current.obligations };
  const changed = new Set<string>();
  const needsReview = new Set(current.needsReview);
  for (const field of affected) {
    const saved = values[field];
    if (saved == null || field === 'submittedAttachments') continue;
    const definition = definitions.get(field);
    if (
      typeof saved === 'string' &&
      definition &&
      current.manual.includes(field) &&
      !dependentDecisions.has(field) &&
      !supportedFactParts(
        policy,
        definition,
        saved,
        withdrawnCandidates,
        true,
      ).has('value')
    )
      continue;
    const supported = definition
      ? supportedFactParts(policy, definition, saved, supportedCandidates, true)
      : new Set<string>();
    const tracked = obligationFields.find((key) => key === field);
    if (Array.isArray(saved) && saved.length) {
      const collection = tracked && obligations[tracked];
      const withdrawn =
        collection && definition
          ? supportedFactParts(
              policy,
              definition,
              saved,
              withdrawnCandidates,
              true,
            )
          : undefined;
      const remaining = supportedRows(
        saved,
        (index, column) => {
          const part = String(index) + ':' + column;
          const row = collection && collection.rows[index];
          return (
            supported.has(part) ||
            Boolean(
              row?.cellEvidence?.[column]?.length ||
              (row?.balanceEvidence && balanceColumns.includes(column)) ||
              (row?.manual.includes(column) && !withdrawn?.has(part)),
            )
          );
        },
        tracked !== undefined,
      );
      values[field] = remaining.length
        ? remaining.map(({ cells }) => cells)
        : null;
      if (tracked && collection)
        obligations[tracked] = {
          rows: remaining.flatMap(({ index }) => collection.rows[index] ?? []),
          // История строк не содержит полного набора оснований каждого изменения.
          history: [],
        };
    } else {
      values[field] = supported.has(Array.isArray(saved) ? 'absence' : 'value')
        ? saved
        : null;
    }
    const value = values[field] ?? null;
    if (!sameFactValue(saved, value)) changed.add(field);
    if (value === null) needsReview.add(field);
  }

  for (const field of obligationFields) {
    const collection = obligations[field];
    if (!collection) continue;
    const exact = remainingObligationCellEvidence(
      collection,
      values[field],
      documentId,
    );
    const { value, collection: remaining } = remainingBalances(
      exact.collection,
      exact.value,
      documentId,
    );
    if (!sameFactValue(values[field] ?? null, value ?? null))
      changed.add(field);
    if (value !== undefined) values[field] = value;
    obligations[field] = {
      ...remaining,
      history: remaining.history.filter(
        (change) => !changeUsesSource(change, documentId),
      ),
    };
  }

  const attachments = values.submittedAttachments;
  if (
    Array.isArray(attachments) &&
    attachments.some((row) => row.documentId === documentId)
  ) {
    const remaining = attachments.filter(
      (row) => row.documentId !== documentId,
    );
    values.submittedAttachments = remaining.length ? remaining : null;
    changed.add('submittedAttachments');
  }
  return {
    ...current,
    values,
    candidates,
    ...(questions && { questions }),
    ...(current.obligations && { obligations }),
    confirmed: current.confirmed.filter((field) => !changed.has(field)),
    manual: current.manual.filter(
      (field) => !changed.has(field) || values[field] !== null,
    ),
    needsReview: [...needsReview],
  };
}
