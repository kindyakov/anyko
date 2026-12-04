import { hasEmploymentFields } from '@anyko/document-values/employment';

import type { AgentPolicy } from '../agent-policy';
import {
  instructionSections,
  instructionText,
  renderInstruction,
} from '../instructions';

import chatEmploymentMarkdown from './instructions/chat-employment.md' with { type: 'text' };
import chatMarkdown from './instructions/chat.md' with { type: 'text' };
import checklistMarkdown from './instructions/checklist.md' with { type: 'text' };
import extractionMarkdown from './instructions/extraction.md' with { type: 'text' };
import filledFieldReviewMarkdown from './instructions/filled-field-review.md' with { type: 'text' };
import reconciliationMarkdown from './instructions/reconciliation.md' with { type: 'text' };
import {
  attachmentInstructions,
  employmentInstructions,
  factInstructions,
  obligationInstructions,
} from './instructions/select';

const extractionInstruction = instructionSections(extractionMarkdown);

export const bflAgentPolicy: AgentPolicy = {
  extraction(fields, { fieldValues, quotes, documentId }) {
    return renderInstruction(extractionInstruction('system'), {
      fields: JSON.stringify(fields),
      fieldValues,
      fieldRules: factInstructions(fields, { extraction: true }),
      obligations: obligationInstructions(fields),
      employment: employmentInstructions(fields),
      attachments: attachmentInstructions(fields),
      documentId,
      quotes,
    });
  },
  extractionSource({ documentId, text, visuals }) {
    return renderInstruction(extractionInstruction('source'), {
      documentId,
      text,
      visuals: JSON.stringify(visuals),
    });
  },
  reconciliation(fields, { fieldValues, quotes }) {
    const fieldLabels = Object.fromEntries(
      fields.map(({ key, label }) => [key, label]),
    );
    const profileInstructions = factInstructions(fields);
    return renderInstruction(instructionText(reconciliationMarkdown), {
      fieldValues,
      quotes,
      fields: JSON.stringify(fieldLabels),
      obligations: obligationInstructions(fields),
      employment: employmentInstructions(fields),
      attachments: attachmentInstructions(fields),
      fieldRules: profileInstructions ? ' ' + profileInstructions : '',
    });
  },
  chat(fields) {
    return renderInstruction(instructionText(chatMarkdown), {
      employment: hasEmploymentFields(fields)
        ? instructionText(chatEmploymentMarkdown)
        : '',
    });
  },
  checklist: instructionText(checklistMarkdown),
  filledFieldReview: instructionText(filledFieldReviewMarkdown),
  lookups: {
    chat: ['court', 'creditor'],
    reconciliation: ['court', 'creditor'],
  },
};
