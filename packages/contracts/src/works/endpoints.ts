import { z } from 'zod';

import {
  endpoint,
  eventStream,
  fileDownload,
  json,
  multipart,
  pageQuery,
  workspaceParams,
} from '../common';
import {
  deletingStatusSchema,
  documentResponseSchema,
  documentResultSchema,
  uploadFileSchema,
} from '../documents';

import { agentHistoryPage, agentHistoryRunPage } from './agent-history';
import { workChatMessage, workChatTimeline } from './chat';
import {
  draftRevisionHistorySchema,
  draftRevisionPageSize,
} from './draft-revisions';
import {
  comparePackageQuery,
  packageComparisonSchema,
} from './package-comparison';
import {
  createdWorkResponseSchema,
  createWorkSchema,
  defaultWorkPageSize,
  editChecklistLinkSchema,
  editWorkSchema,
  queuedGenerationSchema,
  revisionSchema,
  workChecklistResponseSchema,
  workDeletionResponseSchema,
  workDocumentSelectionSchema,
  workListStatusSchema,
  workPageSizeSchema,
  workResponseSchema,
  worksResponseSchema,
} from './schemas';

const uuid = z.uuid();
const workParams = workspaceParams.extend({ workId: uuid });
const workDocumentParams = workParams.extend({ documentId: uuid });
const ocrRevisionQuery = z.object({
  revision: z.coerce
    .number<string | number>()
    .int()
    .positive()
    .max(2147483647)
    .optional(),
});

export const listWorks = endpoint({
  summary: 'Возвращает страницу работ рабочей области',
  method: 'GET',
  path: '/workspaces/:workspaceId/works',
  params: workspaceParams,
  query: pageQuery(workPageSizeSchema, defaultWorkPageSize, {
    q: z.string().trim().max(200).optional(),
    status: workListStatusSchema.optional(),
  }),
  response: json(worksResponseSchema),
  status: 200,
  errors: ['FORBIDDEN', 'NOT_FOUND', 'INVALID_WORK_INPUT'],
  invalid: 'INVALID_WORK_INPUT',
});

export const createWork = endpoint({
  summary: 'Создаёт работу по шаблону и добавляет выбранные источники',
  method: 'POST',
  path: '/workspaces/:workspaceId/works',
  params: workspaceParams,
  body: json(createWorkSchema),
  response: json(createdWorkResponseSchema),
  status: 201,
  errors: [
    'FORBIDDEN',
    'NOT_FOUND',
    'INVALID_WORK_INPUT',
    'NOT_READY',
    'INVALID_IDEMPOTENCY_KEY',
    'IDEMPOTENCY_CONFLICT',
    'IDEMPOTENCY_IN_PROGRESS',
  ],
  invalid: 'INVALID_WORK_INPUT',
  idempotency: 'key',
});

export const editWorkTitle = endpoint({
  summary: 'Изменяет название работы',
  method: 'PATCH',
  path: '/workspaces/:workspaceId/works/:workId',
  params: workParams,
  body: json(z.strictObject({ title: z.string().trim().min(1).max(200) })),
  response: json(z.object({ status: z.literal('updated') })),
  status: 200,
  errors: ['FORBIDDEN', 'NOT_FOUND', 'INVALID_WORK_INPUT'],
  invalid: 'INVALID_WORK_INPUT',
  idempotency: 'natural',
});

export const deleteWork = endpoint({
  summary: 'Принимает запрос на удаление работы',
  method: 'DELETE',
  path: '/workspaces/:workspaceId/works/:workId',
  params: workParams,
  response: json(workDeletionResponseSchema),
  status: 202,
  errors: ['FORBIDDEN', 'NOT_FOUND'],
  invalid: 'NOT_FOUND',
  idempotency: 'natural',
});

export const getWorkDeletion = endpoint({
  summary: 'Возвращает состояние удаления работы',
  method: 'GET',
  path: '/workspaces/:workspaceId/works/:workId/deletion',
  params: workParams,
  response: json(workDeletionResponseSchema),
  status: 200,
  errors: ['FORBIDDEN', 'NOT_FOUND'],
  invalid: 'NOT_FOUND',
});

