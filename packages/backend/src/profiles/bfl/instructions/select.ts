import { hasSubmittedAttachments } from '@anyko/document-values/attachments';
import { hasEmploymentFields } from '@anyko/document-values/employment';
import { inventoryCategories } from '@anyko/document-values/inventory-layout';

import type { FieldDefinition } from '../../field-values';
import {
  instructionSections,
  instructionText,
  renderInstruction,
} from '../../instructions';
import { businessAbsenceFields } from '../evidence/business-absence';
import { isCalendarDateField, isRublesColumn } from '../fields';

import businessAbsenceMarkdown from './business-absence.md' with { type: 'text' };
import employmentMarkdown from './employment.md' with { type: 'text' };
import factsMarkdown from './facts.md' with { type: 'text' };
import obligationsMarkdown from './obligations.md' with { type: 'text' };
import attachmentsMarkdown from './property-and-attachments.md' with { type: 'text' };

const attachmentInstruction = instructionSections(attachmentsMarkdown);

export function attachmentInstructions(
  fields: readonly { key: string; columns?: readonly { key: string }[] }[],
  section?: 'property' | 'attachments',
) {
  if (!hasSubmittedAttachments(fields)) return '';
  const categorize = fields.some(
    ({ key, columns }) =>
      key === 'realEstate' && columns?.some(({ key }) => key === 'category'),
  );
  const identify = fields.some(
    ({ key, columns }) =>
      key === 'realEstate' && columns?.some(({ key }) => key === 'identifier'),
  );
  const property = [
    attachmentInstruction('real-estate'),
    categorize ? attachmentInstruction('description') : '',
    ...Object.entries(inventoryCategories).flatMap(([field, choices]) =>
      fields.some(
        ({ key, columns }) =>
          key === field && columns?.some(({ key }) => key === 'category'),
      )
        ? [
            renderInstruction(attachmentInstruction('category'), {
              field,
              categories: Object.keys(choices).join(', '),
            }),
          ]
        : [],
    ),
    identify ? attachmentInstruction('cadastral-number') : '',
    attachmentInstruction('property-details'),
  ];
  const attachments = [
    attachmentInstruction('attachment-candidates'),
    attachmentInstruction('attachment-category'),
    attachmentInstruction('debt-certificate'),
    attachmentInstruction('submitted-copies'),
  ];
  const selected =
    section === 'property'
      ? property
      : section === 'attachments'
        ? attachments
        : [...property, ...attachments];
  return selected.filter(Boolean).join(' ');
}

export function employmentInstructions(
  fields: readonly FieldDefinition[],
): string {
  if (!hasEmploymentFields(fields)) return '';
  return instructionText(employmentMarkdown);
}

const factInstruction = instructionSections(factsMarkdown);

export function factInstructions(
  fields: readonly FieldDefinition[],
  { extraction = false }: { extraction?: boolean } = {},
) {
  const keys = new Set(fields.map(({ key }) => key));
  const hasInn =
    keys.has('inn') ||
    fields.some(({ columns }) => columns.some(({ key }) => key === 'inn'));
  return [
    fields.some(({ kind }) => kind === 'rows') && factInstruction('table-rows'),
    (keys.has('previousNames') || fields.some(({ multiline }) => multiline)) &&
      factInstruction('explicit-negation'),
    keys.has('previousNames') && factInstruction('previous-names'),
    keys.has('familyDetails') && factInstruction('family'),
    keys.has('realEstate') && factInstruction('real-estate'),
    businessAbsenceInstructions(keys),
    hasInn && factInstruction('inn'),
    extraction && hasInn && factInstruction('inn-extraction'),
    keys.has('snils') && factInstruction('snils'),
    (keys.has('inn') ||
      keys.has('snils') ||
      fields.some(
        ({ key }) =>
          isCalendarDateField(key) ||
          key === 'cashOnHand' ||
          key === 'debtTotal',
      )) &&
      factInstruction('text-evidence'),
    keys.has('citizenship') && factInstruction('citizenship'),
    fields.some(({ key, columns }) =>
      columns.some(
        ({ key: column }) =>
          isRublesColumn(key, column) ||
          column === 'inn' ||
          (key === 'valuables' && column === 'amount'),
      ),
    ) && factInstruction('table-evidence'),
  ]
    .filter(Boolean)
    .join(' ');
}

export function obligationInstructions(
  fields: readonly FieldDefinition[],
): string {
  if (
    !fields.some(({ columns }) =>
      columns.some(({ key }) => key === 'debtStatus'),
    )
  )
    return '';
  return instructionText(obligationsMarkdown);
}

function businessAbsenceInstructions(keys: ReadonlySet<string>) {
  const fields = businessAbsenceFields.filter((field) => keys.has(field));
  return (
    fields.length > 0 &&
    renderInstruction(instructionText(businessAbsenceMarkdown), {
      fields: fields.join(', '),
    })
  );
}
