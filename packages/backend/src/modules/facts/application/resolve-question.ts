import { obligationFields } from '@anyko/document-values/obligations';

import type { FactsStore } from '..';
import { AppError } from '../../../platform/errors';
import {
  type FieldDefinition,
  packageValuesSchema,
} from '../../../profiles/fields';
import { trackedObligationFields } from '../domain/obligation-draft';
import { editFacts } from '../domain/values';
import type { DraftHistoryRef, DraftRevisionOrigin } from '../revisions';

import { saveDraftRevision } from './draft-history';

export const resolveQuestion =
  (store: FactsStore) =>
  async (
    ref: DraftHistoryRef,
    origin: DraftRevisionOrigin,
    { questionId, action }: { questionId: string; action: 'keep' | 'apply' },
    fields: readonly FieldDefinition[],
  ) => {
    const current = await store.get(ref.workspaceId, ref.workId);
    const questions = current.questions ?? [];
    const question = questions.find(
      ({ id, resolved }) => id === questionId && !resolved,
    );
    if (!question) return false;
    const { field, rowId, column } = question;
    const tracked = trackedObligationFields(fields).some(
      (key) => key === field,
    );
    let next = current;
    if (action === 'apply') {
      if (tracked || typeof question.proposed !== 'string')
        throw new AppError('INVALID_WORK_INPUT', 'invalid');
      const parsed = packageValuesSchema(fields, {
        strictFields: true,
      }).safeParse({
        [field]: question.proposed,
      });
      if (!parsed.success) throw new AppError('INVALID_WORK_INPUT', 'invalid');
      next = editFacts(current, parsed.data, fields);
    } else if (rowId && column) {
      const key = obligationFields.find((entry) => entry === field);
      const collection = key && current.obligations?.[key];
      if (key && collection) {
        next = {
          ...current,
          obligations: {
            ...current.obligations,
            [key]: {
              ...collection,
              rows: collection.rows.map((row) =>
                row.id === rowId
                  ? { ...row, manual: [...new Set([...row.manual, column])] }
                  : row,
              ),
            },
          },
        };
      }
    }
    await saveDraftRevision(
      store,
      ref,
      current,
      {
        ...next,
        manual: tracked ? next.manual : [...new Set([...next.manual, field])],
        questions: questions.map((entry) =>
          entry.id === questionId
            ? { ...entry, resolved: true, resolution: action }
            : entry,
        ),
      },
      origin,
    );
    return true;
  };
