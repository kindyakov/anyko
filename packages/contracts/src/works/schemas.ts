import { z } from 'zod';

import {
  documentPackageSchema,
  fieldKeySchema,
  fieldValueSchema,
  fieldValuesSchema,
  generationFileSchema,
} from '../catalog';
import { pageResponseSchema } from '../common';
import { documentSchema } from '../documents';

import { agentSessionSchema } from './agent-session';
import {
  obligationEditsSchema,
  obligationId,
  obligationStateSchema,
} from './obligation-draft';
import { scanCheckSchema } from './scan-check';
export type {
  BalanceEvidence,
  ObligationEdit,
  ObligationEdits,
  ObligationField,
  ObligationState,
} from './obligation-draft';

export * from './agent-session';

export const evidenceSchema = z
  .object({
    documentId: z.uuid(),
    imagePath: z.string().max(240).nullable(),
    quote: z.string().max(2000),
    scanCheck: scanCheckSchema.optional(),
    page: z.number().int().positive().optional(),
    fragment: z
      .strictObject({
        revision: z.number().int().positive(),
        id: z.string().regex(/^[a-z][a-z0-9.]{0,63}$/u),
      })
      .optional(),
  })
  .strict();
export const candidateSchema = z
  .object({
    origin: z.enum(['document', 'context', 'inference']).optional(),
    explanation: z.string().trim().min(1).max(2000).optional(),
    creditorSource: z
      .strictObject({
        registry: z.enum(['cbr', 'fns']),
        url: z
          .url()
          .regex(
            /^https:\/\/(?:www\.cbr\.ru\/finorg\/foinfo\/\?ogrn=|pb\.nalog\.ru\/search\.html#mode=search-ul&queryUl=)[15]\d{12}$/u,
          ),
        checkedAt: z.iso.datetime(),
      })
      .optional(),
    courtSources: z
      .strictObject({
        catalogueUrl: z.literal('https://arbitr.ru/'),
        contactUrl: z
          .url()
          .regex(/^https:\/\/[a-z0-9-]+\.arbitr\.ru\/about\/mode$/u),
        checkedAt: z.iso.datetime(),
        courtName: z.string().trim().min(1).max(250).optional(),
      })
      .optional(),
    field: fieldKeySchema,
    selected: z
      .boolean()
      .describe('Значение кандидата вошло в сохранённые сведения'),
    value: fieldValueSchema.refine(
      (value) =>
        value !== null &&
        (typeof value !== 'string' || value.trim().length > 0),
    ),
    evidence: z.array(evidenceSchema).min(1).max(12),
  })
  .strict();
export const factsSchema = z
  .object({
    version: z.literal(1),
    values: fieldValuesSchema,
    manual: z.array(fieldKeySchema),
    confirmed: z.array(fieldKeySchema).default([]),
    needsReview: z.array(fieldKeySchema).optional(),
    candidates: z.array(candidateSchema).max(500),
    discrepancyFields: z.array(fieldKeySchema),
    obligations: obligationStateSchema.optional(),
    questions: z
      .array(
        z.strictObject({
          id: z.uuid(),
          field: fieldKeySchema,
          rowId: obligationId.optional(),
          column: fieldKeySchema.optional(),
          runId: z.uuid(),
          explanation: z.string().min(1).max(2000),
          evidence: z.array(evidenceSchema).max(12),
          previous: fieldValueSchema,
          previousEvidence: z.array(evidenceSchema),
          proposed: fieldValueSchema.optional(),
          proposalRejection: z
            .enum(['multiple_fields', 'invalid_value', 'not_in_evidence'])
            .optional(),
        }),
      )
      .optional(),
  })
  .strict();
export type WorkFacts = z.infer<typeof factsSchema>;
export const workSummarySchema = z.object({
  id: z.uuid(),
  title: z.string(),
  packageVersion: z.string(),
  revision: z.number().int(),
  inputRevision: z.number().int(),
  confirmedRevision: z.number().int().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export const workStepSchema = z.object({
  id: z.uuid(),
  stage: z.enum([
    'parsing',
    'vision',
    'extraction',
    'reconciliation',
    'generation',
  ]),
  documentId: z.uuid().nullable(),
  status: z.enum(['queued', 'running', 'succeeded', 'failed', 'skipped']),
  errorCode: z.string().nullable(),
  visuals: z
    .array(
      z.object({
        path: z.string(),
        description: z.string(),
        imageIndex: z.number().int().nonnegative().optional(),
      }),
    )
    .default([]),
});
export const workRunSchema = z.object({
  id: z.uuid(),
  documentIds: z.array(z.uuid()).optional(),
  inputRevision: z.number().int().optional(),
  kind: z.enum(['analysis', 'generation']),
  status: z.enum([
    'queued',
    'running',
    'succeeded',
    'partial',
    'failed',
    'cancelled',
    'stopped',
    'waiting',
  ]),
  errorCode: z.string().nullable(),
  createdAt: z.iso.datetime(),
  steps: z.array(workStepSchema),
});
const workAgentRunSchema = z.object({
  id: z.uuid(),
  kind: z.enum(['analysis', 'chat']),
  status: z.enum(['queued', 'running', 'waiting', 'stopped']),
  waitingForSources: z.boolean(),
  canClarify: z.literal(true).optional(),
  wait: z.object({ question: z.string(), remaining: z.string() }).optional(),
});

export const generationSchema = z.object({
  id: z.uuid(),
  revision: z.number().int(),
  confirmed: z.boolean(),
  status: z.enum(['queued', 'succeeded', 'partial', 'failed']),
  files: z.array(generationFileSchema),
  createdAt: z.iso.datetime(),
});
const workCommandBlockReasonSchema = z.enum([
  'WORK_BUSY',
  'FACTS_NEED_REVIEW',
  'CLEANUP_PENDING',
  'NO_DOCUMENTS',
  'SOURCE_LIMIT_REACHED',
  'CONNECTION_REVOKED',
  'LLM_NOT_CONFIGURED',
  'FORBIDDEN',
]);
export type WorkCommandBlockReason = z.infer<
  typeof workCommandBlockReasonSchema
>;
const workCommandAvailabilitySchema = z.discriminatedUnion('available', [
  z.object({ available: z.literal(true) }),
  z.object({
    available: z.literal(false),
    reason: workCommandBlockReasonSchema,
  }),
]);
const workAvailabilitySchema = z.object({
  analyze: workCommandAvailabilitySchema,
  generate: workCommandAvailabilitySchema,
  confirm: workCommandAvailabilitySchema,
  upload: workCommandAvailabilitySchema,
  remove: workCommandAvailabilitySchema,
  attach: workCommandAvailabilitySchema,
  updateRecognition: workCommandAvailabilitySchema,
});
const checklistSourceStatusSchema = z.enum(['confirmed', 'found', 'review']);
const checklistItemSchema = z.object({
  key: z.string(),
  documentKind: z.string(),
  label: z.string(),
  applicability: z.enum(['usual', 'conditional']),
  status: z.enum(['confirmed', 'found', 'review', 'missing', 'clarify']),
  sources: z.array(
    z.object({
      documentId: z.uuid(),
      status: checklistSourceStatusSchema,
      quote: z.string().nullable(),
      page: z.number().int().positive().nullable(),
      fragmentId: z
        .string()
        .regex(/^[a-z][a-z0-9.]{0,63}$/u)
        .optional(),
      block: z.number().int().positive().optional(),
      revision: z.number().int().positive().optional(),
    }),
  ),
});
export type WorkChecklistItem = z.infer<typeof checklistItemSchema>;
export const workChecklistResponseSchema = z.object({
  checklist: z.array(checklistItemSchema),
  canEditChecklist: z.boolean(),
  indicatorOnly: z.literal(true).optional(),
});
export type WorkChecklistView = z.infer<typeof workChecklistResponseSchema>;
export const editChecklistLinkSchema = z.strictObject({
  decision: z.enum(['confirmed', 'rejected']),
  ocrRevision: z.number().int().positive().max(2147483647).nullable(),
});
export const workSourceCoverageSchema = z.array(
  z.object({
    documentId: z.uuid(),
    revision: z.number().int().positive(),
    incompleteCatalog: z.boolean(),
    pages: z.array(
      z.object({
        label: z.string(),
        hasUnreadableParts: z.literal(true).optional(),
        originalRead: z.literal(true).optional(),
        status: z.enum([
          'prepared',
          'partially_delivered',
          'delivered',
          'processed',
          'unreadable',
        ]),
      }),
    ),
    remainingTables: z.array(
      z.object({
        fragmentId: z.string(),
        position: z.string(),
        remainingCharacters: z.number().int().nonnegative(),
        incomplete: z.boolean(),
      }),
    ),
  }),
);

export const workResponseSchema = z.object({
  work: workSummarySchema,
  session: agentSessionSchema.nullable().optional(),
  package: documentPackageSchema,
  draftHistory: z.literal(true).optional(),
  packageUpgrades: z
    .array(z.object({ version: z.string(), title: z.string() }))
    .optional(),
  fillingContext: z
    .object({
      referenceDate: z.iso.date(),
      defaultDocumentDate: z.string().nullable(),
    })
    .optional(),
  documents: z.array(documentSchema),
  sourceCoverage: workSourceCoverageSchema.optional(),
  sourceChanges: z
    .object({
      processed: z.number().int().nonnegative(),
      delivered: z.number().int().positive().optional(),
      incomplete: z.number().int().positive().optional(),
      added: z.array(z.uuid()),
      recognitionUpdated: z.array(
        z.object({
          documentId: z.uuid(),
          previousRevision: z.number().int().positive(),
        }),
      ),
    })
    .optional(),
  facts: factsSchema,
  runs: z.array(workRunSchema),
  agentRuns: z.array(workAgentRunSchema).optional(),
  generations: z.array(generationSchema),
  cursor: z.string().regex(/^\d+$/),
  cleanupPending: z.boolean(),
  pendingUploadCount: z.number().int().nonnegative().optional(),
  availability: workAvailabilitySchema,
});
export type WorkView = z.infer<typeof workResponseSchema>;
// Повтор создания может вернуть ответ, сохранённый до появления списка и отметок.
export const createdWorkResponseSchema = workResponseSchema.extend({
  availability: workAvailabilitySchema
    .partial({ attach: true, updateRecognition: true })
    .optional(),
  facts: factsSchema.extend({
    discrepancyFields: factsSchema.shape.discrepancyFields.default([]),
    candidates: z
      .array(
        candidateSchema.extend({
          selected: candidateSchema.shape.selected.default(false),
        }),
      )
      .max(500),
  }),
});
export const workListStatusSchema = z.enum(['all', 'draft', 'confirmed']);
export type WorkListStatus = z.infer<typeof workListStatusSchema>;
export const workPageSizes = [6, 12, 24, 48] as const;
export const defaultWorkPageSize = 24;
export const workPageSizeSchema = z.literal(workPageSizes);
const workDeletionStatus = z.enum(['deleting', 'needs-recovery']);
export const workDeletionResponseSchema = z.object({
  status: z.union([workDeletionStatus, z.literal('deleted')]),
});
export const worksResponseSchema = pageResponseSchema(workSummarySchema, {
  deletions: z.array(z.object({ id: z.uuid(), status: workDeletionStatus })),
});
export type WorkPage = z.infer<typeof worksResponseSchema>;
export const workSourceLimit = 20;
export const workDocumentSelectionSchema = z
  .array(z.uuid())
  .min(1)
  .max(workSourceLimit);
export const createWorkSchema = z
  .object({
    packageVersion: z.string().max(100),
    title: z.string().trim().min(1).max(200),
    documentIds: workDocumentSelectionSchema.optional(),
  })
  .strict();
export const revisionSchema = z
  .object({ revision: z.number().int().nonnegative() })
  .strict();
export const editWorkSchema = z.union([
  revisionSchema.extend({
    values: fieldValuesSchema,
    obligations: obligationEditsSchema.optional(),
  }),
  revisionSchema.extend({
    restore: z.strictObject({ runId: z.uuid(), eventId: z.uuid() }),
  }),
]);
export const queuedGenerationSchema = z.object({
  status: z.literal('queued'),
  // Responses persisted before transactional acceptance contain only the status.
  generationId: z.uuid().optional(),
});
