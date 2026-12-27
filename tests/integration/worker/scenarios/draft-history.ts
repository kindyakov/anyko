import { expect, test } from 'bun:test';

import { strFromU8, unzipSync } from 'fflate';

import type { DocumentAgents } from '../../../../packages/backend/src/modules/agents';
import type { DocumentParser } from '../../../../packages/backend/src/modules/documents';
import {
  brandDocumentId,
  brandFileId,
  brandGenerationId,
  type WorkId,
} from '../../../../packages/backend/src/platform/ids';
import type { ApiBackend } from '../../../../packages/backend/src/runtime';
import { memberScope } from '../../../../packages/backend/tests/support/scope';

type WorkHttp = Pick<
  ApiBackend['workHttp'],
  'review' | 'views' | 'generation' | 'deletion' | 'origin' | 'intake' | 'works'
>;
type WorkRef = { workId: WorkId; workspaceId: string };
type WorkView = Awaited<ReturnType<WorkHttp['views']['get']>>;

type DraftModelFixtures = Partial<
  Pick<DocumentAgents, 'extract' | 'reconcile'> & {
    parse: DocumentParser['parseDocument'];
  }
>;

export interface DraftHistoryFixture {
  workHttp: WorkHttp;
  documents: ApiBackend['documentHttp']['documents'];
  createWork(packageVersion?: string): Promise<WorkRef>;
  createLawyer(workspaceId: string): Promise<string>;
  revokeLawyer(workspaceId: string, userId: string): Promise<void>;
  app(
    workspaceId: string,
    userId: string,
  ): { handle(request: Request): Promise<Response> };
  upload(input: WorkRef, marker?: string): Promise<{ id: string }>;
  analyze(input: WorkRef): Promise<unknown>;
  rejects(operation: Promise<unknown>, code: string): Promise<void>;
  until(
    input: WorkRef,
    predicate: (view: WorkView) => boolean,
  ): Promise<WorkView>;
  withModelFixtures(
    run: (install: (fixtures: DraftModelFixtures) => void) => Promise<void>,
  ): Promise<void>;
}

