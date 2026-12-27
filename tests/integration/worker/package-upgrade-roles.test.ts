import { expect, test } from 'bun:test';

import { getWorkPackageComparison } from '@anyko/contracts/works';

import { publishPackages } from '../../../packages/backend/src/modules/templates/infrastructure/publish-packages';
import { createProcessingProfiles } from '../../../packages/backend/src/runtime/processing-profiles';

import { withPilotRelease } from './support/bfl-release';

const previous = 'bfl-bankruptcy-v15';
const pilot = 'bfl-bankruptcy-v16';
const comparisonUrl = `/package-comparison?targetVersion=${pilot}`;

test('same field name with a different role requires review while contract exclusions transfer', async () => {
  const debtId = crypto.randomUUID();
  const excludedId = crypto.randomUUID();
  const cells = { name: 'Банк', contractNumber: 'Д-4', amount: '850.00' };
  const duplicate = { ...cells, contractNumber: 'Д-5' };
  const exclusion = {
    id: excludedId,
    revision: 1,
    actorId: 'fixture-lawyer',
    before: duplicate,
    after: null,
    beforePosition: 1,
    afterPosition: null,
    beforeEvidence: null,
    afterEvidence: null,
    exclusionReason: 'Дубликат договора',
  };
  await withPilotRelease(
    async ({ db, createWork }) => {
      const work = await createWork(previous);
      const original = await work.read();
      expect(
        (
          await work.request('/fields', 'PATCH', {
            revision: original.work.revision,
            values: { lastName: 'Иванов', debts: [cells] },
          })
        ).status,
      ).toBe(200);
      // A prior snapshot can contain existing row decisions even though the
      // legacy editor only accepts the whole collection.
      await db.$executeRaw`
        UPDATE "WorkFacts"
        SET payload = jsonb_set(payload, '{obligations}', ${JSON.stringify({
          debts: {
            rows: [{ id: debtId, manual: ['amount'], balanceEvidence: null }],
            history: [exclusion],
          },
        })}::jsonb)
        WHERE "workId" = ${original.work.id}
      `;

      const response = await work.request(comparisonUrl);
      expect(response.status).toBe(200);
      const comparison = getWorkPackageComparison.response.schema.parse(
        await response.json(),
      );
      expect(comparison.roles.find(({ key }) => key === 'lastName')).toEqual({
        key: 'lastName',
        transfer: 'review',
        before: { label: 'Фамилия', role: 'debtor' },
        after: { label: 'Фамилия', role: 'representative' },
        hasDecision: true,
      });
      const applied = await work.request('/upgrade', 'POST', {
        revision: comparison.revision,
        comparison: comparison.comparison,
        targetVersion: pilot,
      });
      expect(applied.status).toBe(200);
      const updated = await work.read();
      expect(updated.facts.values.lastName).toBeNull();
      expect(updated.facts.manual).not.toContain('lastName');
      expect(updated.facts.values.debts).toEqual([cells]);
      expect(updated.facts.obligations?.debts).toMatchObject({
        rows: [{ id: debtId, manual: ['amount'] }],
        history: [exclusion],
      });
    },
    {
      publish: (db) => {
        const registered = createProcessingProfiles(false);
        return publishPackages(
          db,
          registered.publications.map((description) => {
            const pack = description.package;
            return {
              description:
                pack.version === pilot
                  ? {
                      ...description,
                      package: {
                        ...pack,
                        fields: pack.fields.map((field) =>
                          field.key === 'lastName'
                            ? { ...field, role: 'representative' }
                            : field,
                        ),
                      },
                    }
                  : description,
              templateBytes: registered.resolve(pack.version).templateBytes,
            };
          }),
        );
      },
    },
  );
});
