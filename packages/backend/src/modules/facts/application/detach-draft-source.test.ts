import { expect, test } from 'bun:test';

import { emptyFacts, type FactsStore, type WorkFacts } from '..';
import { memberScope } from '../../../../tests/support/scope';
import { brandWorkId } from '../../../platform/ids';
import { bflFactPolicy } from '../../../profiles/bfl/fact-policy';
import { bflPackageDescriptions } from '../../../profiles/bfl/package-descriptions';
import { pilotBflVersion } from '../../../profiles/bfl/packages/bfl-bankruptcy/versions/v16';
import { createFactsModule } from '../module';

const pack = bflPackageDescriptions.find(
  ({ package: { version } }) => version === pilotBflVersion,
);
if (!pack) throw new Error('BFL_PILOT_NOT_REGISTERED');
const { fields } = pack.package;
let id = 0;
const fixtureId = () =>
  '01900000-0000-7000-8000-' + String(++id).padStart(12, '0');
const workspaceId = fixtureId();
const workId = brandWorkId(fixtureId());
const sourceA = fixtureId();
const sourceB = fixtureId();
const fragmentId = 'p1.b1';
const reference = (documentId: string) => ({
  documentId,
  revision: 1,
  fragmentId,
});
const quote = (documentId: string, text: string) => ({
  documentId,
  imagePath: null,
  quote: text,
  fragment: { id: fragmentId, revision: 1 },
});

function savedDraft(initial: WorkFacts) {
  let payload = initial;
  const store: FactsStore = {
    get: () => Promise.resolve(payload),
    save(_workspace, _work, facts) {
      payload = facts;
      return Promise.resolve();
    },
    erase: () => Promise.reject(new Error('Unexpected erase')),
  };
  const facts = createFactsModule({
    store,
    storeFor: () => store,
    newId: () => fixtureId(),
  });
  return async (documentId: string) => {
    await facts.internal.detachDraftSource(
      { workspaceId, workId, packageVersion: pilotBflVersion },
      documentId,
      () => ({
        fields,
        policy: bflFactPolicy,
      }),
    );
    return facts.queries.get(memberScope(workspaceId), workId, fields);
  };
}

test('removing a legacy candidate after package upgrade preserves independent tracked rows', async () => {
  const legacy = {
    name: 'Банк из отозванной справки',
    contractNumber: 'A',
    amount: '14000.00',
  };
  const manual = {
    name: 'Банк введён вручную',
    contractNumber: 'B',
    amount: '8000.00',
  };
  const confirmed = {
    name: 'Банк из доступной справки',
    contractNumber: 'C',
    amount: '6000.00',
  };
  const detach = savedDraft({
    ...emptyFacts(fields),
    values: { debts: [legacy, manual, confirmed] },
    candidates: [
      {
        field: 'debts',
        value: [legacy],
        evidence: [quote(sourceA, legacy.name)],
      },
    ],
    obligations: {
      debts: {
        history: [],
        rows: [
          { id: 'legacy-1', manual: [], balanceEvidence: null },
          {
            id: fixtureId(),
            manual: ['name', 'contractNumber', 'amount'],
            balanceEvidence: null,
          },
          {
            id: fixtureId(),
            manual: [],
            balanceEvidence: null,
            cellEvidence: {
              name: [reference(sourceB)],
              contractNumber: [reference(sourceB)],
              amount: [reference(sourceB)],
            },
          },
        ],
      },
    },
  });
  const result = await detach(sourceA);
  expect(result.values.debts).toEqual([manual, confirmed]);
  expect(result.candidates).toEqual([]);
  expect(result.obligations?.debts?.rows[1]?.cellEvidence?.amount).toEqual([
    reference(sourceB),
  ]);
});

test('removing cell evidence keeps the same balance chosen from a second source', async () => {
  const cells = {
    name: 'Банк',
    contractNumber: 'B',
    amount: '700.00',
    amountDate: '01.12.2026',
  };
  const detach = savedDraft({
    ...emptyFacts(fields),
    values: { debts: [cells] },
    obligations: {
      debts: {
        history: [],
        rows: [
          {
            id: fixtureId(),
            manual: ['name', 'contractNumber', 'amount', 'amountDate'],
            balanceEvidence: reference(sourceB),
            cellEvidence: { amount: [reference(sourceA)] },
          },
        ],
      },
    },
  });
  const first = await detach(sourceA);
  expect(first.values.debts).toEqual([cells]);
  expect(first.obligations?.debts?.rows[0]).toMatchObject({
    manual: ['name', 'contractNumber', 'amount', 'amountDate'],
    balanceEvidence: reference(sourceB),
  });
  expect(first.obligations?.debts?.rows[0]?.cellEvidence).toBeUndefined();
  expect((await detach(sourceB)).values.debts).toEqual([
    { ...cells, amount: null, amountDate: null },
  ]);
});

