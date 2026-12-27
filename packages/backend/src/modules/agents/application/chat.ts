import { z } from 'zod';

import type { AgentDraftTarget } from '../../../profiles/agent-draft-target';
import { fieldKeySchema, fieldValueSchema } from '../../../profiles/fields';
import type { ScanRequisite } from '../../../profiles/scan-reading';

import type { ChatProgress } from './chat-progress';

export const fieldWriteTool = 'set-work-field';
export const fieldWriteSchema = z.strictObject({
  field: fieldKeySchema,
  value: fieldValueSchema,
});
export const fieldChangeSchema = z.strictObject({
  field: fieldKeySchema,
  before: fieldValueSchema,
  after: fieldValueSchema,
  revision: z.number().int().positive(),
});
export type AgentFieldWrite = z.infer<typeof fieldWriteSchema>;
export type AgentFieldChange = z.infer<typeof fieldChangeSchema>;
export interface AgentWriteReceipt<Args, Change> {
  toolCallId: string;
  args: Args;
  change: Change;
}

export const checklistWriteTool = 'set-checklist-link';
const checklistDecision = z.enum(['confirmed', 'rejected']);
export const checklistWriteSchema = z.strictObject({
  requirementKey: z.string().min(1).max(100),
  documentId: z.uuid(),
  decision: checklistDecision,
});
export const checklistChangeSchema = checklistWriteSchema
  .omit({ decision: true })
  .extend({
    requirementLabel: z.string(),
    filename: z.string(),
    before: z.enum(['found', 'review', 'confirmed', 'rejected']).nullable(),
    after: checklistDecision,
    revision: z.number().int().nonnegative(),
  });
export type AgentChecklistChange = z.infer<typeof checklistChangeSchema>;

export const chatModeSchema = z.enum(['question', 'edit']);
export type ChatMode = z.infer<typeof chatModeSchema>;
export const chatCitationSchema = z.object({
  link: z.string().regex(/^#source-[1-9]\d*$/u),
  documentId: z.uuid(),
  revision: z.number().int().positive(),
  fragmentId: z.string().regex(/^[a-z][a-z0-9.]{0,63}$/u),
});
export type ChatCitation = z.infer<typeof chatCitationSchema>;

export interface ChatSourceFragment {
  id: string;
  kind: 'text' | 'table' | 'image' | 'gap';
  origin: 'native' | 'ocr' | 'unverified' | 'unread';
  position: string;
  raster?: true;
  page?: number;
  block?: number;
  text?: string;
  rows?: {
    text: string;
    header?: true | undefined;
    colspan?: number | undefined;
    rowspan?: number | undefined;
  }[][];
  partial?: boolean;
  continuationOf?: string;
  reason?: string;
}
export type ChatOriginalRead =
  | { kind: 'native'; fragment: ChatSourceFragment }
  | {
      kind: 'visual_description';
      description: string;
      costs?: (number | null)[];
    }
  | { kind: 'unavailable'; costs?: (number | null)[] };

interface ChatSourceCatalog {
  revision: number;
  fragments: ChatSourceFragment[];
  truncated: boolean;
}

export interface ChatSourceReader {
  catalog(documentId: string): Promise<ChatSourceCatalog | null>;
  repeatOriginal?: (
    documentId: string,
    fragmentId: string,
    requisites: readonly ScanRequisite[],
    signal: AbortSignal,
  ) => ReturnType<ChatSourceReader['original']>;
  original(
    documentId: string,
    fragmentId: string,
    question: string,
    signal: AbortSignal,
  ): Promise<ChatOriginalRead>;
}

type ChatRef = { workspaceId: string; workId: string; runId: string };
type ChatSessionRef = Omit<ChatRef, 'runId'> & { sessionId: string };
export interface AgentChatMessage {
  userText: string;
  answer: string;
}
interface AgentTimelineEntry {
  runId: string;
  status: string;
  errorCode: string | null;
  createdAt: string;
  kind: 'analysis' | 'chat';
  userText: string | null;
  answer: string | null;
  reasoning?: string;
  citations?: ChatCitation[];
  mode?: ChatMode;
  attempt?: number;
  draft?: ChatProgress;
}
export interface AgentChatStore {
  create(
    ref: ChatRef & {
      sessionId: string;
      userText: string;
      mode: ChatMode;
      editTarget?: AgentDraftTarget;
    },
  ): Promise<void>;
  get(ref: ChatRef): Promise<{
    sessionId: string;
    userText: string;
    userId: string;
    mode: ChatMode;
    editTarget?: AgentDraftTarget;
  } | null>;
  checkpoint(ref: ChatRef, draft: ChatProgress): Promise<boolean>;
  answer(
    ref: ChatRef,
    result: { answer: string; reasoning?: string; citations?: ChatCitation[] },
  ): Promise<void>;
  context(ref: ChatSessionRef): Promise<AgentChatMessage[]>;
  timeline(
    scope: Omit<ChatRef, 'runId'>,
    page: number,
    pageSize: number,
  ): Promise<{ items: AgentTimelineEntry[]; total: number }>;
}
