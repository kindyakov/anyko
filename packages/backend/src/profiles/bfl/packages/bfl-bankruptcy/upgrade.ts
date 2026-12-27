import type { FieldDefinition } from '../../../fields';
import type { DocumentPackage } from '../../../template-schema';

function snapshot(field: FieldDefinition) {
  const definition: unknown = JSON.parse(JSON.stringify(field));
  return definition;
}

export function pilotUpgrade(
  previous: DocumentPackage,
  pilot: DocumentPackage,
  equal: (left: unknown, right: unknown) => boolean,
) {
  const source = new Map(
    previous.fields.map((field) => [field.key, snapshot(field)]),
  );
  const destination = new Map(
    pilot.fields.map((field) => [field.key, snapshot(field)]),
  );

  return {
    fromVersion: previous.version,
    compatible(before: FieldDefinition, after: FieldDefinition) {
      // Only carry the roles described by the author for this specific pair.
      // Shared v15 definitions retain their meaning. The pilot renames the
      // registration address and adds an empty creditor reference to debts.
      if (
        !equal(source.get(before.key), snapshot(before)) ||
        !equal(destination.get(after.key), snapshot(after))
      )
        return false;

      switch (before.key) {
        case 'registrationAddress':
          return equal({ ...before, label: 'Адрес регистрации' }, after);
        case 'debts':
        case 'businessDebts':
          return equal(before, {
            ...after,
            columns: after.columns.filter(({ key }) => key !== 'creditorRef'),
          });
        default:
          return equal(before, after);
      }
    },
  };
}
