import type { FieldValues } from '@anyko/contracts/catalog';
import { templateSignerName } from '@anyko/document-values/template-projection';

export function renderSigner(
  values: FieldValues,
  modern: boolean | undefined,
  suffix: string,
  index: number,
) {
  return (
    <span key={index} aria-label="Фамилия и инициалы подписанта">
      {templateSignerName(values, modern)}
      {suffix}
    </span>
  );
}

export function renderStatementSignature(
  text: string,
  values: FieldValues,
  modern = false,
) {
  const signature =
    /^_{3,}\s+(?:\{signerName\}|\{lastName\} \{firstName\} \{middleName\})$/;
  if (!signature.test(text)) return null;
  const name = templateSignerName(values, modern);
  return (
    <span className="inline-flex w-full max-w-[19rem] items-baseline gap-2 text-right indent-0 whitespace-nowrap">
      <span
        aria-hidden
        className="mb-[0.1em] min-w-4 flex-1 self-end border-b border-current"
      />
      <span
        aria-label="Фамилия и инициалы подписанта"
        title={name}
        className="min-w-0 truncate"
      >
        {name}
      </span>
    </span>
  );
}
