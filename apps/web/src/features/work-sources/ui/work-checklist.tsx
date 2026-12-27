'use client';

import { Collapsible } from '@base-ui/react/collapsible';
import { ChevronDown, ClipboardList } from 'lucide-react';

import type { WorkChecklistView, WorkView } from '@anyko/contracts/works';
import { Modal } from '@anyko/ui';

import type { SourceSelection } from '@/features/document-recognition';

import { MaterialIndicator } from './material-indicator';
import { SourceChecklist } from './source-checklist';

export function WorkChecklist({
  view,
  indicator,
  docked,
  open,
  onOpenChange,
  onOpen,
}: {
  view: WorkView;
  indicator: WorkChecklistView | undefined;
  /** Колонка справа на широком экране; иначе — только окно по кнопке в шапке. */
  docked: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpen: (
    document: WorkView['documents'][number],
    page?: number,
    selection?: SourceSelection,
  ) => void;
}) {
  if (!indicator?.checklist.length) return null;

  const Items = indicator.indicatorOnly ? MaterialIndicator : SourceChecklist;
  return (
    <>
      {docked && (
        <aside
          aria-labelledby="work-checklist-title"
          className="glass sticky top-5 hidden max-h-[calc(100dvh-2.5rem)] overflow-y-auto rounded-2xl border border-white/10 p-3 xl:block"
        >
          <Collapsible.Root defaultOpen>
            <h2
              id="work-checklist-title"
              className="font-heading text-base font-bold"
            >
              <Collapsible.Trigger className="group flex w-full items-center gap-2 px-1 py-1 text-left">
                <ClipboardList
                  size={17}
                  className="text-brand-hot shrink-0"
                  aria-hidden
                />
                <span className="flex-1">Чек-лист документов</span>
                <ChevronDown
                  size={14}
                  aria-hidden
                  className="text-muted shrink-0 transition-transform group-data-[panel-open]:rotate-180"
                />
              </Collapsible.Trigger>
            </h2>
            <Collapsible.Panel className="pt-2">
              <Items view={view} indicator={indicator} onOpen={onOpen} />
            </Collapsible.Panel>
          </Collapsible.Root>
        </aside>
      )}
      <Modal
        open={open}
        onOpenChange={onOpenChange}
        title="Чек-лист документов"
        size="sheet"
      >
        <Items
          view={view}
          indicator={indicator}
          onOpen={(document, page, selection) => {
            onOpenChange(false);
            onOpen(document, page, selection);
          }}
        />
      </Modal>
    </>
  );
}
