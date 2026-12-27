import { expect, test } from 'bun:test';

import { brandDocumentId } from '../../../../packages/backend/src/platform/ids';
import { memberScope } from '../../../../packages/backend/tests/support/scope';

import type { DraftHistoryFixture } from './draft-history';

interface SourceDetachmentFixture extends DraftHistoryFixture {
  withGeneratedFilePaused(
    operation: 'read' | 'write',
    test: (pause: {
      entered(): Promise<void>;
      release(): void;
    }) => Promise<void>,
  ): Promise<void>;
}

export function registerSourceDetachmentScenarios(
  fixture: SourceDetachmentFixture,
) {
  test('pilot detachment preserves independent decisions and redacts both certificates in draft history', async () => {
    const input = await fixture.createWork();
    const { workspaceId, workId } = input;
    const userId = await fixture.createLawyer(workspaceId);
    const scope = memberScope(workspaceId, userId);
    const { intake, review, views } = fixture.workHttp;
    const certificates = [
      'Справка А-101. Остаток по договору 145 006,47 руб.',
      'Справка Б-102. Остаток по договору 11 500,25 руб.',
    ];
    await fixture.withModelFixtures(async (install) => {
      install({
        parse: () =>
          Promise.resolve({
            markdown: certificates.join('\n\n'),
            processorVersion: 'fixture',
            images: [],
            fragmentCatalog: {
              version: 1,
              truncated: false,
              fragments: certificates.map((text, index) => ({
                id: `p1.b${String(index + 1)}`,
                kind: 'text',
                origin: 'native',
                text,
                position: { type: 'pdf', page: 1 },
              })),
            },
          }),
      });
      const { id } = await fixture.upload(input);
      const documentId = brandDocumentId(id);
      const before = await fixture.until(input, ({ documents }) =>
        documents.some(
          (document) => document.id === id && document.status === 'succeeded',
        ),
      );
      const revision = before.documents.find(
        (document) => document.id === id,
      )?.readyRevision;
      if (!revision) throw new Error('Expected the prepared certificates');
      const result = await views.result(scope, workId, documentId, revision);
      const debts = certificates.map((quote, index) => {
        const fragmentId = result.fragmentCatalog?.fragments.find((fragment) =>
          fragment.text?.includes(quote),
        )?.id;
        if (!fragmentId)
          throw new Error('Expected the addressable certificate');
        return {
          id: crypto.randomUUID(),
          cells: {
            name: 'Банк',
            contractNumber: index === 0 ? 'А-101' : 'Б-102',
            amount: index === 0 ? '145006.47' : '11500.25',
            amountDate: '18.11.2026',
          },
          balanceEvidence: { documentId, revision, fragmentId },
        };
      });
      expect(debts[0]?.balanceEvidence.fragmentId).not.toBe(
        debts[1]?.balanceEvidence.fragmentId,
      );
      await review.editValues(scope, {
        workId,
        revision: before.work.revision,
        values: {
          registrationAddress: 'Тула, улица Мира, дом 12',
          sroContacts: '+7 495 000-01-02',
        },
        obligations: { debts },
      });
      const withCertificates = await views.get(scope, workId);
      expect(withCertificates.facts.values.debts).toEqual(
        debts.map(({ cells }) => cells),
      );
      await review.editValues(scope, {
        workId,
        revision: withCertificates.work.revision,
        values: { registrationAddress: 'Тула, улица Мира, дом 14' },
      });
      expect(
        await intake.removalImpact(scope, { workId, documentId }),
      ).toMatchObject({
        preservesDraft: true,
        affectedFields: ['Кредиторы: личные обязательства'],
      });
      await intake.removeDocument(scope, {
        workId,
        documentId,
        revision: (await views.get(scope, workId)).work.revision,
      });
      const after = await fixture.until(
        input,
        ({ cleanupPending }) => !cleanupPending,
      );
      expect(after.facts.values.sroContacts).toBe('+7 495 000-01-02');
      expect(after.facts.values.registrationAddress).toBe(
        'Тула, улица Мира, дом 14',
      );
      expect(after.facts.values.debts).toMatchObject([
        { contractNumber: 'А-101', amount: null, amountDate: null },
        { contractNumber: 'Б-102', amount: null, amountDate: null },
      ]);
      for (const data of [
        after.facts,
        await review.revisions(scope, { workId, page: 1, pageSize: 10 }),
      ]) {
        const response = JSON.stringify(data);
        expect(response).not.toContain('145006.47');
        expect(response).not.toContain('11500.25');
        expect(response).not.toContain(id);
      }
      await review.restoreRevision(scope, {
        workId,
        revision: after.work.revision,
        targetRevision: withCertificates.work.revision,
      });
      const restored = await views.get(scope, workId);
      expect(restored.facts.values.registrationAddress).toBe(
        'Тула, улица Мира, дом 12',
      );
      expect(restored.facts.values.debts).toEqual(after.facts.values.debts);
    });
  }, 30_000);

  test('pilot detachment hides unsupported facts and keeps a value evidenced by a second document', async () => {
    const input = await fixture.createWork();
    const { workspaceId, workId } = input;
    const userId = await fixture.createLawyer(workspaceId);
    const scope = memberScope(workspaceId, userId);
    const { intake, review, views } = fixture.workHttp;
    const lastname = 'Фамилия: Тестова.';
    const firstname = 'Имя: Вера.';
    const proposal = 'В старой карточке отчество Глебовна.';
    await fixture.withModelFixtures(async (install) => {
      install({
        parse: (bytes) =>
          Promise.resolve({
            markdown: new TextDecoder().decode(bytes).includes('primary')
              ? [lastname, firstname, proposal].join('\n\n')
              : lastname,
            processorVersion: 'fixture',
            images: [],
          }),
      });
      const first = brandDocumentId(
        (await fixture.upload(input, 'primary')).id,
      );
      const second = brandDocumentId(
        (await fixture.upload(input, 'secondary')).id,
      );
      await fixture.until(
        input,
        ({ documents }) =>
          documents.length === 2 &&
          documents.every(({ status }) => status === 'succeeded'),
      );
      const evidence = (documentId: string, quote: string) => [
        { documentId, quote, imagePath: null },
      ];
      install({
        extract: ({ document }) =>
          Promise.resolve({
            candidates: [
              {
                field: 'lastName',
                value: 'Тестова',
                evidence: evidence(document.id, lastname),
              },
              ...(document.id === first
                ? [
                    {
                      field: 'firstName',
                      value: 'Вера',
                      evidence: evidence(first, firstname),
                    },
                  ]
                : []),
            ],
            usage: { inputTokens: 1, outputTokens: 1 },
          }),
        reconcile: () =>
          Promise.resolve({
            summary: 'Проверить отчество.',
            candidates: [
              {
                field: 'middleName',
                value: 'Глебовна',
                origin: 'inference',
                explanation: 'Уточнить отчество у клиента.',
                evidence: evidence(first, proposal),
              },
            ],
            usage: { inputTokens: 1, outputTokens: 1 },
          }),
      });
      await fixture.analyze(input);
      const analyzed = await fixture.until(input, ({ runs }) =>
        runs.some(
          ({ kind, status }) => kind === 'analysis' && status === 'succeeded',
        ),
      );
      expect(analyzed.facts.values).toMatchObject({
        firstName: 'Вера',
        lastName: 'Тестова',
      });
      const lastNameSources = analyzed.facts.candidates
        .filter(({ field }) => field === 'lastName')
        .flatMap(({ evidence }) =>
          evidence.map(({ documentId }) => documentId),
        );
      expect(lastNameSources).toContain(first);
      expect(lastNameSources).toContain(second);
      const question = analyzed.facts.questions?.find(
        ({ field }) => field === 'middleName',
      );
      if (!question)
        throw new Error('Expected the question based on the primary document');
      await review.resolveQuestion(scope, {
        workId,
        revision: analyzed.work.revision,
        questionId: question.id,
        action: 'apply',
      });
      const reviewed = await views.get(scope, workId);
      expect(reviewed.facts.values.middleName).toBe('Глебовна');
      await intake.removeDocument(scope, {
        workId,
        documentId: first,
        revision: reviewed.work.revision,
      });
      const after = await fixture.until(
        input,
        ({ cleanupPending }) => !cleanupPending,
      );
      expect(
        after.facts.candidates.filter(({ field }) => field === 'lastName'),
      ).toMatchObject([
        {
          value: 'Тестова',
          evidence: [{ documentId: second, imagePath: null, quote: lastname }],
        },
      ]);
      expect(after.facts.values).toMatchObject({
        firstName: null,
        lastName: 'Тестова',
        middleName: null,
      });
      expect(after.facts.needsReview).toContain('firstName');
      expect(after.facts.needsReview).toContain('middleName');
      for (const data of [
        after.facts,
        await review.revisions(scope, { workId, page: 1, pageSize: 10 }),
      ]) {
        const response = JSON.stringify(data);
        expect(response).not.toContain('Вера');
        expect(response).not.toContain('Глебовна');
        expect(response).not.toContain(first);
      }
    });
  }, 30_000);

  test('pilot detachment previews consequences and checks the confirmed revision before revoking one work link', async () => {
    const input = await fixture.createWork();
    const { workspaceId, workId } = input;
    const userId = await fixture.createLawyer(workspaceId);
    const scope = memberScope(workspaceId, userId);
    const { intake, review, views, origin } = fixture.workHttp;
    const otherWorkId = await intake.createWork(scope, {
      packageVersion: 'bfl-bankruptcy-v16',
      title: 'Вторая работа',
    });
    const app = fixture.app(workspaceId, userId);
    const upload = await fixture.upload(input);
    const documentId = brandDocumentId(upload.id);
    await fixture.until(input, ({ documents }) =>
      documents.some(
        ({ id, status }) => id === documentId && status === 'succeeded',
      ),
    );
    await intake.attachDocuments(scope, {
      workId: otherWorkId,
      documentIds: [documentId],
    });
    const endpoint = (id: string) =>
      `http://localhost/api/v1/workspaces/${workspaceId}/works/${id}/documents/${documentId}`;
    const preview = await app.handle(
      new Request(endpoint(workId) + '/deletion-impact'),
    );
    expect(preview.status).toBe(200);
    const before = await views.get(scope, workId);
    expect(await preview.json()).toMatchObject({
      revision: before.work.revision,
      preservesDraft: true,
      affectedFields: [],
    });
    const first = await app.handle(new Request(endpoint(workId) + '/source'));
    expect(first.status).toBe(200);
    const bytes = await first.arrayBuffer();
    await review.editValues(scope, {
      workId,
      revision: before.work.revision,
      values: { sroContacts: '+7 495 000-01-02' },
    });
    const confirm = (revision: number) =>
      app.handle(
        new Request(`${endpoint(workId)}?revision=${String(revision)}`, {
          method: 'DELETE',
          headers: { origin },
        }),
      );
    expect(
      (
        await app.handle(
          new Request(endpoint(workId), {
            method: 'DELETE',
            headers: { origin },
          }),
        )
      ).status,
    ).toBe(400);
    expect((await confirm(before.work.revision)).status).toBe(409);
    expect(
      (await app.handle(new Request(endpoint(workId) + '/source'))).status,
    ).toBe(200);
    const updated = await views.get(scope, workId);
    expect((await confirm(updated.work.revision)).status).toBe(202);
    expect(
      (await app.handle(new Request(endpoint(workId) + '/source'))).status,
    ).toBe(404);
    const remaining = await app.handle(
      new Request(endpoint(otherWorkId) + '/source'),
    );
    expect(remaining.status).toBe(200);
    expect(await remaining.arrayBuffer()).toEqual(bytes);
    const cleaned = await fixture.until(
      input,
      ({ cleanupPending }) => !cleanupPending,
    );
    expect(cleaned.facts.values.sroContacts).toBe('+7 495 000-01-02');
    expect(cleaned.documents).toEqual([]);
    const catalog = await fixture.documents.queries.deletionImpact(
      scope,
      documentId,
    );
    expect(catalog.works).toMatchObject([{ id: otherWorkId }]);
    await fixture.workHttp.deletion.request(scope, workId, crypto.randomUUID());
    expect(
      (await app.handle(new Request(endpoint(otherWorkId) + '/source'))).status,
    ).toBe(200);
    await fixture.until(
      { workspaceId, workId: otherWorkId },
      ({ pendingUploadCount }) => pendingUploadCount === 0,
    );
    await fixture.documents.commands.remove(scope, documentId, catalog.token);
    expect(
      (await app.handle(new Request(endpoint(otherWorkId) + '/source'))).status,
    ).toBe(404);
  }, 30_000);

  test('pilot detachment revokes an in-flight download and prevents publication of a running release', async () => {
    const input = await fixture.createWork();
    const { workspaceId, workId } = input;
    const userId = await fixture.createLawyer(workspaceId);
    const scope = memberScope(workspaceId, userId);
    const { intake, review, views, generation } = fixture.workHttp;
    const documentId = brandDocumentId((await fixture.upload(input)).id);
    const sourceReady = await fixture.until(input, ({ documents }) =>
      documents.some(
        ({ id, status }) => id === documentId && status === 'succeeded',
      ),
    );
    await review.editValues(scope, {
      workId,
      revision: sourceReady.work.revision,
      values: { sroContacts: '+7 495 000-01-02' },
    });
    const read = () => views.get(scope, workId);
    const start = async () => {
      const current = await read();
      return generation.startGeneration(scope, {
        workId,
        revision: current.work.revision,
        referenceDate: current.fillingContext?.referenceDate,
        correlationId: crypto.randomUUID(),
      });
    };
    const previousReleaseId = await start();
    const old = await fixture.until(input, ({ generations }) =>
      generations.some(
        ({ id, status }) => id === previousReleaseId && status === 'succeeded',
      ),
    );
    const file = old.generations.find(({ id }) => id === previousReleaseId)
      ?.files[0];
    if (!file) throw new Error('Expected the published file');
    const app = fixture.app(workspaceId, userId);
    const endpoint = `http://localhost/api/v1/workspaces/${workspaceId}/works/${workId}`;
    const download = () =>
      app.handle(
        new Request(
          `${endpoint}/generations/${String(previousReleaseId)}/files/${file.id}`,
        ),
      );
    expect((await download()).status).toBe(200);

    await fixture.withGeneratedFilePaused('read', async (readPause) => {
      const inFlight = download();
      await readPause.entered();
      await fixture.withGeneratedFilePaused('write', async (writePause) => {
        await start();
        await writePause.entered();
        const beforeRemoval = await read();
        await intake.removeDocument(scope, {
          workId,
          documentId,
          revision: (await views.get(scope, workId)).work.revision,
        });
        const blocked = await download();
        expect(blocked.status).toBe(409);
        expect(await blocked.json()).toMatchObject({
          error: { code: 'CLEANUP_PENDING' },
        });
        writePause.release();
        const cleaned = await fixture.until(
          input,
          ({ cleanupPending }) => !cleanupPending,
        );
        expect(cleaned.generations).toEqual([]);
        const events = await fixture.workHttp.works.queries.events(
          scope,
          workId,
          beforeRemoval.cursor,
        );
        expect(events.map(({ kind }) => kind)).toContain('sources.erased');
        expect(events.map(({ kind }) => kind)).not.toContain(
          'generation.file.ready',
        );
        expect(cleaned.facts.values.sroContacts).toBe('+7 495 000-01-02');
        expect((await download()).status).toBe(404);
        await fixture.rejects(
          review.editValues(scope, {
            workId,
            revision: old.work.revision,
            values: { sroContacts: '+7 495 000-03-04' },
          }),
          'REVISION_CONFLICT',
        );
        expect((await read()).facts.values.sroContacts).toBe(
          '+7 495 000-01-02',
        );
      });
      readPause.release();
      expect((await inFlight).status).toBe(404);
    });
  }, 30_000);
}