export const getWork = endpoint({
  summary:
    'Возвращает данные работы, расхождения в сведениях, отметки выбранных кандидатов и доступность команд',
  method: 'GET',
  path: '/workspaces/:workspaceId/works/:workId',
  params: workParams,
  response: json(workResponseSchema),
  status: 200,
  errors: ['FORBIDDEN', 'NOT_FOUND', 'INVALID_WORK_INPUT'],
  invalid: 'INVALID_WORK_INPUT',
});

export const streamWorkEvents = endpoint({
  summary: 'Передаёт события работы и потоковые фрагменты чата',
  method: 'GET',
  path: '/workspaces/:workspaceId/works/:workId/events',
  params: workParams,
  query: z.object({
    after: z
      .string()
      .regex(/^\d{1,20}(?:\|\d{1,20}-\d{1,20})?$/u)
      .optional(),
  }),
  headers: z.object({
    'last-event-id': z
      .string()
      .regex(/^\d{1,20}(?:\|\d{1,20}-\d{1,20})?$/u)
      .optional(),
  }),
  response: eventStream(),
  status: 200,
  errors: ['FORBIDDEN', 'NOT_FOUND', 'INVALID_WORK_INPUT', 'STREAM_LIMIT'],
  invalid: 'INVALID_WORK_INPUT',
});

export const streamWorkspaceEvents = endpoint({
  summary: 'Передаёт уведомления списков работ и распознаваний рабочей области',
  method: 'GET',
  path: '/workspaces/:workspaceId/events',
  params: workspaceParams,
  response: eventStream(),
  status: 200,
  errors: ['FORBIDDEN', 'INVALID_WORK_INPUT', 'STREAM_LIMIT'],
  invalid: 'INVALID_WORK_INPUT',
});

export const listWorkAnalysisRuns = endpoint({
  summary: 'Возвращает страницу запусков автоматического анализа работы',
  method: 'GET',
  path: '/workspaces/:workspaceId/works/:workId/runs',
  params: workParams,
  query: pageQuery(z.number().int().min(1).max(20), 10, {}),
  response: json(agentHistoryRunPage),
  status: 200,
  errors: ['FORBIDDEN', 'NOT_FOUND', 'CLEANUP_PENDING', 'INVALID_WORK_INPUT'],
  invalid: 'INVALID_WORK_INPUT',
});

export const getWorkAgentHistory = endpoint({
  summary:
    'Возвращает историю вызовов модели и решений по запуску агента работы',
  method: 'GET',
  path: '/workspaces/:workspaceId/works/:workId/runs/:runId/agent-history',
  params: workParams.extend({ runId: uuid }),
  query: pageQuery(z.number().int().min(1).max(10), 5, {}),
  response: json(agentHistoryPage),
  status: 200,
  errors: ['FORBIDDEN', 'NOT_FOUND', 'CLEANUP_PENDING', 'INVALID_WORK_INPUT'],
  invalid: 'INVALID_WORK_INPUT',
});

export const stopWorkAgentRun = endpoint({
  summary: 'Останавливает поручение и отзывает право активной попытки',
  method: 'POST',
  path: '/workspaces/:workspaceId/works/:workId/runs/:runId/stop',
  params: workParams.extend({ runId: uuid }),
  response: json(z.object({ runId: uuid, status: z.literal('stopped') })),
  status: 200,
  errors: [
    'FORBIDDEN',
    'NOT_FOUND',
    'REVISION_CONFLICT',
    'INVALID_WORK_INPUT',
    'INVALID_IDEMPOTENCY_KEY',
    'IDEMPOTENCY_CONFLICT',
    'IDEMPOTENCY_IN_PROGRESS',
  ],
  invalid: 'INVALID_WORK_INPUT',
  idempotency: 'key',
});

export const resumeWorkAgentRun = endpoint({
  summary: 'Возвращает остановленное поручение или ответ юриста в очередь',
  method: 'POST',
  path: '/workspaces/:workspaceId/works/:workId/runs/:runId/resume',
  params: workParams.extend({ runId: uuid }),
  body: json(
    z.strictObject({
      revision: z.number().int().nonnegative(),
      answer: z.string().trim().min(1).max(4000).optional(),
    }),
  ),
  response: json(z.object({ runId: uuid, status: z.literal('queued') })),
  status: 202,
  errors: [
    'FORBIDDEN',
    'NOT_FOUND',
    'REVISION_CONFLICT',
    'INVALID_WORK_INPUT',
    'CLEANUP_PENDING',
    'WORK_BUSY',
    'LLM_NOT_CONFIGURED',
    'CONNECTION_REVOKED',
    'INVALID_IDEMPOTENCY_KEY',
    'IDEMPOTENCY_CONFLICT',
    'IDEMPOTENCY_IN_PROGRESS',
  ],
  invalid: 'INVALID_WORK_INPUT',
  idempotency: 'key',
});