test('a resolved question protects provenance of the decision still in the draft', async () => {
  const detach = savedDraft({
    ...emptyFacts(fields),
    values: { firstName: 'Анатолий', lastName: 'Тестов' },
    manual: ['firstName', 'lastName'],
    questions: [
      { field: 'firstName', proposed: 'Иван' },
      { field: 'lastName', proposed: 'Тестов' },
    ].map(({ field, proposed }) => ({
      id: fixtureId(),
      runId: fixtureId(),
      field,
      proposed,
      explanation: 'Сверено по источнику.',
      evidence: [quote(sourceA, proposed)],
      previous: null,
      previousEvidence: [],
      resolved: true,
      resolution: 'apply',
    })),
  });
  const result = await detach(sourceA);
  expect(result.values).toMatchObject({
    firstName: 'Анатолий',
    lastName: null,
  });
  expect(result.questions).toEqual([]);
});

test.each([false, true])(
  'removing an independent source keeps the whole joint proof and any other independent proof (%s)',
  async (withAdditionalProof) => {
    const sourceC = fixtureId();
    const sourceD = fixtureId();
    const cell = { name: 'Банк', contractNumber: 'C-003', amount: '700.00' };
    const detach = savedDraft({
      ...emptyFacts(fields),
      values: { debts: [cell] },
      obligations: {
        debts: {
          history: [],
          rows: [
            {
              id: fixtureId(),
              manual: ['name', 'contractNumber'],
              balanceEvidence: null,
              cellEvidence: {
                amount: [
                  reference(sourceA),
                  reference(sourceB),
                  { ...reference(sourceC), independent: true },
                  ...(withAdditionalProof
                    ? [{ ...reference(sourceD), independent: true as const }]
                    : []),
                ],
              },
            },
          ],
        },
      },
    });
    const readSources = (snapshot: WorkFacts) =>
      snapshot.obligations?.debts?.rows[0]?.cellEvidence?.amount?.map(
        ({ documentId }) => documentId,
      );
    const withoutC = await detach(sourceC);
    expect(withoutC.values.debts).toEqual([cell]);
    expect(readSources(withoutC)).toEqual(
      withAdditionalProof ? [sourceA, sourceB, sourceD] : [sourceA, sourceB],
    );
    const withoutA = await detach(sourceA);
    if (withAdditionalProof) {
      expect(withoutA.values.debts).toEqual([cell]);
      expect(readSources(withoutA)).toEqual([sourceD]);
      expect((await detach(sourceD)).values.debts).toEqual([
        { ...cell, amount: null },
      ]);
    } else {
      expect(withoutA.values.debts).toEqual([{ ...cell, amount: null }]);
      expect(readSources(withoutA)).toBeUndefined();
    }
  },
);

test('one unmarked fragment does not become an independent proof after a source disappears', async () => {
  const cell = { name: 'Банк', amount: '700.00' };
  const detach = savedDraft({
    ...emptyFacts(fields),
    values: { debts: [cell] },
    obligations: {
      debts: {
        history: [],
        rows: [
          {
            id: fixtureId(),
            manual: ['name'],
            balanceEvidence: null,
            cellEvidence: {
              amount: [
                reference(sourceA),
                { ...reference(sourceB), independent: true },
              ],
            },
          },
        ],
      },
    },
  });
  const result = await detach(sourceB);
  expect(result.values.debts).toEqual([{ name: 'Банк', amount: null }]);
  expect(result.obligations?.debts?.rows[0]?.cellEvidence).toBeUndefined();
});

test('removing a legacy name preserves the separately supported cells of the same obligation', async () => {
  const legacy = {
    name: 'Банк из отозванной справки',
    contractNumber: 'A',
    amount: '14000.00',
  };
  const revised = {
    ...legacy,
    contractNumber: 'B',
    amount: '8000.00',
    amountDate: '01.12.2026',
    creditorRef: 'legacy-bank',
  };
  const detach = savedDraft({
    ...emptyFacts(fields),
    values: { debts: [revised] },
    candidates: [
      {
        field: 'debts',
        value: [legacy],
        evidence: [quote(sourceA, legacy.name)],
      },
    ],
    obligations: {
      debts: {
        history: [],
        rows: [
          {
            id: 'legacy-1',
            manual: ['contractNumber', 'amount', 'amountDate', 'creditorRef'],
            balanceEvidence: reference(sourceB),
          },
        ],
      },
    },
  });
  const withoutName = await detach(sourceA);
  expect(withoutName.values.debts).toEqual([
    { ...revised, name: null, creditorRef: null },
  ]);
  expect(withoutName.obligations?.debts?.rows[0]).toMatchObject({
    id: 'legacy-1',
    balanceEvidence: reference(sourceB),
  });
  expect((await detach(sourceB)).values.debts).toEqual([
    {
      ...revised,
      name: null,
      creditorRef: null,
      amount: null,
      amountDate: null,
    },
  ]);
});
