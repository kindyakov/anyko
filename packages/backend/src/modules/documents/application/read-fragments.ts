import { DocumentError } from '../errors';
import type { InternalDocumentRef } from '../index';

import type { DocumentDeps } from './ports';
import { readArtifact } from './read-artifact';

export const readFragment = (deps: Pick<DocumentDeps, 'store' | 'storage'>) => {
  const artifact = readArtifact(deps);
  return async (
    input: InternalDocumentRef & { revision: number; fragmentId: string },
  ) => {
    const { result } = await artifact(input);
    const fragment = result.fragmentCatalog?.fragments.find(
      ({ id }) => id === input.fragmentId,
    );
    if (!fragment) throw new DocumentError('NOT_FOUND');
    return fragment;
  };
};