export const listWorkChatMessages = endpoint({
  summary: 'Возвращает сообщения и автоматические запуски агента работы',
  method: 'GET',
  path: '/workspaces/:workspaceId/works/:workId/messages',
  params: workParams,
  query: pageQuery(z.number().int().min(1).max(30), 15, {}),
  response: json(workChatTimeline),
  status: 200,
  errors: ['FORBIDDEN', 'NOT_FOUND', 'CLEANUP_PENDING', 'INVALID_WORK_INPUT'],
  invalid: 'INVALID_WORK_INPUT',
});

export const createWorkChatMessage = endpoint({
  summary: 'Ставит сообщение в очередь или уточняет указанное поручение агента',
  method: 'POST',
  path: '/workspaces/:workspaceId/works/:workId/messages',
  params: workParams,
  body: json(workChatMessage),
  response: json(z.object({ status: z.literal('queued'), runId: uuid })),
  status: 202,
  errors: [
    'FORBIDDEN',
    'NOT_FOUND',
    'CLEANUP_PENDING',
    'REVISION_CONFLICT',
    'INVALID_WORK_INPUT',
    'LLM_NOT_CONFIGURED',
    'CONNECTION_REVOKED',
    'WORK_BUSY',
    'INVALID_IDEMPOTENCY_KEY',
    'IDEMPOTENCY_CONFLICT',
    'IDEMPOTENCY_IN_PROGRESS',
  ],
  invalid: 'INVALID_WORK_INPUT',
  idempotency: 'key',
});

export const uploadWorkDocument = endpoint({
  summary: 'Добавляет исходный документ к работе и запускает распознавание',
  method: 'POST',
  path: '/workspaces/:workspaceId/works/:workId/documents',
  params: workParams,
  body: multipart({ file: uploadFileSchema }),
  response: json(documentResponseSchema),
  status: 202,
  errors: [
    'FORBIDDEN',
    'NOT_FOUND',
    'REVISION_CONFLICT',
    'CLEANUP_PENDING',
    'INVALID_WORK_INPUT',
    'INVALID_DOCUMENT',
    'UNSUPPORTED_DOCUMENT_FORMAT',
    'INVALID_IDEMPOTENCY_KEY',
    'IDEMPOTENCY_CONFLICT',
    'IDEMPOTENCY_IN_PROGRESS',
  ],
  invalid: 'INVALID_WORK_INPUT',
  idempotency: 'key',
});

export const attachWorkDocuments = endpoint({
  summary: 'Добавляет выбранные исходные документы из каталога в работу',
  method: 'POST',
  path: '/workspaces/:workspaceId/works/:workId/attach',
  params: workParams,
  body: json(z.strictObject({ documentIds: workDocumentSelectionSchema })),
  response: json(z.object({ status: z.literal('attached') })),
  status: 200,
  errors: [
    'FORBIDDEN',
    'NOT_FOUND',
    'REVISION_CONFLICT',
    'INVALID_WORK_INPUT',
    'NOT_READY',
    'WORK_BUSY',
    'CLEANUP_PENDING',
  ],
  invalid: 'INVALID_WORK_INPUT',
  idempotency: 'natural',
});

// Исходный документ работы: документ должен принадлежать этой работе, иначе NOT_FOUND.
export const getWorkDocumentSource = endpoint({
  summary: 'Скачивает исходный документ работы',
  method: 'GET',
  path: '/workspaces/:workspaceId/works/:workId/documents/:documentId/source',
  params: workDocumentParams,
  response: fileDownload(),
  status: 200,
  errors: [
    'FORBIDDEN',
    'NOT_FOUND',
    'INVALID_WORK_INPUT',
    'UNSUPPORTED_DOCUMENT_FORMAT',
  ],
  invalid: 'INVALID_WORK_INPUT',
});

