import { Collapsible } from '@base-ui/react/collapsible';
import { Check, ChevronDown, Circle, Eye } from 'lucide-react';

import type { WorkChecklistView, WorkView } from '@anyko/contracts/works';
import { Button } from '@anyko/ui';

import type { SourceSelection } from '@/features/document-recognition';

type WorkDocument = WorkView['documents'][number];

export function MaterialIndicator({
  view,
  indicator,
  onOpen,
}: {
  view: WorkView;
  indicator: WorkChecklistView;
  onOpen: (
    document: WorkDocument,
    page?: number,
    selection?: SourceSelection,
  ) => void;
}) {
  const documents = new Map(
    view.documents.map((document) => [document.id, document]),
  );
  return (
    <ul aria-label="Виды материалов" className="divide-y divide-white/[0.06]">
      {indicator.checklist.map((item) => {
        const sources = item.sources.flatMap((source) => {
          const document = documents.get(source.documentId);
          return document && source.status !== 'review'
            ? [{ source, document }]
            : [];
        });
        return (
          <li key={item.key}>
            {sources.length === 0 ? (
              <div className="text-muted flex items-start gap-2 px-1 py-2 text-sm">
                <Circle size={15} aria-hidden className="mt-0.5 shrink-0" />
                <div className="grid min-w-0 flex-1 gap-0.5 wrap-anywhere">
                  <span className="text-ink">{item.label}</span>
                  <span className="text-xs">Пока не отмечено</span>
                </div>
              </div>
            ) : (
              <Collapsible.Root>
                <Collapsible.Trigger className="group focus-visible:outline-brand-hot flex min-h-9 w-full items-center gap-2 rounded-md px-1 py-1.5 text-left text-sm hover:bg-white/[0.04] focus-visible:outline-2">
                  <Check
                    size={15}
                    aria-hidden
                    className="shrink-0 text-emerald-300"
                  />
                  <span className="min-w-0 flex-1 wrap-anywhere">
                    {item.label}
                  </span>
                  <span className="sr-only">Найдено</span>
                  <ChevronDown
                    size={13}
                    aria-hidden
                    className="text-muted shrink-0 transition-transform group-data-[panel-open]:rotate-180"
                  />
                </Collapsible.Trigger>
                <Collapsible.Panel className="px-1 pb-2 pl-4">
                  <ul
                    aria-label={`Источники для «${item.label}»`}
                    className="grid gap-1"
                  >
                    {sources.map(({ source, document }) => {
                      const { page, block, revision, fragmentId, quote } =
                        source;
                      const place = page
                        ? `стр. ${String(page)}`
                        : block
                          ? `блок ${String(block)}`
                          : '';
                      const suffix = place ? `, ${place}` : '';
                      return (
                        <li
                          key={JSON.stringify([
                            source.documentId,
                            page,
                            fragmentId,
                            quote,
                          ])}
                          className="min-w-0"
                        >
                          <Button
                            variant="ghost"
                            size="xs"
                            className="text-ink max-w-full min-w-0 justify-start"
                            aria-label={document.filename + suffix}
                            onClick={() => {
                              onOpen(document, page ?? undefined, {
                                revision,
                                fragmentId,
                                quote: quote ?? undefined,
                              });
                            }}
                          >
                            <Eye
                              size={14}
                              aria-hidden
                              className="text-muted shrink-0"
                            />
                            <span className="truncate">
                              {document.filename}
                            </span>
                            {place && (
                              <span className="text-muted shrink-0">
                                {place}
                              </span>
                            )}
                          </Button>
                        </li>
                      );
                    })}
                  </ul>
                </Collapsible.Panel>
              </Collapsible.Root>
            )}
          </li>
        );
      })}
    </ul>
  );
}
