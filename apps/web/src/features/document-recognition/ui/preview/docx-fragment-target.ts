import type { DocumentFragment } from '@anyko/contracts/documents';

const comparable = (text: string) => text.replace(/\s/gu, '');

export function docxFragmentTarget(
  root: HTMLElement,
  fragment: DocumentFragment,
  isOrdered: boolean,
) {
  const place = fragment.position;
  if (place.type !== 'docx') return;
  const blocks = Array.from(
    root.querySelectorAll<HTMLElement>(
      'section.docx > article > :is(p, table)',
    ),
  );
  const indexed = isOrdered ? blocks[place.block - 1] : undefined;
  if (place.visual) return indexed?.querySelectorAll('img')[place.visual - 1];
  if (fragment.kind === 'gap') return;
  const text =
    fragment.text ??
    fragment.rows?.flatMap((row) => row.map((cell) => cell.text)).join('');
  if (!text) return;
  const matches = (block: HTMLElement) =>
    comparable(block.textContent).startsWith(comparable(text)) &&
    (fragment.kind === 'table'
      ? block.tagName === 'TABLE'
      : block.tagName === 'P');
  if (indexed && matches(indexed)) return indexed;
  const candidates = blocks.filter(matches);
  if (candidates.length === 1) return candidates[0];
}
