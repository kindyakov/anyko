import type { DocumentResultView } from '@anyko/backend/documents';

export function presentDocumentResult(
  result: DocumentResultView,
  imageUrl: (index: string) => string,
) {
  return {
    markdown: result.markdown,
    processorVersion: result.processorVersion,
    revision: result.revision,
    ...(result.fragmentCatalog && { fragmentCatalog: result.fragmentCatalog }),
    images: result.images.map(({ path, index }) => ({
      path,
      url: imageUrl(String(index)) + `?revision=${String(result.revision)}`,
    })),
  };
}
