import { FileWarning } from 'lucide-react';

import type { DocumentFragment } from '@anyko/contracts/documents';

import type { documentSourceQueryOptions } from '../api/queries';

import { DocxOriginal } from './docx-original';
import { PdfOriginal } from './preview/pdf-original';
import type { ScrollSource } from './preview/scroll-sync';
import { SourceOutline } from './preview/source-outline';

export function documentKind(filename: string) {
  const extension = /\.([a-z0-9]+)$/i.exec(filename)?.[1]?.toLowerCase();
  if (extension === 'pdf') return 'pdf';
  if (extension === 'docx') return 'docx';
  if (extension === 'heic' || extension === 'heif') return 'heif';
  if (extension === 'tif' || extension === 'tiff') return 'tiff';
  if (extension && ['jpg', 'jpeg', 'png', 'webp', 'avif'].includes(extension))
    return 'image';
  return 'other';
}

export function DocumentOriginal({
  filename,
  source,
  resultImages,
  imageUrl,
  page,
  fragment,
  orderedBlocks,
  split,
  onScrollSource,
  sourceQuery,
}: {
  filename: string;
  source: string;
  resultImages: readonly { path: string }[] | undefined;
  imageUrl: (index: number) => string;
  page: number;
  fragment?: DocumentFragment | undefined;
  orderedBlocks?: boolean | undefined;
  split: boolean;
  onScrollSource: (source: ScrollSource | null) => void;
  sourceQuery: ReturnType<typeof documentSourceQueryOptions>;
}) {
  const kind = documentKind(filename);
  if (kind === 'docx')
    return (
      <DocxOriginal
        filename={filename}
        query={sourceQuery}
        onScrollSource={onScrollSource}
        fragment={fragment}
        orderedBlocks={orderedBlocks}
      />
    );
  const raster =
    fragment?.position.type === 'raster' ? fragment.position : undefined;
  const previewIndex =
    raster || kind === 'heif' || kind === 'tiff'
      ? resultImages?.findIndex(
          ({ path }) =>
            path === (fragment?.imagePath ?? 'images/anyko-source-000.jpg'),
        )
      : undefined;
  const image =
    previewIndex !== undefined && previewIndex >= 0
      ? imageUrl(previewIndex)
      : kind === 'image'
        ? source
        : undefined;
  if (image)
    return (
      <div className="grid min-h-full place-items-center p-4">
        <div className="relative max-w-full">
          <img
            src={image}
            alt={
              raster
                ? `Оригинал: ${filename}, кадр ${String(raster.frame)}`
                : `Оригинал: ${filename}`
            }
            className="animate-fade block max-w-full rounded-lg shadow-[0_20px_60px_-20px_#000]"
          />
          {raster?.bbox && previewIndex !== undefined && previewIndex >= 0 && (
            <SourceOutline bounds={raster.bbox} />
          )}
        </div>
      </div>
    );
  if (kind === 'pdf') {
    if (split || fragment?.position.type === 'pdf')
      return (
        <PdfOriginal
          initialPage={page}
          bounds={
            fragment?.position.type === 'pdf'
              ? fragment.position.bbox
              : undefined
          }
          query={sourceQuery}
          onScrollSource={onScrollSource}
        />
      );
    return (
      <iframe
        src={source}
        title={`Оригинал: ${filename}`}
        className="animate-fade block size-full rounded-xl bg-white"
      />
    );
  }
  return (
    <div className="grid min-h-full place-items-center p-6 text-center">
      <div className="max-w-sm">
        <span className="mx-auto grid size-14 place-items-center rounded-2xl border border-white/10 bg-white/[0.03] text-zinc-400">
          <FileWarning size={24} />
        </span>
        <p className="mt-4 font-medium">
          {kind === 'heif' || kind === 'tiff'
            ? 'Предпросмотр пока недоступен'
            : 'Браузер не показывает этот формат'}
        </p>
        <p className="text-muted mt-2 text-sm leading-6">
          {kind === 'heif' || kind === 'tiff'
            ? 'Предпросмотр появится после обработки. Оригинал можно скачать.'
            : 'Откройте оригинал в отдельной вкладке или сверяйтесь с распознанным текстом.'}
        </p>
      </div>
    </div>
  );
}
