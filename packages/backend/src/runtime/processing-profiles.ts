import { bflFactPolicy } from '../profiles/bfl/fact-policy';
import type { ProcessingProfile } from '../profiles/processing-profile';
import { registeredProfiles } from '../profiles/registered-profiles';

const byPackageVersion = new Map<string, ProcessingProfile>();
for (const profile of registeredProfiles) {
  for (const { version } of profile.packages) {
    if (byPackageVersion.has(version)) {
      throw new Error('DUPLICATE_PROCESSING_PROFILE_PACKAGE');
    }
    byPackageVersion.set(version, profile);
  }
}

export function resolveProcessingProfile(
  version: string,
): ProcessingProfile | undefined {
  return byPackageVersion.get(version);
}

export function resolveFactPolicy(version: string) {
  return resolveProcessingProfile(version)?.factPolicy ?? bflFactPolicy;
}
