import { postalLookupAddress } from '@anyko/document-values/statement-layout';

import type { FactsModule } from '../../modules/facts';
import {
  type PostalCodeLookup,
  WorkError,
  type WorksModule,
} from '../../modules/works';
import type { WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';
import type { ResolveWorkPackage } from '../work-package';

export const lookupPostalCode =
  (deps: {
    works: WorksModule;
    facts: FactsModule;
    postalCodeLookup: PostalCodeLookup;
    resolvePackage: ResolveWorkPackage;
  }) =>
  async (
    scope: WorkspaceScope,
    workId: WorkId,
    revision: number,
    correlationId?: string,
  ) => {
    scope.require('works.edit');
    const readWork = async () => {
      const work = await deps.works.queries.find(scope, workId);
      if (!work) throw new WorkError('NOT_FOUND');
      return work;
    };
    const changed = { status: 'addressChanged' as const };
    const work = await readWork();
    if (work.revision !== revision) return changed;
    const { fields } = deps.resolvePackage(work.packageVersion).description;
    const { values } = await deps.facts.queries.get(scope, workId, fields);
    const address = postalLookupAddress(values);
    if (!address) return { status: 'missingAddress' as const };
    if ((await readWork()).revision !== revision) return changed;
    const result = await deps.postalCodeLookup(address, correlationId);
    return (await readWork()).revision === revision ? result : changed;
  };
