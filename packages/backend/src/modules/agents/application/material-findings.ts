import {
  materialFindingSchema,
  readMaterialFindingList,
} from '../../../profiles/material-findings';

export type MaterialType = { key: string; label: string };
export type ObservedMaterialFinding = ReturnType<
  typeof parseMaterialFindings
>[number] & {
  block?: number | undefined;
};
export type MaterialLocation = {
  id: string;
  page?: number | undefined;
  block?: number | undefined;
  excerpt?: string | undefined;
  imagePath?: string | undefined;
};

export function parseMaterialFindings(input: unknown) {
  return readMaterialFindingList(input, materialFindingSchema);
}
