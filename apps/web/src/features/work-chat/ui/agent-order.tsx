'use client';

import { Field } from '@base-ui/react/field';

import type { WorkView } from '@anyko/contracts/works';
import { Button, Notice } from '@anyko/ui';
import { FormRoot, useAppForm, useFormSelector } from '@anyko/ui/form';

import { describeApiError } from '@/lib/api/errors';
import { useCan } from '@/lib/api/workspace';

import { useAgentOrder } from '../api/agent-order';

type Order = NonNullable<WorkView['agentRuns']>[number];

const labels: Record<Order['status'], string> = {
  queued: 'Поручение в очереди',
  running: 'Агент выполняет поручение',
  stopped: 'Поручение остановлено',
  waiting: 'Агент ждёт ответа',
};

export function AgentOrder({
  workspaceId,
  work,
  order,
}: {
  workspaceId: string;
  work: WorkView['work'];
  order: Order;
}) {
  const canEdit = useCan('works.edit');
  const mutation = useAgentOrder(workspaceId, work.id, order.id);
  const active = order.status === 'queued' || order.status === 'running';
  const waiting = order.status === 'waiting';
  const form = useAppForm({
    defaultValues: { answer: '' },
    async onSubmit({ value, formApi }) {
      const answer = value.answer.trim();
      if (!canEdit || active || mutation.isPending || (waiting && !answer))
        return;
      try {
        await mutation.mutateAsync({
          kind: 'resume',
          revision: work.revision,
          ...(waiting && { answer }),
        });
      } catch {
        return;
      }
      formApi.reset();
    },
  });
  const canResume = useFormSelector(
    form.store,
    ({ values }) => !waiting || Boolean(values.answer.trim()),
  );
  const message =
    order.status === 'queued' && order.waitingForSources
      ? 'Ожидает распознавания'
      : labels[order.status];
  return (
    <section className="border-line space-y-2 border-b px-4 py-3 text-sm">
      <p className="text-ink font-medium" role="status">
        {message}
      </p>
      {order.wait && (
        <>
          <p className="text-ink wrap-anywhere whitespace-pre-wrap">
            {order.wait.question}
          </p>
          <p className="text-muted wrap-anywhere whitespace-pre-wrap">
            {order.wait.remaining}
          </p>
        </>
      )}
      {mutation.error && (
        <Notice tone="danger" role="alert">
          {describeApiError(mutation.error, {
            codes: {
              REVISION_CONFLICT:
                'Редакция или состав материалов изменились. Проверьте текущую работу перед продолжением.',
              WORK_BUSY: 'Дождитесь завершения активного запуска.',
            },
          })}
        </Notice>
      )}
      {canEdit &&
        (active ? (
          <Button
            size="sm"
            variant="secondary"
            loading={mutation.isPending}
            onClick={() => {
              mutation.mutate({ kind: 'stop' });
            }}
          >
            Остановить
          </Button>
        ) : (
          <FormRoot form={form} className="space-y-2">
            {waiting && (
              <form.Field name="answer">
                {(field) => (
                  <Field.Root className="space-y-1">
                    <Field.Label className="text-muted">
                      Ответ агенту
                    </Field.Label>
                    <Field.Control
                      render={
                        <textarea
                          rows={2}
                          className="border-line bg-surface w-full rounded-lg border px-2 py-1.5"
                        />
                      }
                      maxLength={4000}
                      value={field.state.value}
                      readOnly={mutation.isPending}
                      onBlur={field.handleBlur}
                      onChange={(event) => {
                        field.handleChange(event.target.value);
                      }}
                    />
                  </Field.Root>
                )}
              </form.Field>
            )}
            <Button
              type="submit"
              size="sm"
              variant="secondary"
              loading={mutation.isPending}
              disabled={!canResume}
            >
              {waiting ? 'Ответить и продолжить' : 'Продолжить'}
            </Button>
          </FormRoot>
        ))}
    </section>
  );
}
