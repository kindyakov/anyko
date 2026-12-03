import type { AgentPolicy } from './agent-policy';
import type { AnalysisPlan } from './analysis-plan';
import type { FieldDefinition } from './field-values';

export interface ProcessingProfile {
  readonly id: string;
  readonly revision: string;
  readonly packages: readonly { version: string }[];
  readonly availablePackages: readonly { version: string }[];
  readonly templateAssets: readonly {
    version: string;
    path: string;
    checksum: string;
  }[];
  readonly agentPolicy: AgentPolicy;
  analysisPlan(
    version: string,
    fields: readonly FieldDefinition[],
  ): AnalysisPlan | undefined;
}
