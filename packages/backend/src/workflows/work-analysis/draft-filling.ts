import type { WorkspaceActorScope } from '../../modules/access';
import type { WorkAttempt } from '../../modules/processing';
import { WorkError, type WorkSummary } from '../../modules/works';
import { AppError } from '../../platform/errors';
import type { Tx } from '../../platform/transactions';
import { runWorkAgentDraft } from '../work-agent-draft';
import { createWorkAgentSources } from '../work-chat/sources';
import type { WorkDependencies } from '../work-dependencies';
import { analysisContextRevision } from '../work-execution/run-state';
import type { WorkPackage } from '../work-package';

export async function runDraftFilling(
  deps: WorkDependencies,
  input: {
    attempt: WorkAttempt;
    actorScope: WorkspaceActorScope;
    work: WorkSummary;
    pack: WorkPackage;
    current(): Promise<WorkSummary>;
    step: WorkAttempt['step'];
    signal: AbortSignal;
    loadConnection(
      revision: number | null,
    ): ReturnType<WorkDependencies['connections']['internal']['connection']>;
  },
) {
  const { attempt, work, pack, signal } = input;
  const { run } = attempt;
  const { workspaceId, workId } = run;
  const actorId = run.actorId;
  if (!actorId) throw new AppError('FORBIDDEN', 'forbidden');
  const authorize = async (tx?: Tx) => {
    const scope = await input.actorScope(workspaceId, actorId, tx);
    if (!scope) throw new AppError('FORBIDDEN', 'forbidden');
    scope.require('works.edit');
  };
  await authorize();
  const config = await input.loadConnection(run.settingsRevision);
  const links = await deps.works.internal.documents(workspaceId, workId);
  const sources = run.documentIds.flatMap((id) => {
    const link = links.find((item) => item.id === id && !item.deleted);
    const revision = run.sourceRevisions
      ? run.sourceRevisions.find(({ documentId }) => documentId === id)
          ?.revision
      : link?.ocrRevision;
    return link && revision != null
      ? [{ id, revision, filename: link.filename }]
      : [];
  });
  const assertCurrent = async () => {
    signal.throwIfAborted();
    if (
      analysisContextRevision(await input.current()) !==
      analysisContextRevision(work)
    )
      throw new WorkError('REVISION_CONFLICT');
    const active = await deps.works.internal.documents(workspaceId, workId);
    if (
      sources.some(
        ({ id, revision }) =>
          !active.some(
            (link) =>
              link.id === id && !link.deleted && link.ocrRevision === revision,
          ),
      )
    )
      throw new WorkError('REVISION_CONFLICT');
    await input.loadConnection(config.revision);
    await authorize();
  };
  const session = await attempt.write(
    (tx) => deps.agents.in(tx).internal.ensure(workspaceId, workId),
    signal,
  );
  const facts = await deps.facts.queries.forAnalysis(
    run,
    pack.description.fields,
  );
  const ref = { workspaceId, workId, runId: run.id, sessionId: session.id };
  const reader = createWorkAgentSources(deps, {
    run,
    sessionId: session.id,
    documents: sources,
    config,
    assertCurrent,
  });
  for (const documentId of run.documentIds) {
    const prepared = sources.some(({ id }) => id === documentId);
    await input.step({
      stage: 'parsing',
      documentId,
      status: prepared ? 'succeeded' : 'failed',
      ...(!prepared && { errorCode: 'PARSING_FAILED' }),
    });
  }
  if (!sources.length) {
    await attempt.finish(
      { status: 'failed', errorCode: 'PARSING_FAILED' },
      (tx) =>
        deps.works
          .in(tx)
          .internal.event(workspaceId, workId, 'processing.failed'),
    );
    return;
  }
  await runWorkAgentDraft(deps, {
    attempt,
    pack,
    work,
    facts,
    sessionId: session.id,
    sessionRevision: session.revision,
    actorId,
    config,
    signal,
    assertCurrent,
    authorize,
    messages: [],
    userText: run.agentControl?.materialChanges
      ? 'Пересмотри черновик с учётом добавленных материалов и новых версий распознавания из materialChanges. При необходимости открой прежние источники. Сопоставляй сведения с существующими строками по их основаниям и адресам. Сохраняй решения юриста, включая исключённые строки. Если имеющихся данных недостаточно, оставь вопрос.'
      : 'Изучи все доступные материалы поручения и заполни разрешённые поля черновика. Для отсутствующих или противоречивых сведений оставь вопрос. Сверяй сомнительные места с оригиналом.',
    previousContext: session.context,
    documents: sources,
    unreadable: run.documentIds.flatMap((id) =>
      sources.some((source) => source.id === id)
        ? []
        : [links.find((document) => document.id === id)?.filename ?? id],
    ),
    sourceReader: reader.reader,
    listSourceImages: reader.listSourceImages,
    readSource: reader.readSource,
    afterPublication: async (tx, response, outcomes) => {
      if (
        outcomes.length > 0 &&
        outcomes.every(({ status }) => status === 'rejected')
      )
        return;
      const current = await deps.works.in(tx).internal.get(workspaceId, workId);
      if (!current) throw new WorkError('NOT_FOUND');
      const draft = await deps.facts
        .in(tx)
        .queries.forAnalysis(run, pack.description.fields);
      await deps.agents.in(tx).internal.accept({
        ...ref,
        expectedRevision: session.revision,
        threadId: run.id,
        context: {
          version: 1,
          promptVersion: 'work-context-v2',
          workRevision: current.revision,
          inputRevision: run.inputRevision,
          settingsRevision: config.revision,
          summary: response.answer.slice(0, 4000),
          documents: sources.map(({ id, revision }) => ({
            id,
            digest: String(revision),
          })),
          missingFields: pack.analysis.fields
            .filter(({ key }) => draft.values[key] == null)
            .map(({ key }) => key),
          conflictFields: [
            ...new Set(
              draft.questions
                ?.filter(({ resolved }) => !resolved)
                .map(({ field }) => field),
            ),
          ],
        },
        output: { summary: response.answer.slice(0, 4000), candidates: [] },
      });
    },
  });
}
