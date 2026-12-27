import { type WorkView } from '@anyko/contracts/works';

import { sharedCodeTexts } from '@/lib/api/errors';

import { connectionRevokedText } from './command-errors';

export type StepKey = 'files' | 'extraction' | 'review' | 'documents';

export const journeySteps: {
  key: StepKey;
  title: string;
  caption: string;
}[] = [
  { key: 'files', title: 'Файлы', caption: 'PDF, DOCX, фото' },
  { key: 'extraction', title: 'Извлечение', caption: 'Anyko читает файлы' },
  { key: 'review', title: 'Проверка', caption: 'Вы подтверждаете сведения' },
  { key: 'documents', title: 'Документы', caption: 'Готовый комплект DOCX' },
];

type Run = WorkView['runs'][number];

export type WorkStage =
  | { kind: 'empty' }
  | { kind: 'ready'; pending: number; first: boolean }
  | {
      kind: 'processing';
      run: Run;
      done: number;
      total: number;
      waiting?: boolean;
    }
  | { kind: 'failed'; run: Run }
  | { kind: 'review'; run: Run; fields: number; conflicts: number }
  | { kind: 'confirmed' }
  | { kind: 'generating' }
  | { kind: 'generated'; files: number; total: number };

const active = (run: Run) =>
  run.status === 'queued' || run.status === 'running';
const newest = (runs: Run[]) =>
  [...runs].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];

/** The single current situation of a work, used to tell the user what comes next. */
export function workStage(view: WorkView): WorkStage {
  if (!view.documents.length) return { kind: 'empty' };
  const analyses = view.runs.filter((run) => run.kind === 'analysis');
  const running = analyses.find(active);
  if (running)
    return {
      kind: 'processing',
      run: running,
      done: running.steps.filter(
        (step) => step.status !== 'queued' && step.status !== 'running',
      ).length,
      total: running.steps.length,
      waiting:
        running.status === 'queued' &&
        view.documents.some(
          ({ id, status }) =>
            running.documentIds?.includes(id) &&
            (status === 'queued' || status === 'running'),
        ),
    };
  if (view.runs.some((run) => run.kind === 'generation' && active(run)))
    return { kind: 'generating' };
  const last = newest(analyses);
  const pending = last?.documentIds?.length
    ? view.documents.filter(({ id }) => !last.documentIds?.includes(id)).length
    : (view.pendingUploadCount ??
      (last
        ? view.documents.filter((doc) => doc.createdAt > last.createdAt).length
        : view.documents.length));
  if (
    !last ||
    pending ||
    (last.inputRevision !== undefined &&
      last.inputRevision !== view.work.inputRevision)
  )
    return { kind: 'ready', pending, first: !last };
  const generation = view.generations.find(
    (item) =>
      item.revision === view.work.revision &&
      (item.status === 'succeeded' || item.status === 'partial'),
  );
  if (generation)
    return {
      kind: 'generated',
      files: generation.files.filter((file) => file.status === 'succeeded')
        .length,
      total: generation.files.length,
    };
  if (view.work.confirmedRevision === view.work.revision)
    return { kind: 'confirmed' };
  if (last.status === 'failed') return { kind: 'failed', run: last };
  return {
    kind: 'review',
    run: last,
    fields: new Set(view.facts.candidates.map((item) => item.field)).size,
    conflicts: view.facts.discrepancyFields.length,
  };
}

export function stepOf(stage: WorkStage): StepKey {
  switch (stage.kind) {
    case 'empty':
    case 'ready':
      return 'files';
    case 'processing':
    case 'failed':
      return 'extraction';
    case 'review':
      return 'review';
    case 'confirmed':
    case 'generating':
    case 'generated':
      return 'documents';
  }
}

export const runStatusLabels: Record<Run['status'], string> = {
  queued: 'В очереди',
  running: 'Выполняется',
  succeeded: 'Готово',
  partial: 'Готово частично',
  failed: 'Ошибка',
  cancelled: 'Отменено',
  stopped: 'Остановлено',
  waiting: 'Ожидает ответа',
};
export const stepStatusLabels: Record<Run['steps'][number]['status'], string> =
  {
    queued: 'Ожидает',
    running: 'Выполняется',
    succeeded: 'Готово',
    failed: 'Ошибка',
    skipped: 'Не требуется',
  };
export const stageLabels: Record<Run['steps'][number]['stage'], string> = {
  parsing: 'Распознавание текста',
  vision: 'Анализ изображений',
  extraction: 'Поиск сведений',
  reconciliation: 'Сопоставление документов',
  generation: 'Формирование DOCX',
};
const errors: Record<string, string> = {
  CONNECTION_REVOKED: connectionRevokedText,
  OCR_FAILED: 'Не удалось распознать текст файла.',
  PARSING_FAILED: 'Не удалось прочитать содержимое файла.',
  MODEL_CALL_FAILED: 'Модель не ответила. Проверьте подключение в настройках.',
  STRUCTURED_OUTPUT_SCHEMA_VALIDATION_FAILED:
    'Модель вернула ответ в неверном формате.',
  LLM_INVALID_RESPONSE: 'Модель вернула ответ в неверном формате.',
  LLM_EVIDENCE_NOT_FOUND: 'Цитаты модели не найдены в источнике.',
  LLM_COMPLETION_LIMIT:
    'Модель не завершила разбор файла. Достигнут лимит ответа.',
  LLM_STEP_LIMIT: 'Достигнут предел обращений к модели на шаге анализа.',
  LLM_READ_LIMIT: 'Чтение материалов не завершено. Достигнут предел чтений.',
  ANALYSIS_REVIEW_INCOMPLETE:
    'Итоговая сверка не завершена. Для части пустых полей не указана причина.',
  LLM_TIMEOUT: 'Модель не завершила разбор за отведённое время.',
  LLM_STREAM_IDLE:
    'Модель перестала передавать данные. Повторите обработку файла.',
  LLM_UNAVAILABLE: 'Провайдер модели недоступен.',
  FILLED_FIELD_REVIEW_FAILED: 'Не удалось проверить заполненные поля.',
  CHECKLIST_ANALYSIS_FAILED: 'Не удалось проверить комплектность исходников.',
  CHECKLIST_ANALYSIS_INCOMPLETE: 'Комплектность исходников проверена частично.',
  CONTEXT_RECONCILIATION_FAILED:
    'Не удалось сопоставить сведения между документами. Извлечённые из файлов сведения сохранены.',
  ATTEMPTS_EXHAUSTED: 'Все попытки исчерпаны.',
  DOCUMENT_DELETED: 'Файл удалён во время обработки.',
  DOCUMENT_GENERATION_FAILED: 'Не удалось сформировать документ.',
  GENERATION_INTERRUPTED: 'Формирование было прервано.',
  WORK_PROCESSING_FAILED: 'Обработка завершилась с ошибкой.',
  LLM_CONTEXT_TOO_SMALL: sharedCodeTexts.LLM_CONTEXT_TOO_SMALL,
};
export function errorText(code: string) {
  return errors[code] ?? `Этап завершился с ошибкой (${code}).`;
}
