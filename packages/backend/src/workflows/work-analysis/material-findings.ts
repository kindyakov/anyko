import {
  type MaterialLocation,
  type MaterialType,
  parseMaterialFindings,
} from '../../modules/agents';
import type { DocumentAnalysis } from '../../modules/documents';
import type { ChecklistFinding } from '../../modules/works';

export interface FindingSource {
  id: string;
  ocrRevision: number;
  uploadGroupId: string | null;
  pdfOcr?: DocumentAnalysis['pdfOcr'];
  materialLocations?: readonly MaterialLocation[];
}

export function bindMaterialFindings(
  input: unknown,
  sources: readonly FindingSource[],
  materialTypes: readonly MaterialType[],
): ChecklistFinding[] {
  const sourcesById = new Map(sources.map((source) => [source.id, source]));
  const knownTypes = new Set(materialTypes.map(({ key }) => key));
  return parseMaterialFindings(input).flatMap((finding) => {
    const { documentId, page, fragmentId, requirementKey } = finding;
    const source = sourcesById.get(documentId);
    if (!source || !knownTypes.has(requirementKey)) return [];

    const location = source.materialLocations?.find(
      ({ id }) => id === fragmentId,
    );
    if (fragmentId && (!location || (page && location.page !== page)))
      return [];
    if (
      page &&
      !location &&
      !source.pdfOcr?.pages.some((entry) => entry.page === page) &&
      !source.materialLocations?.some((entry) => entry.page === page)
    )
      return [];

    const physicalPage = page ?? location?.page;
    return [
      {
        requirementKey,
        documentId,
        ocrRevision: source.ocrRevision,
        uploadGroupId: source.uploadGroupId,
        ...(physicalPage && { page: physicalPage }),
        ...(location?.block && { block: location.block }),
        ...(fragmentId && { fragmentId }),
      },
    ];
  });
}