// Результат распознавания исходного документа работы: та же схема, что у распознавания вне работы.
// Ссылки на изображения ведут на изображения этой работы (getWorkDocumentImage).
export const getWorkDocumentResult = endpoint({
  summary: 'Возвращает результат распознавания исходного документа работы',
  method: 'GET',
  path: '/workspaces/:workspaceId/works/:workId/documents/:documentId/result',
  params: workDocumentParams,
  query: ocrRevisionQuery,
  response: json(documentResultSchema),
  status: 200,
  errors: ['FORBIDDEN', 'NOT_FOUND', 'INVALID_WORK_INPUT', 'NOT_READY'],
  invalid: 'INVALID_WORK_INPUT',
});

export const getWorkDocumentImage = endpoint({
  summary: 'Скачивает изображение из результата распознавания документа работы',
  method: 'GET',
  path: '/workspaces/:workspaceId/works/:workId/documents/:documentId/images/:index',
  params: workDocumentParams.extend({ index: z.string() }),
  query: ocrRevisionQuery,
  response: fileDownload(),
  status: 200,
  errors: ['FORBIDDEN', 'NOT_FOUND', 'INVALID_WORK_INPUT', 'NOT_READY'],
  invalid: 'INVALID_WORK_INPUT',
});

export const analyzeWork = endpoint({
  summary:
    'Принимает поручение по выбранным материалам или по изменениям состава работы',
  method: 'POST',
  path: '/workspaces/:workspaceId/works/:workId/analyze',
  params: workParams,
  body: json(
    z
      .union([
        z.strictObject({ documentIds: workDocumentSelectionSchema }),
        z.strictObject({ intent: z.literal('include-new') }),
      ])
      .optional(),
  ),
  response: json(z.object({ status: z.literal('queued'), runId: z.uuid() })),
  status: 202,
  errors: [
    'FORBIDDEN',
    'NOT_FOUND',
    'CLEANUP_PENDING',
    'INVALID_WORK_INPUT',
    'LLM_NOT_CONFIGURED',
    'CONNECTION_REVOKED',
    'WORK_BUSY',
    'INVALID_IDEMPOTENCY_KEY',
    'IDEMPOTENCY_CONFLICT',
    'IDEMPOTENCY_IN_PROGRESS',
  ],
  invalid: 'INVALID_WORK_INPUT',
  idempotency: 'key',
});

export const getWorkDocumentDeletionImpact = endpoint({
  summary: 'Показывает последствия снятия связи исходника с работой',
  method: 'GET',
  path: '/workspaces/:workspaceId/works/:workId/documents/:documentId/deletion-impact',
  params: workDocumentParams,
  response: json(
    z.object({
      revision: revisionSchema.shape.revision,
      preservesDraft: z.boolean(),
      affectedFields: z.array(z.string()),
    }),
  ),
  status: 200,
  errors: ['FORBIDDEN', 'NOT_FOUND', 'INVALID_WORK_INPUT'],
  invalid: 'INVALID_WORK_INPUT',
});

export const removeWorkDocument = endpoint({
  summary: 'Убирает связь исходного документа с работой',
  method: 'DELETE',
  path: '/workspaces/:workspaceId/works/:workId/documents/:documentId',
  params: workDocumentParams,
  query: z.strictObject({
    revision: z.coerce
      .number<string | number>()
      .pipe(revisionSchema.shape.revision)
      .optional(),
  }),
  response: json(deletingStatusSchema),
  status: 202,
  errors: ['FORBIDDEN', 'NOT_FOUND', 'REVISION_CONFLICT', 'INVALID_WORK_INPUT'],
  invalid: 'INVALID_WORK_INPUT',
  // Повтор после принятого удаления даёт NOT_FOUND для того же документа.
  idempotency: 'natural',
});

export const editWorkDocumentRecognition = endpoint({
  summary: 'Обновляет закреплённую версию распознавания исходника работы',
  method: 'PATCH',
  path: '/workspaces/:workspaceId/works/:workId/documents/:documentId',
  params: workDocumentParams,
  body: json(
    z.strictObject({
      ocrRevision: z.number().int().positive().max(2147483647),
    }),
  ),
  response: json(z.object({ status: z.literal('updated') })),
  status: 200,
  errors: [
    'FORBIDDEN',
    'NOT_FOUND',
    'REVISION_CONFLICT',
    'CLEANUP_PENDING',
    'NOT_READY',
    'WORK_BUSY',
    'INVALID_WORK_INPUT',
  ],
  invalid: 'INVALID_WORK_INPUT',
  idempotency: 'natural',
});

