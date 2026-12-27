import type {
  confirmWork,
  listDraftRevisions,
  resolveDraftQuestion,
  restoreDraftRevision,
} from '@anyko/contracts/works';

import { describeApiError, sharedCodeTexts } from '@/lib/api/errors';

const commonCodes = {
  FORBIDDEN: sharedCodeTexts.FORBIDDEN,
  NOT_FOUND: 'Работа, редакция или вопрос больше недоступны.',
  CLEANUP_PENDING: 'История откроется после завершения очистки исходников.',
};

const historyCodes = {
  ...commonCodes,
  INVALID_WORK_INPUT: 'Не удалось открыть выбранную страницу истории.',
} satisfies Record<(typeof listDraftRevisions.errors)[number], string>;

type DraftActionCode = (
  | typeof confirmWork.errors
  | typeof restoreDraftRevision.errors
  | typeof resolveDraftQuestion.errors
)[number];

const actionCodes = {
  ...commonCodes,
  REVISION_CONFLICT:
    'Черновик изменился. Проверьте текущие значения и повторите действие.',
  WORK_BUSY: 'Дождитесь завершения обработки работы.',
  INVALID_WORK_INPUT:
    'Это решение нельзя применить к полю. Проверьте значение вручную.',
} satisfies Record<DraftActionCode, string>;

export function draftActionError(
  error: unknown,
  mode: 'action' | 'history' = 'action',
) {
  return describeApiError(error, {
    codes: mode === 'history' ? historyCodes : actionCodes,
  });
}
