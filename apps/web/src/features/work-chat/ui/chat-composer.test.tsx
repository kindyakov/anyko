import { expect, test } from 'bun:test';

import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { WorkView } from '@anyko/contracts/works';

import { createQueryClient } from '@/lib/api/query-client';

import { json, serveApi } from '../../../../test/api';
import {
  workAddress,
  workId,
  workspaceId,
  workView,
} from '../../../../test/fixtures';

import { ChatComposer } from './chat-composer';

const secondDebtId = '20b6f4e3-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
function draft(
  version: 15 | 16,
  revision: number,
  withFirstDebt: boolean,
): WorkView {
  const packageVersion = 'bfl-bankruptcy-v' + String(version);
  const rows = [
    ...(withFirstDebt ? [{ id: workId, name: 'Банк А' }] : []),
    { id: secondDebtId, name: 'Банк Б' },
  ];
  return {
    ...workView,
    work: { ...workView.work, packageVersion, revision },
    facts: {
      ...workView.facts,
      values: { debts: rows.map(({ name }) => ({ name })) },
      obligations: {
        debts: {
          history: [],
          rows: rows.map(({ id }) => ({
            id,
            manual: [],
            balanceEvidence: null,
          })),
        },
      },
    },
  };
}

test.each([15, 16] as const)(
  'an unavailable address in v%s requires an explicit selection before sending',
  async (version) => {
    const exchanges = serveApi(() =>
      json(202, { status: 'queued', runId: workId }),
    );
    const client = createQueryClient();
    const text = 'Уточни договор.';
    const composer = (view: WorkView) => (
      <QueryClientProvider client={client}>
        <ChatComposer
          view={view}
          workspaceId={workspaceId}
          workId={workId}
          canSend
          canEdit
          initialText={text}
          unavailableText={undefined}
        />
      </QueryClientProvider>
    );
    const { rerender } = render(composer(draft(16, 1, true)));
    const user = userEvent.setup();
    const choose = async (label: string) => {
      await user.click(
        screen.getByRole('combobox', { name: 'Договор для правки' }),
      );
      await user.click(await screen.findByRole('option', { name: label }));
    };
    await user.click(
      screen.getByRole('checkbox', {
        name: 'Разрешить правки в этом поручении',
      }),
    );
    await choose('Банк А');
    await user.click(
      screen.getByRole('checkbox', {
        name: 'Разрешить изменить защищённые решения по этому договору',
      }),
    );

    rerender(composer(draft(version, 2, version === 15)));
    const send = screen.getByRole('button', { name: 'Отправить' });
    const input = screen.getByRole('textbox', { name: 'Сообщение агенту' });
    const form = send instanceof HTMLButtonElement ? send.form : null;
    if (!form) throw new Error('DRAFT_COMPOSER_FORM_MISSING');
    expect(send.matches(':disabled,[aria-disabled="true"]')).toBe(true);
    await user.click(send);
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.submit(form);
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain(
        'Выбранный договор больше недоступен',
      );
    });
    expect(exchanges).toEqual([]);
    expect(input).toHaveProperty('value', text);

    const nextTarget = version === 16 ? 'Банк Б' : 'Без выбора договора';
    await choose(nextTarget);
    await waitFor(() => {
      const selection = screen.queryByRole('combobox', {
        name: 'Договор для правки',
      });
      if (version === 16) expect(selection?.textContent).toContain(nextTarget);
      else expect(selection).toBeNull();
    });
    await user.click(send);
    await waitFor(() => {
      expect(exchanges).toMatchObject([
        {
          method: 'POST',
          url: workAddress + '/messages',
          body: {
            userText: text,
            mode: 'edit',
            ...(version === 16 && {
              editTarget: {
                revision: 2,
                field: 'debts',
                rowId: secondDebtId,
                allowProtected: false,
              },
            }),
          },
        },
      ]);
    });
    if (version === 15)
      expect(exchanges[0]?.body).toEqual({ userText: text, mode: 'edit' });
  },
);

test('keeps unsent clarification addressed to its order when another order starts', async () => {
  const exchanges = serveApi(() =>
    json(202, { status: 'queued', runId: secondDebtId }),
  );
  const client = createQueryClient();
  const composer = (runId: string) => (
    <QueryClientProvider client={client}>
      <ChatComposer
        view={draft(16, 1, true)}
        workspaceId={workspaceId}
        workId={workId}
        canSend={false}
        canEdit
        clarificationRunId={runId}
        unavailableText={undefined}
      />
    </QueryClientProvider>
  );
  const { rerender } = render(composer(workId));
  const user = userEvent.setup();
  const input = screen.getByRole('textbox', { name: 'Сообщение агенту' });
  await user.type(input, 'Уточни адрес.');
  const send = screen.getByRole('button', { name: 'Отправить' });
  expect(send.matches(':disabled,[aria-disabled="true"]')).toBe(false);

  rerender(composer(secondDebtId));
  expect(send.matches(':disabled,[aria-disabled="true"]')).toBe(true);
  expect(input).toHaveProperty('value', 'Уточни адрес.');
  expect(exchanges).toHaveLength(0);

  await user.click(
    screen.getByRole('button', { name: 'Уточнить текущее поручение' }),
  );
  await user.click(send);
  await waitFor(() => {
    expect(exchanges).toMatchObject([
      {
        method: 'POST',
        url: workAddress + '/messages',
        body: { runId: secondDebtId, userText: 'Уточни адрес.' },
      },
    ]);
  });
});