export const getWorkChecklist = endpoint({
  summary:
    'Возвращает необязательные отметки со ссылками на доступные страницы и фрагменты',
  method: 'GET',
  path: '/workspaces/:workspaceId/works/:workId/checklist-items',
  params: workParams,
  response: json(workChecklistResponseSchema),
  status: 200,
  errors: ['FORBIDDEN', 'NOT_FOUND', 'INVALID_WORK_INPUT'],
  invalid: 'INVALID_WORK_INPUT',
});

export const editWorkChecklistLink = endpoint({
  summary:
    'Подтверждает или снимает сопоставление пункта чек-листа с файлом работы',
  method: 'PUT',
  path: '/workspaces/:workspaceId/works/:workId/checklist-items/:requirementId/documents/:documentId',
  params: workDocumentParams.extend({
    requirementId: z.string().regex(/^[a-z][a-z0-9-]{0,79}$/),
  }),
  body: json(editChecklistLinkSchema),
  response: json(z.object({ status: z.literal('updated') })),
  status: 200,
  errors: [
    'FORBIDDEN',
    'NOT_FOUND',
    'CLEANUP_PENDING',
    'REVISION_CONFLICT',
    'INVALID_WORK_INPUT',
  ],
  invalid: 'INVALID_WORK_INPUT',
  idempotency: 'natural',
});

export const editWork = endpoint({
  summary: 'Сохраняет правки полей работы или восстанавливает поле из истории',
  method: 'PATCH',
  path: '/workspaces/:workspaceId/works/:workId/fields',
  params: workParams,
  body: json(editWorkSchema),
  response: json(workResponseSchema),
  status: 200,
  errors: [
    'FORBIDDEN',
    'NOT_FOUND',
    'CLEANUP_PENDING',
    'REVISION_CONFLICT',
    'INVALID_WORK_INPUT',
  ],
  invalid: 'INVALID_WORK_INPUT',
  // Правка с ревизией: повтор со старой ревизией даёт REVISION_CONFLICT, без изменения данных.
  idempotency: 'natural',
});

export const getWorkPostalCode = endpoint({
  summary: 'Ищет почтовый индекс по сохранённому адресу работы',
  method: 'GET',
  path: '/workspaces/:workspaceId/works/:workId/postal-code',
  params: workParams,
  query: z.object({
    revision: z.coerce.number<string | number>().int().min(0).max(2147483647),
  }),
  response: json(
    z.union([
      z.object({
        status: z.literal('found'),
        postalCode: z.string().regex(/^\d{6}$/u),
      }),
      z.object({
        status: z.enum([
          'notFound',
          'unavailable',
          'unconfigured',
          'missingAddress',
          'addressChanged',
        ]),
      }),
    ]),
  ),
  status: 200,
  errors: ['FORBIDDEN', 'NOT_FOUND', 'INVALID_WORK_INPUT'],
  invalid: 'INVALID_WORK_INPUT',
});

export const confirmWork = endpoint({
  summary:
    'Принимает редакцию пилотного черновика или подтверждает сведения прежнего пакета',
  method: 'POST',
  path: '/workspaces/:workspaceId/works/:workId/confirm',
  params: workParams,
  body: json(revisionSchema),
  response: json(workResponseSchema),
  status: 200,
  errors: [
    'FORBIDDEN',
    'NOT_FOUND',
    'CLEANUP_PENDING',
    'REVISION_CONFLICT',
    'WORK_BUSY',
    'INVALID_WORK_INPUT',
  ],
  invalid: 'INVALID_WORK_INPUT',
  // Подтверждение с ревизией: повтор после подтверждения не меняет подтверждённые сведения.
  idempotency: 'natural',
});

export const getWorkPackageComparison = endpoint({
  summary: 'Сравнивает текущую и выбранную версии пакета работы',
  method: 'GET',
  path: '/workspaces/:workspaceId/works/:workId/package-comparison',
  params: workParams,
  query: comparePackageQuery,
  response: json(packageComparisonSchema),
  status: 200,
  errors: ['FORBIDDEN', 'NOT_FOUND', 'CLEANUP_PENDING', 'INVALID_WORK_INPUT'],
  invalid: 'INVALID_WORK_INPUT',
});

