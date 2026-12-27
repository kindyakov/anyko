import { Checkbox } from '@base-ui/react/checkbox';
import { Field } from '@base-ui/react/field';
import { ArrowUp, Check } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

import type { WorkView } from '@anyko/contracts/works';
import { Button, Notice, Select } from '@anyko/ui';
import { InputGroup, InputGroupTextarea } from '@anyko/ui/chat';
import { FormRoot, useAppForm, useFormSelector } from '@anyko/ui/form';

import { describeApiError, sharedCodeTexts } from '@/lib/api/errors';
import { createIdempotencyKey } from '@/lib/api/idempotency';

import { useSendChatMessage } from '../api/chat';
import { obligationTargets } from '../model/edit-targets';

export function ChatComposer({
  initialText,
  view,
  workspaceId,
  workId,
  canSend,
  canEdit,
  clarificationRunId,
  unavailableText,
}: {
  /** Текст подсказки, выбранной в пустом чате; новый текст передаётся с новым `key`. */
  initialText?: string | undefined;
  view: WorkView;
  workspaceId: string;
  workId: string;
  canSend: boolean;
  canEdit: boolean;
  clarificationRunId?: string | undefined;
  unavailableText: string | undefined;
}) {
  const send = useSendChatMessage(workspaceId, workId);
  const input = useRef<HTMLTextAreaElement>(null);
  const [address, setAddress] = useState<string | null | undefined>(
    initialText ? (clarificationRunId ?? null) : undefined,
  );
  const targetRunId =
    address === undefined ? clarificationRunId : (address ?? undefined);
  const targetChanged = targetRunId !== clarificationRunId;
  const [allowEdit, setAllowEdit] = useState(false);
  const allowEditId = useId();
  const allowProtectedId = useId();
  const [targetValue, setTargetValue] = useState('');
  const [grant, setGrant] = useState<string>();
  const editTargets = obligationTargets(view);
  const selected = editTargets.find(({ value }) => value === targetValue);
  const targetUnavailable =
    !targetRunId && canEdit && allowEdit && targetValue !== '' && !selected;
  const canSubmit =
    !targetChanged && !targetUnavailable && (targetRunId ? canEdit : canSend);
  const scopeFor = (text: string) =>
    JSON.stringify([
      view.work.packageVersion,
      view.work.revision,
      targetValue,
      text,
    ]);
  // Выбранную подсказку можно сразу дополнить и отправить.
  useEffect(() => {
    if (initialText !== undefined) input.current?.focus();
  }, [initialText]);
  const attempt = useRef<{
    text: string;
    mode: 'question' | 'edit' | undefined;
    scope: string;
    key: ReturnType<typeof createIdempotencyKey>;
  }>(null);
  const form = useAppForm({
    defaultValues: { message: initialText ?? '' },
    async onSubmit({ value, formApi }) {
      const userText = value.message.trim();
      if (!canSubmit || send.isPending || !userText) return;
      const mode = targetRunId
        ? undefined
        : canEdit && allowEdit
          ? 'edit'
          : 'question';
      const editTarget =
        mode === 'edit' && selected
          ? {
              revision: view.work.revision,
              field: selected.field,
              rowId: selected.rowId,
              allowProtected: grant === scopeFor(userText),
            }
          : undefined;
      const scope = JSON.stringify([targetRunId, editTarget]);
      if (
        attempt.current?.text !== userText ||
        attempt.current.mode !== mode ||
        attempt.current.scope !== scope
      ) {
        attempt.current = {
          text: userText,
          mode,
          scope,
          key: createIdempotencyKey(),
        };
      }
      try {
        await send.mutateAsync({
          userText,
          ...(mode && { mode }),
          ...(targetRunId && { runId: targetRunId }),
          ...(editTarget && { editTarget }),
          key: attempt.current.key,
        });
      } catch {
        return;
      }
      attempt.current = null;
      formApi.reset();
      setAddress(undefined);
      setAllowEdit(false);
      setTargetValue('');
      setGrant(undefined);
    },
  });
  const submitting = useFormSelector(form.store, (state) => state.isSubmitting);
  const message = useFormSelector(form.store, (state) =>
    state.values.message.trim(),
  );
  const ready = message !== '';
  const error = send.error;
  return (
    <footer className="shrink-0 border-t border-white/[0.07] px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      {error && (
        <div className="mb-3">
          <Notice tone="danger" role="alert">
            {describeApiError(error, {
              codes: {
                FORBIDDEN: sharedCodeTexts.FORBIDDEN,
                WORK_BUSY: 'Агент ещё выполняет текущий запуск.',
                REVISION_CONFLICT: targetRunId
                  ? 'Поручение изменилось. Проверьте, куда отправить уточнение.'
                  : 'Черновик изменился. Проверьте договор и разрешение на правку.',
                LLM_NOT_CONFIGURED: 'Подключите модель в настройках.',
              },
            })}
          </Notice>
        </div>
      )}
      <FormRoot form={form}>
        <InputGroup>
          <form.Field name="message">
            {(field) => (
              <Field.Root className="min-w-0 flex-1">
                <Field.Label className="sr-only">Сообщение агенту</Field.Label>
                <Field.Control
                  render={<InputGroupTextarea rows={1} />}
                  ref={input}
                  value={field.state.value}
                  readOnly={submitting}
                  placeholder={
                    clarificationRunId
                      ? 'Уточните текущее поручение…'
                      : 'Напишите агенту…'
                  }
                  maxLength={6000}
                  onBlur={field.handleBlur}
                  onChange={(event) => {
                    setGrant(undefined);
                    const next = event.target.value;
                    if (!next.trim()) setAddress(undefined);
                    else if (address === undefined)
                      setAddress(clarificationRunId ?? null);
                    field.handleChange(next);
                  }}
                  onKeyDown={(event) => {
                    if (
                      event.key !== 'Enter' ||
                      event.shiftKey ||
                      event.nativeEvent.isComposing
                    )
                      return;
                    event.preventDefault();
                    if (canSubmit && ready && !submitting)
                      event.currentTarget.closest('form')?.requestSubmit();
                  }}
                />
              </Field.Root>
            )}
          </form.Field>
          <Button
            type="submit"
            size="icon"
            className="rounded-full"
            loading={submitting}
            disabled={!canSubmit || !ready}
            aria-label="Отправить"
          >
            <ArrowUp size={20} aria-hidden />
          </Button>
        </InputGroup>
      </FormRoot>
      {!clarificationRunId && !targetChanged && canEdit && (
        <label
          htmlFor={allowEditId}
          className="text-muted mt-2 inline-flex items-center gap-2 text-xs"
        >
          <Checkbox.Root
            id={allowEditId}
            checked={allowEdit}
            onCheckedChange={(checked) => {
              setAllowEdit(checked);
              if (!checked) {
                setTargetValue('');
                setGrant(undefined);
              }
            }}
            disabled={submitting}
            className="border-line focus-visible:outline-brand-hot grid size-4 shrink-0 place-items-center rounded border focus-visible:outline-2"
          >
            <Checkbox.Indicator>
              <Check size={12} aria-hidden />
            </Checkbox.Indicator>
          </Checkbox.Root>
          Разрешить правки в этом поручении
        </label>
      )}
      {!clarificationRunId &&
        !targetChanged &&
        canEdit &&
        allowEdit &&
        (editTargets.length > 0 || targetUnavailable) && (
          <div className="mt-2 space-y-2">
            <Select
              key={targetUnavailable ? targetValue : undefined}
              label="Договор для правки"
              items={[
                { value: '', label: 'Без выбора договора' },
                ...editTargets,
                ...(targetUnavailable
                  ? [{ value: targetValue, label: 'Договор недоступен' }]
                  : []),
              ]}
              value={targetValue}
              disabled={submitting}
              onValueChange={(value) => {
                setTargetValue(value);
                setGrant(undefined);
              }}
            />
            {selected && (
              <label
                htmlFor={allowProtectedId}
                className="text-muted inline-flex items-center gap-2 text-xs"
              >
                <Checkbox.Root
                  id={allowProtectedId}
                  checked={grant === scopeFor(message)}
                  onCheckedChange={(checked) => {
                    setGrant(checked ? scopeFor(message) : undefined);
                  }}
                  disabled={submitting || !ready}
                  className="border-line focus-visible:outline-brand-hot grid size-4 shrink-0 place-items-center rounded border focus-visible:outline-2"
                >
                  <Checkbox.Indicator>
                    <Check size={12} aria-hidden />
                  </Checkbox.Indicator>
                </Checkbox.Root>
                Разрешить изменить защищённые решения по этому договору
              </label>
            )}
          </div>
        )}
      {targetChanged && (clarificationRunId ? canEdit : canSend) && (
        <Button
          className="mt-2"
          variant="ghost"
          size="xs"
          disabled={submitting}
          onClick={() => {
            setAddress(clarificationRunId ?? null);
            setAllowEdit(false);
            setTargetValue('');
            setGrant(undefined);
          }}
        >
          {clarificationRunId
            ? 'Уточнить текущее поручение'
            : 'Отправить новым сообщением'}
        </Button>
      )}
      <p
        role="status"
        className="mt-1.5 min-h-4 px-1 text-[11px] text-zinc-500"
      >
        {submitting
          ? 'Отправляем сообщение…'
          : targetUnavailable
            ? 'Выбранный договор больше недоступен. Выберите договор заново или отмените выбор.'
            : targetChanged
              ? 'Поручение изменилось. Текст остался в поле.'
              : clarificationRunId
                ? 'Сообщение уточнит текущее поручение.'
                : (unavailableText ?? (
                    <span className="hidden sm:inline">
                      Enter — отправить · Shift + Enter — новая строка
                    </span>
                  ))}
      </p>
    </footer>
  );
}
