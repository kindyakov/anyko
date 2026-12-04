import { DiagnosticError } from '@anyko/logger';

import { requirePackage } from '../modules/templates';
import { bflProfile } from '../profiles/bfl/profile';
import type { ProcessingProfile } from '../profiles/processing-profile';
import { registeredProfiles } from '../profiles/registered-profiles';

const technicalPackage = requirePackage('technical-document-v1');
const technicalProfile: ProcessingProfile = {
  id: technicalPackage.id,
  revision: bflProfile.revision,
  packages: [technicalPackage],
  availablePackages: [],
  templateAssets: [],
  templatePlaceholderSchema: bflProfile.templatePlaceholderSchema,
  agentPolicy: bflProfile.agentPolicy,
  factPolicy: bflProfile.factPolicy,
  analysisPlan: () => undefined,
};

const byPackageVersion = new Map<string, ProcessingProfile>();
for (const profile of [...registeredProfiles, technicalProfile]) {
  for (const { version } of profile.packages) {
    if (byPackageVersion.has(version)) {
      throw new Error('DUPLICATE_PROCESSING_PROFILE_PACKAGE');
    }
    byPackageVersion.set(version, profile);
  }
}

export function requireProcessingProfile(version: string): ProcessingProfile {
  const profile = byPackageVersion.get(version);
  if (!profile)
    throw new DiagnosticError({
      code: 'PACKAGE_NOT_FOUND',
      message: 'Для версии пакета отсутствует профиль обработки.',
      operation: 'profiles.requireProcessingProfile',
    });
  return profile;
}

export function resolveFactPolicy(version: string) {
  return requireProcessingProfile(version).factPolicy;
}
