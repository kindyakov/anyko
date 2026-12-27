import '../../../../../test/next-navigation';
import { expect, test } from 'bun:test';

import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { createQueryClient } from '@/lib/api/query-client';

import { json, serveApi } from '../../../../../test/api';
import {
  workAddress,
  workId,
  workspaceId,
  workView,
} from '../../../../../test/fixtures';
import { navigation } from '../../../../../test/next-navigation';

import { DraftQuestions } from './questions';

test.each([
  {
    label: 'no proposal',
    rejection: undefined,
    text: 'Агент не указал вариант',
  },
  {
    label: 'an unsupported proposal',
    rejection: 'not_in_evidence' as const,
    text: 'Вариант отклонён, потому что цитаты его не подтверждают.',
  },
  {
    label: 'an invalid value',
    rejection: 'invalid_value' as const,
    text: 'Вариант отклонён, потому что значение не подходит для этого поля.',
  },
])('shows the question and its source after $label', ({ rejection, text }) => {
  navigation.params = { workspace: workspaceId };
  try {
    render(
      <QueryClientProvider client={createQueryClient()}>
        <DraftQuestions
          view={workView}
          questions={[
            {
              id: workId,
              field: 'firstName',
              runId: workId,
              explanation: 'В двух исходниках указаны разные имена.',
              evidence: [
                {
                  documentId: workId,
                  imagePath: null,
                  quote: 'Имя: Анна.',
                },
              ],
              previous: 'Алина',
              previousEvidence: [],
              ...(rejection && { proposalRejection: rejection }),
            },
          ]}
          busy={false}
          allowApply
          onOpen={() => {}}
        />
      </QueryClientProvider>,
    );
    const questions = within(
      screen.getByRole('region', { name: 'Открытые вопросы' }),
    );
    expect(
      questions.getByText('В двух исходниках указаны разные имена.'),
    ).toBeTruthy();
    expect(questions.getByText('Имя: Анна.')).toBeTruthy();
    expect(questions.getByText(text)).toBeTruthy();
    expect(
      questions.getByRole('button', { name: 'Оставить сохранённое значение' }),
    ).toBeTruthy();
    expect(
      questions.queryByRole('button', { name: 'Принять вариант' }),
    ).toBeNull();
  } finally {
    navigation.reset();
  }
});

test('the lawyer can compare disputed readings and close the question through the draft command', async () => {
  const requests = serveApi(() => json(200, { status: 'updated' }));
  navigation.params = { workspace: workspaceId };
  try {
    render(
      <QueryClientProvider client={createQueryClient()}>
        <DraftQuestions
          view={workView}
          questions={[
            {
              id: workId,
              field: 'documentNumber',
              runId: workId,
              explanation: 'Реквизит нужно сверить.',
              evidence: [
                {
                  documentId: workId,
                  imagePath: null,
                  quote: 'Паспорт 00 01 000002',
                  scanCheck: {
                    status: 'different',
                    first: 'ocr',
                    reads: [{ text: 'Паспорт 00 01 000007', costs: [null] }],
                  },
                },
              ],
              previous: null,
              previousEvidence: [],
            },
          ]}
          busy={false}
          allowApply
          onOpen={() => {}}
        />
      </QueryClientProvider>,
    );

    const question = within(
      screen.getByRole('region', { name: 'Открытые вопросы' }),
    );
    expect(question.getByText('Локальное распознавание')).toBeTruthy();
    expect(question.getByText('Паспорт 00 01 000002')).toBeTruthy();
    expect(question.getByText('Повторное чтение оригинала')).toBeTruthy();
    expect(question.getByText('Паспорт 00 01 000007')).toBeTruthy();
    expect(question.getByText('Стоимость неизвестна')).toBeTruthy();
    expect(question.getByText('Чтения расходятся')).toBeTruthy();

    await userEvent.click(
      question.getByRole('button', { name: 'Оставить сохранённое значение' }),
    );
    await waitFor(() => {
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({
        method: 'POST',
        body: { revision: 1, action: 'keep' },
      });
      expect(requests[0]?.url).toContain(
        workAddress + '/draft-questions/' + workId + '/resolve',
      );
    });
  } finally {
    navigation.reset();
  }
});
