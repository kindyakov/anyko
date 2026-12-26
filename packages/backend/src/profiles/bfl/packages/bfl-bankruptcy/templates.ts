import { documentPackageSchema } from '../../../template-schema';

import creditors from './templates/creditors-v5.json';
import inventory from './templates/inventory-v4.json';
import statement from './templates/statement-v14.json';
import { transactionWording } from './wording/statement';

export const pilotAddressParts: readonly string[] = [
  'postalCode',
  'region',
  'district',
  'city',
  'locality',
  'street',
  'house',
  'building',
  'apartment',
];

export const pilotDocuments = documentPackageSchema.shape.documents.parse(
  [statement, inventory, creditors].map(({ filling, ...template }) => ({
    ...template,
    filling: {
      ...filling,
      functionId: 'bfl-v2',
      ...(filling.layout === 'statement' && { transactionWording }),
    },
  })),
);

export const bflPilotAssets = new Map(
  pilotDocuments.map(({ version, checksum }) => [
    version,
    {
      filename: `bfl-bankruptcy/${version.replace(/^bfl-/u, '')}.docx`,
      checksum,
    },
  ]),
);
