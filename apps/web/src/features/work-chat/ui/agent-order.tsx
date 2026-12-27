'use client';

import { Field } from '@base-ui/react/field';
import { useState } from 'react';

import type { WorkView } from '@anyko/contracts/works';
import { Button, Notice } from '@anyko/ui';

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
  const [answer, setAnswer] = useState('');
  const mutation = useAgentOrder(workspaceId, work.id, order.id);
  const active = order.status === 'queued' || order.status === 'running';
  const waiting = order.status === 'waiting';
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
          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              const text = answer.trim();
              if (mutation.isPending || (waiting && !text)) return;
              mutation.mutate(
                {
                  kind: 'resume',
                  revision: work.revision,
                  ...(waiting && { answer: text }),
                },
                {
                  onSuccess: () => {
                    setAnswer('');
                  },
                },
              );
            }}
          >
            {waiting && (
              <Field.Root className="space-y-1">
                <Field.Label className="text-muted">Ответ агенту</Field.Label>
                <Field.Control
                  render={
                    <textarea
                      rows={2}
                      className="border-line bg-surface w-full rounded-lg border px-2 py-1.5"
                    />
                  }
                  maxLength={4000}
                  value={answer}
                  onChange={(event) => {
                    setAnswer(event.target.value);
                  }}
                />
              </Field.Root>
            )}
            <Button
              type="submit"
              size="sm"
              variant="secondary"
              loading={mutation.isPending}
              disabled={waiting && !answer.trim()}
            >
              {waiting ? 'Ответить и продолжить' : 'Продолжить'}
            </Button>
          </form>
        ))}
    </section>
  );
}
