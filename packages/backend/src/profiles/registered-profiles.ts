import { bflProfile } from './bfl/profile';
import type { ProcessingProfile } from './processing-profile';

export const registeredProfiles: readonly ProcessingProfile[] = [bflProfile];
