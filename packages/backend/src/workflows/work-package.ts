import type { TemplateContext } from '@anyko/document-values/template-filling';

import type { MaterialType } from '../modules/agents';
import type { DocumentPackage } from '../modules/templates';
import type { FactPolicy } from '../profiles/fact-policy';
import type { FieldDefinition, FieldValues } from '../profiles/fields';
import type {
  PackageDescription,
  PackagePublication,
} from '../profiles/package-description';

import type { WorkAnalysisDefinition } from './work-analysis/definition';

export interface WorkPackage {
  profile: { id: string; revision: string };
  description: DocumentPackage;
  publication?: PackagePublication;
  upgrade?: {
    fromVersion: string;
    compatible(before: FieldDefinition, after: FieldDefinition): boolean;
  };
  requiresFillingPreview: boolean;
  authoring?: PackageDescription['authoring'];
  analysis: WorkAnalysisDefinition;
  factPolicy?: FactPolicy | undefined;
  materialChecklist?: {
    types: readonly MaterialType[];
  };
  templateBytes: (templateVersion: string) => Uint8Array;
  templateData(
    values: FieldValues,
    template: DocumentPackage['documents'][number],
    context: TemplateContext | string,
  ): FieldValues;
}

export type ResolveWorkPackage = (version: string) => WorkPackage;

export function packageUpgradeTargets(
  current: DocumentPackage,
  available: readonly DocumentPackage[],
  resolve: ResolveWorkPackage,
) {
  return available.filter(
    ({ id, version }) =>
      id === current.id &&
      resolve(version).upgrade?.fromVersion === current.version,
  );
}
