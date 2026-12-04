import type { ProcessingProfile } from '../processing-profile';

import { bflAgentPolicy } from './agent-policy';
import { bflAnalysisPlan } from './analysis-plan';
import { bflFactPolicy } from './fact-policy';
import {
  bflPackages,
  bflTemplateAssets,
  defaultBflPackage,
  templatePlaceholderSchema,
} from './packages';

export const bflProfile = {
  id: 'bfl-bankruptcy',
  revision: '1',
  packages: bflPackages,
  availablePackages: [defaultBflPackage],
  templateAssets: bflTemplateAssets,
  templatePlaceholderSchema,
  agentPolicy: bflAgentPolicy,
  factPolicy: bflFactPolicy,
  analysisPlan: bflAnalysisPlan,
} satisfies ProcessingProfile;
