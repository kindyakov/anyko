import type { WorkspaceActorScope } from '../../modules/access';
import type { ChatMode } from '../../modules/agents';
import { usesDraftHistory } from '../../modules/facts';
import { WorkError } from '../../modules/works';
import type { WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';
import type { AgentDraftTarget } from '../../profiles/agent-draft-target';
import { changeWork } from '../change-work';
import { workCommandPolicy } from '../work-command-guards';
import type { WorkDependencies } from '../work-dependencies';
import { requireCleanSources, requireWork, workLockKey } from '../work-guards';
import { workRunRequest } from '../work-run-request';

import { clarifyWorkAnalysis } from './clarify-analysis';

export function createWorkChat(
  deps: Pick<
    WorkDependencies,
    | 'agents'
    | 'chatProgress'
    | 'connections'
    | 'locks'
    | 'processing'
    | 'uow'
    | 'works'
  >,
  actorScope: WorkspaceActorScope,
) {
  const feed = deps.chatProgress;
  return {
    progressRun:
      deps.chatProgress &&
      (async (scope: WorkspaceScope, workId: WorkId) => {
        scope.require('works.read');
        const runId = await deps.processing.queries.activeChatId(scope, workId);
        if (!runId) return null;
        await requireWork(deps.works.queries, scope, workId);
        const sources = await deps.works.queries.sources(scope, workId);
        return sources.cleanupPending ? null : runId;
      }),
    progress:
      feed &&
      ((
        scope: WorkspaceScope,
        workId: WorkId,
        after: string,
        signal: AbortSignal,
        receive: Parameters<typeof feed.subscribe>[3],
      ) => {
        scope.require('works.read');
        return feed.subscribe(
          { workspaceId: scope.workspaceId, workId },
          after,
          signal,
          receive,
        );
      }),
    async list(
      scope: WorkspaceScope,
      input: { workId: WorkId; page: number; pageSize: number },
    ) {
      scope.require('works.read');
      const { workId, page, pageSize } = input;
      return deps.locks.run(
        workLockKey(scope.workspaceId, workId),
        async () => {
          await requireWork(deps.works.queries, scope, workId);
          await requireCleanSources(deps.works.queries, scope, workId);
          const canSend =
            scope.has(workCommandPolicy.chat.right) &&
            !(await deps.processing.queries.isActive(scope, workId));
          const timeline = await deps.agents.internal.chat.timeline(
            { workspaceId: scope.workspaceId, workId },
            page,
            pageSize,
          );
          const clarifications =
            await deps.agents.internal.history.clarifications(
              { workspaceId: scope.workspaceId, workId },
              timeline.items.flatMap(({ kind, runId }) =>
                kind === 'analysis' ? [runId] : [],
              ),
            );
          return {
            ...timeline,
            items: timeline.items.map((item) => {
              const messages = clarifications.get(item.runId);
              return { ...item, ...(messages && { clarifications: messages }) };
            }),
            page,
            pageSize,
            canSend,
            canEdit: scope.has('works.edit'),
          };
        },
      );
    },
    async send(
      scope: WorkspaceScope,
      input: {
        workId: WorkId;
        userText: string;
        runId?: string;
        correlationId: string;
        mode?: ChatMode;
        editTarget?: AgentDraftTarget;
        requestKey?: string | undefined;
      },
    ) {
      scope.require(workCommandPolicy.chat.right);
      if (input.runId) {
        if (input.mode || input.editTarget)
          throw new WorkError('INVALID_WORK_INPUT');
        return clarifyWorkAnalysis(deps, actorScope, scope, {
          ...input,
          runId: input.runId,
        });
      }
      const { workspaceId } = scope;
      const {
        workId,
        userText,
        correlationId,
        mode = 'question',
        editTarget,
      } = input;
      const command = input.requestKey
        ? await workRunRequest(
            deps.processing,
            { workspaceId, workId, kind: 'chat', key: input.requestKey },
            { userText, mode, ...(editTarget && { editTarget }) },
          )
        : undefined;
      let runId: string | undefined;
      await changeWork(
        deps,
        scope,
        {
          workId,
          command: 'chat',
          event: 'processing.queued',
          replay: async () => {
            runId = await command?.replay();
            return runId !== undefined;
          },
        },
        async ({ work }) => {
          if (editTarget) {
            if (mode !== 'edit' || !usesDraftHistory(work.packageVersion))
              throw new WorkError('INVALID_WORK_INPUT');
            if (editTarget.revision !== work.revision)
              throw new WorkError('REVISION_CONFLICT');
          }
          const settings = await deps.connections.internal.configuration(
            workspaceId,
            true,
          );
          if (!settings) throw new WorkError('LLM_NOT_CONFIGURED');
          return async (tx) => {
            const agents = deps.agents.in(tx).internal;
            const session = await agents.ensure(workspaceId, workId);
            const links = await deps.works
              .in(tx)
              .internal.documents(workspaceId, workId);
            const sourceRevisions = links.flatMap(
              ({ id, deleted, ocrRevision }) =>
                !deleted && ocrRevision !== null
                  ? [{ documentId: id, revision: ocrRevision }]
                  : [],
            );
            const processing = deps.processing.in(tx);
            runId = await processing.commands.start(scope, {
              workId,
              kind: 'chat',
              inputRevision: work.inputRevision,
              documentIds: sourceRevisions.map(({ documentId }) => documentId),
              sourceRevisions,
              settingsRevision: settings.revision,
              generationId: null,
              correlationId,
              modelSnapshot: {
                vision: settings.visionModel,
                extraction: settings.extractionModel,
              },
            });
            await agents.chat.create({
              workspaceId,
              workId,
              sessionId: session.id,
              runId,
              userText,
              mode,
              ...(editTarget && { editTarget }),
            });
            await command?.remember(processing, runId);
          };
        },
      );
      if (!runId) throw new Error('CHAT_RUN_NOT_CREATED');
      return { runId, status: 'queued' as const };
    },
  };
}

export type WorkChat = ReturnType<typeof createWorkChat>;
