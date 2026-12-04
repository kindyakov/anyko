import { createFactsSchema } from '../work-facts';

import { emptyFieldValues, fieldKeySchema, fieldValuesSchema } from './fields';
import { candidateSchema } from './schemas';

export const factsSchema = createFactsSchema({
  fieldKeySchema,
  fieldValuesSchema,
  emptyFieldValues,
  candidateSchema,
});
