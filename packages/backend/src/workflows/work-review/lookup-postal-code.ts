import { postalLookupAddress } from '@anyko/document-values/statement-layout';

import type { FactsModule } from '../../modules/facts';
import {
  type PostalCodeLookup,
  WorkError,
  type WorksModule,
} from '../../modules/works';
import type { WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';

export const lookupPostalCode =
  (deps: {
    works: WorksModule;
    facts: FactsModule;
    postalCodeLookup: PostalCodeLookup;
  }) =>
  async (scope: WorkspaceScope, workId: WorkId, revision: number) => {
    scope.require('works.edit');
    const currentRevision = async () => {
      const work = await deps.works.queries.find(scope, workId);
      if (!work) throw new WorkError('NOT_FOUND');
      return work.revision;
    };
    const changed = { status: 'addressChanged' as const };
    if ((await currentRevision()) !== revision) return changed;
    const { values } = await deps.facts.queries.get(scope, workId);
    const address = postalLookupAddress(values);
    if (!address) return { status: 'missingAddress' as const };
    if ((await currentRevision()) !== revision) return changed;
    const result = await deps.postalCodeLookup(address);
    return (await currentRevision()) === revision ? result : changed;
  };
