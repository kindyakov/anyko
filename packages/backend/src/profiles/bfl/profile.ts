import type { ProcessingProfile } from '../processing-profile';

import { bflAgentPolicy } from './agent-policy';
import { bflAnalysisPlan } from './analysis-plan';
import { bflPackages, bflTemplateAssets, defaultBflPackage } from './packages';

export const bflProfile = {
  id: 'bfl-bankruptcy',
  revision: '1',
  packages: bflPackages,
  availablePackages: [defaultBflPackage],
  templateAssets: bflTemplateAssets,
  agentPolicy: bflAgentPolicy,
  analysisPlan: bflAnalysisPlan,
} satisfies ProcessingProfile;
