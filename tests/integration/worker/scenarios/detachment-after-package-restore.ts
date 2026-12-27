import { expect, test } from 'bun:test';

import { brandDocumentId } from '../../../../packages/backend/src/platform/ids';
import { memberScope } from '../../../../packages/backend/tests/support/scope';

import type { DraftHistoryFixture } from './draft-history';

export function registerDetachmentAfterPackageRestore(
  fixture: DraftHistoryFixture,
) {
  test('pilot detachment preserves cross-package history without restoring a revoked balance', async () => {
    const previous = 'bfl-bankruptcy-v15';
    const pilot = 'bfl-bankruptcy-v16';
    const input = await fixture.createWork(previous);
    const { workspaceId, workId } = input;
    const userId = await fixture.createLawyer(workspaceId);
    const scope = memberScope(workspaceId, userId);
    const { intake, review, views } = fixture.workHttp;
    const quote = 'Справка А-101. Остаток по договору 145 006,47 руб.';
    const phone = '+7 495 000-01-02';
    const ref = { workId };
    const read = () => views.get(scope, workId);
    await fixture.withModelFixtures(async (install) => {
      install({
        parse: () =>
          Promise.resolve({
            markdown: quote,
            processorVersion: 'fixture',
            images: [],
            fragmentCatalog: {
              version: 1,
              truncated: false,
              fragments: [
                {
                  id: 'p1.b1',
                  kind: 'text',
                  origin: 'native',
                  text: quote,
                  position: { type: 'pdf', page: 1 },
                },
              ],
            },
          }),
      });
      const documentId = brandDocumentId((await fixture.upload(input)).id);
      const ready = await fixture.until(input, ({ documents }) =>
        documents.some(
          ({ id, status }) => id === documentId && status === 'succeeded',
        ),
      );
      await review.editValues(scope, {
        ...ref,
        revision: ready.work.revision,
        values: { sroContacts: phone },
      });
      const beforeUpgrade = await read();
      const confirmation = await review.comparePackage(scope, {
        ...ref,
        targetVersion: pilot,
      });
      await review.upgradePackage(scope, {
        ...ref,
        revision: confirmation.revision,
        comparison: confirmation.comparison,
        targetVersion: pilot,
        correlationId: crypto.randomUUID(),
      });
      const upgraded = await read();
      await review.editValues(scope, {
        ...ref,
        revision: upgraded.work.revision,
        values: {},
        obligations: {
          debts: [
            {
              id: crypto.randomUUID(),
              cells: {
                name: 'Банк',
                contractNumber: 'А-101',
                amount: '145006.47',
                amountDate: '18.11.2026',
              },
              balanceEvidence: { documentId, revision: 1, fragmentId: 'p1.b1' },
            },
          ],
        },
      });
      const withDebt = await read();
      await review.restoreRevision(scope, {
        ...ref,
        revision: withDebt.work.revision,
        targetRevision: beforeUpgrade.work.revision,
      });
      expect((await read()).work.packageVersion).toBe(previous);
      expect(
        await intake.removalImpact(scope, { ...ref, documentId }),
      ).toMatchObject({
        preservesDraft: true,
      });
      await fixture.rejects(
        intake.removeDocument(scope, { ...ref, documentId }),
        'INVALID_WORK_INPUT',
      );
      await intake.removeDocument(scope, {
        ...ref,
        documentId,
        revision: (await read()).work.revision,
      });
      const cleaned = await fixture.until(
        input,
        ({ cleanupPending }) => !cleanupPending,
      );
      expect(cleaned.facts.values.sroContacts).toBe(phone);
      const history = await review.revisions(scope, {
        ...ref,
        page: 1,
        pageSize: 10,
      });
      expect(
        history.items.some(
          ({ revision }) => revision === withDebt.work.revision,
        ),
      ).toBe(true);
      expect(JSON.stringify(history)).not.toContain('145006.47');

      await review.restoreRevision(scope, {
        ...ref,
        revision: cleaned.work.revision,
        targetRevision: withDebt.work.revision,
      });
      const restored = await read();
      expect(restored.work.packageVersion).toBe(pilot);
      expect(restored.facts.values.sroContacts).toBe(phone);
      expect(restored.facts.values.debts).toMatchObject([
        { contractNumber: 'А-101', amount: null, amountDate: null },
      ]);
    });
  }, 30_000);
}