export function registerDraftHistoryScenarios(fixture: DraftHistoryFixture) {
  test('pilot draft history attributes edits and moves the comparison without confirming fields', async () => {
    const { workId, workspaceId } = await fixture.createWork();
    const lawyer = await fixture.createLawyer(workspaceId);
    const scope = memberScope(workspaceId, lawyer);
    const { review, views } = fixture.workHttp;
    const initial = await views.get(scope, workId);
    await review.editValues(scope, {
      workId,
      revision: initial.work.revision,
      values: { firstName: 'Алина' },
    });
    const first = await views.get(scope, workId);
    await review.confirmFacts(scope, { workId, revision: first.work.revision });
    const accepted = await views.get(scope, workId);
    expect(accepted.work.revision).toBe(first.work.revision);
    expect(accepted.facts.confirmed).toEqual([]);
    expect(accepted.facts.values.middleName).toBeNull();
    await review.editValues(scope, {
      workId,
      revision: accepted.work.revision,
      values: { firstName: 'Анна' },
    });

    await fixture.rejects(
      review.confirmFacts(scope, { workId, revision: first.work.revision }),
      'REVISION_CONFLICT',
    );
    const history = await review.revisions(scope, {
      workId,
      page: 1,
      pageSize: 10,
    });
    expect(history.baselineRevision).toBe(first.work.revision);
    expect(history.changes).toMatchObject([
      { field: 'firstName', before: 'Алина', after: 'Анна' },
    ]);
    expect(history.items[0]).toMatchObject({
      author: { kind: 'lawyer', id: lawyer, name: 'Fixture lawyer' },
      changes: [{ field: 'firstName', before: 'Алина', after: 'Анна' }],
    });
    const current = await views.get(scope, workId);
    expect(current.facts.values.firstName).toBe('Анна');
    expect(current.facts.confirmed).toEqual([]);
  });

  test('pilot draft restore creates a new revision and rechecks access and the current revision', async () => {
    const { workId, workspaceId } = await fixture.createWork();
    const firstLawyer = await fixture.createLawyer(workspaceId);
    const secondLawyer = await fixture.createLawyer(workspaceId);
    const { origin, views, review, deletion } = fixture.workHttp;
    const firstScope = memberScope(workspaceId, firstLawyer);
    const secondScope = memberScope(workspaceId, secondLawyer);
    const app = fixture.app(workspaceId, secondLawyer);
    const endpoint = `http://localhost/api/v1/workspaces/${workspaceId}/works/${workId}/draft-revisions`;
    const postRestore = (target: number, revision: number) =>
      app.handle(
        new Request(`${endpoint}/${String(target)}/restore`, {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify({ revision }),
        }),
      );
    const read = () => views.get(firstScope, workId);
    const initial = await read();
    await review.editValues(firstScope, {
      workId,
      revision: initial.work.revision,
      values: { firstName: 'Алина' },
    });
    const first = await read();
    await review.editValues(secondScope, {
      workId,
      revision: first.work.revision,
      values: { firstName: 'Анна' },
    });
    const second = await read();

    const historyUrl = `${endpoint}?page=1&pageSize=10`;
    const historyResponse = await app.handle(new Request(historyUrl));
    expect(historyResponse.status).toBe(200);
    expect(await historyResponse.json()).toMatchObject({
      page: 1,
      pageSize: 10,
      total: 2,
      items: [
        { revision: second.work.revision, author: { id: secondLawyer } },
        { revision: first.work.revision, author: { id: firstLawyer } },
      ],
    });
    expect(
      (await postRestore(first.work.revision, first.work.revision)).status,
    ).toBe(409);
    expect(
      (await postRestore(first.work.revision, second.work.revision)).status,
    ).toBe(200);
    const restored = await read();
    expect(restored.work.revision).toBe(second.work.revision + 1);
    expect(restored.facts.values.firstName).toBe('Алина');
    expect(
      (await review.revisions(firstScope, { workId, page: 1, pageSize: 10 }))
        .items,
    ).toMatchObject([
      {
        revision: restored.work.revision,
        restoredFrom: first.work.revision,
        changes: [{ field: 'firstName', before: 'Анна', after: 'Алина' }],
      },
      { revision: second.work.revision },
      { revision: first.work.revision },
    ]);

    await fixture.revokeLawyer(workspaceId, secondLawyer);
    expect((await app.handle(new Request(endpoint))).status).toBe(403);
    expect(
      (await postRestore(first.work.revision, restored.work.revision)).status,
    ).toBe(403);
    await deletion.request(firstScope, workId, crypto.randomUUID());
    await fixture.rejects(
      review.revisions(firstScope, { workId, page: 1, pageSize: 10 }),
      'NOT_FOUND',
    );
    await fixture.rejects(
      review.restoreRevision(firstScope, {
        workId,
        revision: restored.work.revision,
        targetRevision: first.work.revision,
      }),
      'NOT_FOUND',
    );
  });

  test('refreshing pilot OCR keeps comparison and lawyer revisions with current evidence', async () => {
    const input = await fixture.createWork();
    const { workspaceId, workId } = input;
    const userId = await fixture.createLawyer(workspaceId);
    const scope = memberScope(workspaceId, userId);
    const { intake, review, views } = fixture.workHttp;
    const catalog = fixture.documents;
    const quote = 'Фамилия: Тестова.';
    let markdown = quote;
    await fixture.withModelFixtures(async (install) => {
      install({
        parse: () =>
          Promise.resolve({
            markdown,
            processorVersion: 'fixture',
            images: [],
          }),
        extract: ({ document }) =>
          Promise.resolve({
            candidates: [
              {
                field: 'lastName',
                value: 'Тестова',
                evidence: [{ documentId: document.id, imagePath: null, quote }],
              },
            ],
            usage: { inputTokens: 1, outputTokens: 1 },
          }),
      });
      const documentId = brandDocumentId((await fixture.upload(input)).id);
      await fixture.until(
        input,
        (view) => view.documents[0]?.status === 'succeeded',
      );
      await fixture.analyze(input);
      const analyzed = await fixture.until(input, ({ runs }) =>
        runs.some(
          ({ kind, status }) =>
            kind === 'analysis' && !['queued', 'running'].includes(status),
        ),
      );
      expect(analyzed.facts.values.lastName).toBe('Тестова');
      await review.confirmFacts(scope, {
        workId,
        revision: analyzed.work.revision,
      });
      await review.editValues(scope, {
        workId,
        revision: analyzed.work.revision,
        values: { ...analyzed.facts.values, majorTransactionsAnswer: 'no' },
      });
      const edited = await views.get(scope, workId);
      const history = () =>
        review.revisions(scope, { workId, page: 1, pageSize: 20 });
      const before = await history();
      const lawyerChange = {
        field: 'majorTransactionsAnswer',
        before: null,
        after: 'no',
      };
      expect(before.baselineRevision).toBe(analyzed.work.revision);
      expect(
        before.items[0]?.changes.find(
          (change) => change.field === lawyerChange.field,
        ),
      ).toMatchObject(lawyerChange);
      const refresh = async (ocrRevision: number) => {
        await catalog.commands.retry(scope, documentId, crypto.randomUUID());
        await fixture.until(
          input,
          (view) =>
            view.documents[0]?.status === 'succeeded' &&
            view.documents[0].readyRevision === ocrRevision,
        );
        await intake.updateRecognition(scope, {
          workId,
          documentId,
          ocrRevision,
        });
      };
      await refresh(2);
      const refreshed = await history();
      expect(refreshed.baselineRevision).toBe(before.baselineRevision);
      expect(refreshed.items.map(({ revision }) => revision)).toEqual(
        before.items.map(({ revision }) => revision),
      );
      expect(
        refreshed.items[0]?.changes.find(
          (change) => change.field === lawyerChange.field,
        ),
      ).toMatchObject(lawyerChange);

      markdown = 'Фамилия в обновлённом OCR отсутствует.';
      await refresh(3);
      const current = await views.get(scope, workId);
      const withoutQuote = await history();
      expect(withoutQuote.baselineRevision).toBe(before.baselineRevision);
      expect(
        withoutQuote.items[0]?.changes.find(
          (change) => change.field === lawyerChange.field,
        ),
      ).toMatchObject(lawyerChange);
      expect(JSON.stringify(withoutQuote)).not.toContain(quote);
      expect(current.facts.needsReview).toContain('lastName');
      await review.restoreRevision(scope, {
        workId,
        revision: current.work.revision,
        targetRevision: edited.work.revision,
      });
      const restored = await views.get(scope, workId);
      expect(restored.facts.values.majorTransactionsAnswer).toBe('no');
      expect(
        restored.facts.candidates.some(({ field }) => field === 'lastName'),
      ).toBe(false);
      expect(restored.facts.needsReview).toContain('lastName');
    });
  }, 30000);

  test('pilot draft keeps model questions out of the saved forms until a lawyer decides', async () => {
    const { workId, workspaceId } = await fixture.createWork();
    const lawyer = await fixture.createLawyer(workspaceId);
    const scope = memberScope(workspaceId, lawyer);
    const { review, views } = fixture.workHttp;
    const read = () => views.get(scope, workId);
    const { generation } = fixture.workHttp;
    const quote = 'Заявитель: Анна';
    const conflicting = 'В более раннем письме указана Мария';
    const missing = 'В старой анкете записано отчество Ивановна';
    const input = { workId, workspaceId };
    await fixture.withModelFixtures(async (install) => {
      install({
        parse: () =>
          Promise.resolve({
            markdown: `${quote}\n\n${conflicting}\n\n${missing}`,
            processorVersion: 'fixture',
            images: [],
          }),
      });
      const source = await fixture.upload(input);
      await fixture.until(input, (state) =>
        state.documents.some(
          ({ id, status }) => id === source.id && status === 'succeeded',
        ),
      );
      const evidence = (quote: string) => [
        { documentId: source.id, imagePath: null, quote },
      ];
      install({
        extract: () =>
          Promise.resolve({
            candidates: [
              { field: 'firstName', value: 'Анна', evidence: evidence(quote) },
            ],
            usage: { inputTokens: 1, outputTokens: 1 },
          }),
        reconcile: () =>
          Promise.resolve({
            summary: 'Разные указания на имя и неполные обстоятельства.',
            candidates: [
              {
                field: 'firstName',
                value: 'Мария',
                origin: 'inference',
                explanation: 'Сверить имя с заявителем.',
                evidence: evidence(conflicting),
              },
              {
                field: 'firstName',
                value: 'Маша',
                origin: 'inference',
                explanation: 'Проверить, использовано ли сокращённое имя.',
                evidence: evidence(conflicting),
              },
              {
                field: 'middleName',
                value: 'Ивановна',
                origin: 'inference',
                explanation: 'Уточнить отчество у юриста.',
                evidence: evidence(missing),
              },
            ],
            usage: { inputTokens: 1, outputTokens: 1 },
          }),
      });
      await fixture.analyze(input);
      const draft = await fixture.until(input, (state) =>
        state.runs.some(
          ({ kind, status }) =>
            kind === 'analysis' && !['queued', 'running'].includes(status),
        ),
      );
      expect(draft.runs[0]?.status).toBe('succeeded');
      expect(draft.facts.values.firstName).toBe('Анна');
      expect(draft.facts.values.middleName).toBeNull();
      expect(draft.facts.questions).toMatchObject([
        {
          field: 'firstName',
          runId: draft.runs[0]?.id,
          proposed: 'Мария',
          evidence: [{ quote: conflicting }],
        },
        { field: 'firstName', proposed: 'Маша' },
        {
          field: 'middleName',
          proposed: 'Ивановна',
          evidence: [{ quote: missing }],
        },
      ]);

      await generation.startGeneration(scope, {
        workId,
        revision: draft.work.revision,
        referenceDate: draft.fillingContext?.referenceDate,
        correlationId: crypto.randomUUID(),
      });
      const output = await fixture.until(input, (state) =>
        state.generations.some(({ status }) => status === 'succeeded'),
      );
      const release = output.generations.find(
        ({ status }) => status === 'succeeded',
      );
      const statement = release?.files.find(({ templateVersion }) =>
        templateVersion.startsWith('bfl-statement-'),
      );
      if (!release || !statement)
        throw new Error('Expected the pilot statement');
      const { bytes } = await generation.downloadResult(scope, {
        workId,
        generationId: brandGenerationId(release.id),
        fileId: brandFileId(statement.id),
      });
      const xml = strFromU8(
        unzipSync(bytes)['word/document.xml'] ?? new Uint8Array(),
      );
      expect(xml).toContain('Анна');
      expect(xml).not.toContain('Мария');
      expect(xml).not.toContain('Маша');
      expect(xml).not.toContain('Ивановна');

      await review.confirmFacts(scope, {
        workId,
        revision: draft.work.revision,
      });
      expect((await read()).facts.questions).toEqual(draft.facts.questions);
      const updated = await read();
      const [name, otherName] = updated.facts.questions ?? [];
      expect(name?.field).toBe('firstName');
      expect(otherName?.field).toBe('firstName');
      if (!name || !otherName)
        throw new Error('Expected two questions about the name');
      await review.resolveQuestion(scope, {
        workId,
        revision: updated.work.revision,
        questionId: name.id,
        action: 'keep',
      });
      const decided = await read();
      expect(decided.facts.values.firstName).toBe('Анна');
      expect(decided.facts.questions).toMatchObject([
        { id: otherName.id, field: 'firstName' },
        { field: 'middleName' },
      ]);
      expect(
        (await review.revisions(scope, { workId, page: 1, pageSize: 10 }))
          .items,
      ).toMatchObject([
        { author: { kind: 'lawyer', id: lawyer } },
        { author: { kind: 'agent', name: 'Anyko' } },
      ]);
    });
  });
}
