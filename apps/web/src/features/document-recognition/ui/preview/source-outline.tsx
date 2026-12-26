import type { DocumentFragment } from '@anyko/contracts/documents';

type Positioned = Extract<
  DocumentFragment['position'],
  { type: 'pdf' | 'raster' }
>;
export type SourceBounds = NonNullable<Positioned['bbox']>;

export function SourceOutline({ bounds }: { bounds: SourceBounds }) {
  const [left, top, right, bottom] = bounds;
  return (
    <span
      role="img"
      aria-label="Область фрагмента"
      className="pointer-events-none absolute border-2 border-rose-600 bg-rose-500/15"
      style={{
        left: `${String(left * 100)}%`,
        top: `${String(top * 100)}%`,
        width: `${String((right - left) * 100)}%`,
        height: `${String((bottom - top) * 100)}%`,
      }}
    />
  );
}
