import type { DocumentFragment } from '@anyko/contracts/documents';

export type SourceSelection = {
  revision?: number | undefined;
  fragmentId?: string | undefined;
  imagePath?: string | undefined;
  quote?: string | undefined;
};

const comparable = (text: string) => text.replace(/\s+/gu, ' ').trim();

export function findFragment(
  fragments: readonly DocumentFragment[],
  selection: SourceSelection | undefined,
  page: number | undefined,
) {
  if (selection?.fragmentId) {
    return fragments.find(({ id }) => id === selection.fragmentId);
  }
  const candidates =
    page === undefined
      ? fragments
      : fragments.filter(
          ({ position }) => position.type === 'pdf' && position.page === page,
        );
  if (selection?.imagePath) {
    const images = candidates.filter(
      ({ imagePath, kind }) =>
        imagePath === selection.imagePath &&
        (kind === 'image' || kind === 'table'),
    );
    if (images.length === 1) return images[0];
  }
  if (selection?.quote) {
    const quote = comparable(selection.quote);
    if (quote) {
      const matches = candidates.filter(
        ({ text, rows }) =>
          (text && comparable(text).includes(quote)) ||
          rows?.some((row) =>
            comparable(row.map((cell) => cell.text).join(' ')).includes(quote),
          ),
      );
      if (matches.length === 1) return matches[0];
    }
    return;
  }
  return candidates[0];
}