export const upgradeWorkPackage = endpoint({
  summary: 'Применяет подтверждённое сравнение версий пакета к той же работе',
  method: 'POST',
  path: '/workspaces/:workspaceId/works/:workId/upgrade',
  params: workParams,
  body: json(
    revisionSchema.extend({
      targetVersion: comparePackageQuery.shape.targetVersion,
      comparison: packageComparisonSchema.shape.comparison,
    }),
  ),
  response: json(z.strictObject({ status: z.literal('updated') })),
  status: 200,
  errors: [
    'FORBIDDEN',
    'NOT_FOUND',
    'CLEANUP_PENDING',
    'REVISION_CONFLICT',
    'WORK_BUSY',
    'INVALID_WORK_INPUT',
  ],
  invalid: 'INVALID_WORK_INPUT',
  idempotency: 'natural',
});

export const listDraftRevisions = endpoint({
  summary: 'Показывает изменения черновика и историю редакций',
  method: 'GET',
  path: '/workspaces/:workspaceId/works/:workId/draft-revisions',
  params: workParams,
  query: pageQuery(z.number().int().min(1).max(100), draftRevisionPageSize, {}),
  response: json(draftRevisionHistorySchema),
  status: 200,
  errors: ['FORBIDDEN', 'NOT_FOUND', 'CLEANUP_PENDING', 'INVALID_WORK_INPUT'],
  invalid: 'INVALID_WORK_INPUT',
});

export const restoreDraftRevision = endpoint({
  summary: 'Восстанавливает прежнее состояние черновика новой редакцией',
  method: 'POST',
  path: '/workspaces/:workspaceId/works/:workId/draft-revisions/:draftRevisionId/restore',
  params: workParams.extend({
    draftRevisionId: z.coerce
      .number<string | number>()
      .int()
      .min(0)
      .max(2147483647),
  }),
  body: json(revisionSchema),
  response: json(z.strictObject({ status: z.literal('updated') })),
  status: 200,
  errors: [
    'FORBIDDEN',
    'NOT_FOUND',
    'CLEANUP_PENDING',
    'REVISION_CONFLICT',
    'WORK_BUSY',
    'INVALID_WORK_INPUT',
  ],
  invalid: 'INVALID_WORK_INPUT',
  idempotency: 'natural',
});

export const resolveDraftQuestion = endpoint({
  summary:
    'Закрывает вопрос, сохраняя текущее или применяя предложенное значение',
  method: 'POST',
  path: '/workspaces/:workspaceId/works/:workId/draft-questions/:questionId/resolve',
  params: workParams.extend({ questionId: z.uuid() }),
  body: json(revisionSchema.extend({ action: z.enum(['keep', 'apply']) })),
  response: json(z.strictObject({ status: z.literal('updated') })),
  status: 200,
  errors: [
    'FORBIDDEN',
    'NOT_FOUND',
    'CLEANUP_PENDING',
    'REVISION_CONFLICT',
    'INVALID_WORK_INPUT',
  ],
  invalid: 'INVALID_WORK_INPUT',
  idempotency: 'natural',
});

export const generateWork = endpoint({
  summary: 'Запускает формирование выходных документов работы',
  method: 'POST',
  path: '/workspaces/:workspaceId/works/:workId/generate',
  params: workParams,
  body: json(revisionSchema.extend({ referenceDate: z.iso.date().optional() })),
  response: json(queuedGenerationSchema),
  status: 202,
  errors: [
    'FORBIDDEN',
    'NOT_FOUND',
    'CLEANUP_PENDING',
    'REVISION_CONFLICT',
    'FILLING_DATE_CHANGED',
    'WORK_BUSY',
    'NOT_READY',
    'INVALID_WORK_INPUT',
    'INVALID_IDEMPOTENCY_KEY',
    'IDEMPOTENCY_CONFLICT',
    'IDEMPOTENCY_IN_PROGRESS',
  ],
  invalid: 'INVALID_WORK_INPUT',
  idempotency: 'key',
});

export const downloadGeneratedFile = endpoint({
  summary: 'Скачивает сформированный файл работы',
  method: 'GET',
  path: '/workspaces/:workspaceId/works/:workId/generations/:generationId/files/:fileId',
  params: workParams.extend({ generationId: uuid, fileId: uuid }),
  response: fileDownload(),
  status: 200,
  errors: [
    'FORBIDDEN',
    'NOT_FOUND',
    'CLEANUP_PENDING',
    'NOT_READY',
    'INVALID_WORK_INPUT',
  ],
  invalid: 'INVALID_WORK_INPUT',
});
