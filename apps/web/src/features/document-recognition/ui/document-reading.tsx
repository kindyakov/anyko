import type { UseQueryResult } from '@tanstack/react-query';
import { RotateCw } from 'lucide-react';

import type {
  DocumentFragment,
  documentResultSchema,
} from '@anyko/contracts/documents';
import { Button, Notice, Skeleton } from '@anyko/ui';

import { ApiError } from '@/lib/api/errors';

import { FragmentsPanel } from './preview/fragments-panel';
import { ResultPreview } from './result-preview';
import { DocumentRetryButton } from './retry-button';

function PaperSkeleton() {
  return (
    <div
      className="mx-auto w-full max-w-[860px] rounded-sm bg-white/[0.04] p-10"
      aria-hidden
    >
      <Skeleton className="h-7 w-2/3" />
      {[90, 100, 84, 96, 70, 100, 88, 60].map((width, index) => (
        <Skeleton
          key={index}
          className={`mt-4 h-3.5 ${width === 100 ? 'w-full' : width > 85 ? 'w-11/12' : width > 65 ? 'w-3/4' : 'w-1/2'}`}
        />
      ))}
    </div>
  );
}

export function DocumentReading({
  result,
  failure,
  retryDisabled,
  onRetry,
  exact,
  markdown,
  fragment,
  onSelect,
}: {
  result: UseQueryResult<ReturnType<typeof documentResultSchema.parse>>;
  failure: string | undefined;
  retryDisabled: boolean;
  onRetry: () => void;
  exact: boolean;
  markdown: boolean;
  fragment: DocumentFragment | undefined;
  onSelect: (id: string) => void;
}) {
  if (result.isPending) return <PaperSkeleton />;
  if (result.isError) {
    const unavailable =
      result.error instanceof ApiError && result.error.status === 404;
    if (
      !exact &&
      failure &&
      result.error instanceof ApiError &&
      result.error.code === 'NOT_READY'
    ) {
      return (
        <Notice
          tone="warning"
          role="status"
          title={failure}
          action={
            <DocumentRetryButton disabled={retryDisabled} onRetry={onRetry} />
          }
        />
      );
    }
    if (exact || unavailable) {
      return (
        <Notice
          tone="warning"
          role="status"
          title={
            unavailable
              ? 'Документ недоступен'
              : 'Сохранённая версия фрагмента недоступна'
          }
        />
      );
    }
    return (
      <Notice
        tone="warning"
        role="status"
        title="Распознанный текст пока недоступен"
        action={
          <Button
            variant="secondary"
            size="sm"
            loading={result.isFetching}
            onClick={() => {
              void result.refetch();
            }}
          >
            <RotateCw size={15} />
            Повторить
          </Button>
        }
      >
        Если файл ещё обрабатывается, подождите завершения распознавания.
      </Notice>
    );
  }
  const data = result.data;
  if (markdown) {
    return (
      <pre className="mx-auto w-full max-w-[860px] overflow-x-auto rounded-2xl border border-white/[0.08] bg-black/50 p-6 font-mono text-[13px] leading-6 whitespace-pre-wrap text-zinc-300">
        {data.markdown || 'В документе не найден текст.'}
      </pre>
    );
  }
  if (exact && !fragment) {
    return <Notice tone="warning" title="Фрагмент недоступен в этой версии" />;
  }
  const catalog = data.fragmentCatalog;
  if (catalog && (catalog.fragments.length > 0 || catalog.truncated)) {
    return (
      <FragmentsPanel
        fragments={catalog.fragments}
        active={fragment}
        truncated={catalog.truncated}
        onSelect={onSelect}
      />
    );
  }
  return (
    <ResultPreview
      markdown={data.markdown}
      images={data.images}
      imageUrl={(index) => data.images[index]?.url ?? ''}
    />
  );
}
