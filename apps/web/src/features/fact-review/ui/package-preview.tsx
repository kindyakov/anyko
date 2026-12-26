'use client';
import { Tabs } from '@base-ui/react/tabs';
import { ArrowLeft, FileText, Minus, Plus, Table2 } from 'lucide-react';
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import {
  type DocumentPackage,
  type FieldKey,
  type FieldValue,
  type FieldValues,
} from '@anyko/contracts/catalog';
import { hasSubmittedAttachments } from '@anyko/document-values/attachments';
import { prepareTemplate } from '@anyko/document-values/template-filling';
import { Button, Disclosure } from '@anyko/ui';

import { mentions } from '@/features/fact-review/model/preview';

import { PreviewPaper } from './preview/preview-paper';
import { FieldEditor } from './work-fields';

// Literal zoom classes so Tailwind can see them.
const zooms = [
  { value: 0.4, className: '[zoom:0.4]' },
  { value: 0.5, className: '[zoom:0.5]' },
  { value: 0.6, className: '[zoom:0.6]' },
  { value: 0.7, className: '[zoom:0.7]' },
  { value: 0.8, className: '[zoom:0.8]' },
  { value: 0.9, className: '[zoom:0.9]' },
  { value: 1, className: '[zoom:1]' },
  { value: 1.15, className: '[zoom:1.15]' },
  { value: 1.3, className: '[zoom:1.3]' },
] as const;
const PAGE_WIDTH = 794;

interface Props {
  pack: DocumentPackage;
  values: FieldValues;
  needsReview?: readonly FieldKey[] | undefined;
  disabled: boolean;
  onChange: (key: FieldKey, value: FieldValue) => void;
  onBack?: () => void;
  customEditor?: (field: DocumentPackage['fields'][number]) => ReactNode;
  managedCollections?: readonly FieldKey[];
  /** Bring this field into view and highlight it; a new nonce repeats the jump. */
  focus?: { key: FieldKey; nonce: number } | undefined;
}

