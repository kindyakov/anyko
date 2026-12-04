import type { z } from 'zod';

import type { AgentPolicy } from './agent-policy';
import type { AnalysisPlan } from './analysis-plan';
import type { FactPolicy } from './fact-policy';
import type { FieldDefinition } from './field-values';
import type { DocumentPackage, TemplatePlaceholder } from './package-schema';

export interface ProcessingProfile {
  readonly id: string;
  readonly revision: string;
  readonly packages: readonly DocumentPackage[];
  readonly availablePackages: readonly DocumentPackage[];
  readonly templatePlaceholderSchema: z.ZodType<TemplatePlaceholder>;
  readonly templateAssets: readonly {
    version: string;
    path: string;
    checksum: string;
  }[];
  readonly agentPolicy: AgentPolicy;
  readonly factPolicy: FactPolicy;
  analysisPlan(
    version: string,
    fields: readonly FieldDefinition[],
  ): AnalysisPlan | undefined;
}