export function PackagePreview(props: Props) {
  const {
    pack,
    values,
    needsReview,
    disabled,
    onChange,
    onBack,
    focus,
    customEditor,
    managedCollections,
  } = props;
  const [selected, select] = useState(pack.documents[0]?.version);
  const [handledFocus, setHandledFocus] = useState<
    NonNullable<typeof focus> & { version: string | undefined; inForm: boolean }
  >();
  const [formOpen, setFormOpen] = useState(false);
  const [zoom, setZoom] = useState<number | 'fit'>('fit');
  const [fit, setFit] = useState(1);
  const frame = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLDivElement>(null);
  const document =
    pack.documents.find((item) => item.version === selected) ??
    pack.documents[0];
  useLayoutEffect(() => {
    const node = frame.current;
    if (!node) return;
    const measure = () => {
      const available = node.clientWidth - 32;
      const level = [...zooms]
        .reverse()
        .find(
          (item) => item.value <= 1 && PAGE_WIDTH * item.value <= available,
        );
      setFit(level?.value ?? zooms[0].value);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, []);
  // Обрабатываем каждый запрос перехода один раз, оставляя последующий выбор вкладки пользователю.
  if (
    focus &&
    (focus.key !== handledFocus?.key || focus.nonce !== handledFocus.nonce)
  ) {
    const host = pack.documents.find((item) => {
      const fields = mentions(item.blocks);
      return (
        fields.includes(`{${focus.key}}`) ||
        fields.includes(`{#${focus.key}}`) ||
        item.placeholders?.some(
          ({ field, tag }) =>
            field === focus.key && fields.includes(`{${tag}}`),
        )
      );
    });
    setHandledFocus({
      ...focus,
      version: host?.version ?? document?.version,
      inForm: !host || Boolean(managedCollections?.includes(focus.key)),
    });
    if (host && host.version !== selected) select(host.version);
    if (!host || managedCollections?.includes(focus.key)) setFormOpen(true);
  }
  const focusKey = focus?.key;
  const focusNonce = focus?.nonce;
  const focusMatchesDraft =
    !!handledFocus &&
    document?.version === handledFocus.version &&
    (!handledFocus.inForm || formOpen);
  useEffect(() => {
    if (!focusKey || focusNonce === undefined || !focusMatchesDraft) return;
    const target =
      (handledFocus?.inForm
        ? null
        : frame.current?.querySelector<HTMLElement>(
            `[data-field="${focusKey}"]`,
          )) ??
      form.current?.querySelector<HTMLElement>(
        `[data-field-editor="${focusKey}"]`,
      );
    if (!target) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target.setAttribute('data-review-highlight', '');
    const input = target.querySelector<HTMLElement>(
      'textarea, [role="combobox"]',
    );
    input?.focus({ preventScroll: true });
    if (input instanceof HTMLTextAreaElement)
      input.setSelectionRange(input.value.length, input.value.length);
    return () => {
      target.removeAttribute('data-review-highlight');
    };
  }, [focusKey, focusNonce, focusMatchesDraft, handledFocus?.inForm]);
  if (!document) return null;
  const scale = zoom === 'fit' ? fit : zoom;
  const zoomIndex = zooms.findIndex((item) => item.value === scale);
  const zoomClass = zooms[zoomIndex]?.className ?? '';
  const focusedField = pack.fields.find(({ key }) => key === focusKey);
  const prepared = prepareTemplate(
    { ...document, fields: pack.fields, attachments: pack.attachments },
    values,
    { referenceDate: new Date().toISOString().slice(0, 10), needsReview },
  );
  const { omittedAttachments } = prepared;
  const paperValues: FieldValues = { ...values, ...prepared.sro };
  return (
    <Tabs.Root
      value={document.version}
      onValueChange={(value) => {
        if (typeof value === 'string') select(value);
      }}
      render={<section className="min-w-0" aria-label="Пакет документов" />}
    >
      <div className="z-10 -mx-1 mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.07] bg-[#0d0d10]/70 p-1.5 backdrop-blur-xl md:sticky md:top-3">
        {(onBack || (focusMatchesDraft && focusedField)) && (
          <div className="flex basis-full flex-wrap items-center gap-2 border-b border-white/[0.07] pb-1.5">
            {onBack && (
              <Button variant="ghost" size="sm" onClick={onBack}>
                <ArrowLeft size={15} aria-hidden /> К сведениям
              </Button>
            )}
            {focusMatchesDraft && focusedField && (
              <p
                role="status"
                className="rounded-lg border border-rose-400/25 bg-rose-500/[0.08] px-2.5 py-1.5 text-xs text-rose-100"
              >
                Выделено поле: <strong>{focusedField.label}</strong>
              </p>
            )}
          </div>
        )}
        <Tabs.List
          aria-label="Документы пакета"
          className="relative flex min-w-0 flex-wrap gap-1"
        >
          <Tabs.Indicator className="absolute top-0 left-0 -z-1 h-(--active-tab-height) w-(--active-tab-width) translate-x-(--active-tab-left) translate-y-(--active-tab-top) rounded-xl bg-white/[0.08] shadow-[inset_0_1px_0_#ffffff14,0_0_0_1px_#ffffff10] transition-[translate,width,height] duration-300 ease-out" />
          {pack.documents.map((item) => (
            <Tabs.Tab
              key={item.version}
              value={item.version}
              className="text-muted aria-selected:text-ink focus-visible:outline-brand-hot flex min-h-9 items-center gap-2 rounded-xl px-3 py-1.5 text-left text-[13px] transition-colors hover:text-zinc-200 focus-visible:outline-2"
            >
              <FileText size={14} className="shrink-0 opacity-70" aria-hidden />
              {item.title}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        <div
          className="flex items-center gap-1"
          role="group"
          aria-label="Масштаб листа"
        >
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Уменьшить масштаб"
            disabled={zoomIndex <= 0}
            onClick={() => {
              setZoom(zooms[zoomIndex - 1]?.value ?? scale);
            }}
          >
            <Minus size={15} />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="min-w-16 tabular-nums"
            aria-pressed={zoom === 'fit'}
            title="Подогнать по ширине"
            onClick={() => {
              setZoom('fit');
            }}
          >
            {Math.round(scale * 100)}%
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Увеличить масштаб"
            disabled={zoomIndex >= zooms.length - 1}
            onClick={() => {
              setZoom(zooms[zoomIndex + 1]?.value ?? scale);
            }}
          >
            <Plus size={15} />
          </Button>
        </div>
      </div>
      <Tabs.Panel value={document.version}>
        {omittedAttachments.length > 0 && (
          <p role="status" className="mb-3 text-xs text-amber-100">
            {`Абзацы об этих приложениях не войдут в заявление — ${omittedAttachments.join(', ')}.`}
          </p>
        )}
        <div className="text-muted mb-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
          <span className="flex items-center gap-2">
            <span className="h-3 w-6 rounded-[2px] border-b border-dotted border-zinc-400 bg-sky-100" />
            Заполнено — можно исправить
          </span>
          <span className="flex items-center gap-2">
            <span className="h-3 w-6 rounded-[2px] border-b border-dashed border-[#db143c] bg-rose-100" />
            Пусто — нажмите и впишите
          </span>
          <span>Переносы страниц в DOCX могут отличаться.</span>
        </div>
        <div
          ref={frame}
          className="max-w-full overflow-x-auto rounded-3xl bg-[radial-gradient(80%_60%_at_50%_0%,#26262c,#141417)] px-4 py-8 shadow-[inset_0_0_0_1px_#ffffff0d] [&_[data-review-highlight]]:outline-2 [&_[data-review-highlight]]:outline-offset-2 [&_[data-review-highlight]]:outline-rose-500"
        >
          <div className={`mx-auto w-fit ${zoomClass}`}>
            <PreviewPaper
              pack={pack}
              document={document}
              values={paperValues}
              prepared={prepared}
              managedCollections={managedCollections}
              disabled={disabled}
              onChange={onChange}
            />
          </div>
        </div>
        <Disclosure
          open={formOpen}
          onOpenChange={setFormOpen}
          className="glass mt-6 rounded-3xl border border-white/[0.08] px-5 py-2 sm:px-6"
          title={
            <span className="flex items-center gap-3">
              <span className="grid size-9 place-items-center rounded-xl border border-white/10 bg-white/[0.03]">
                <Table2 size={16} />
              </span>
              <span>
                <span className="block">Все поля и таблицы формой</span>
                <span className="text-muted block text-xs font-normal">
                  Строки кредиторов, имущества и счетов; отсутствие записей и
                  неизвестный состав
                </span>
              </span>
            </span>
          }
        >
          <div
            ref={form}
            className="grid gap-4 sm:grid-cols-2 [&_[data-review-highlight]]:outline-2 [&_[data-review-highlight]]:outline-offset-2 [&_[data-review-highlight]]:outline-rose-500"
          >
            {pack.fields
              .filter(
                ({ key }) =>
                  !hasSubmittedAttachments(pack.fields) ||
                  (key !== 'attachments' && key !== 'submittedAttachments'),
              )
              .sort((a, b) => {
                if (Boolean(a.choices) !== Boolean(b.choices))
                  return a.choices ? -1 : 1;
                return (
                  Number(b.columns.length > 0) - Number(a.columns.length > 0)
                );
              })
              .map(
                (field) =>
                  customEditor?.(field) ?? (
                    <FieldEditor
                      key={field.key}
                      field={field}
                      value={paperValues[field.key] ?? null}
                      disabled={disabled}
                      onChange={(next) => {
                        onChange(field.key, next);
                      }}
                    />
                  ),
              )}
          </div>
        </Disclosure>
      </Tabs.Panel>
    </Tabs.Root>
  );
}
