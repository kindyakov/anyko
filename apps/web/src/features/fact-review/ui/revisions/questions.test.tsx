import '../../../../../test/next-navigation';
import { expect, test } from 'bun:test';

import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';

import { createQueryClient } from '@/lib/api/query-client';

import { workId, workspaceId, workView } from '../../../../../test/fixtures';
import { navigation } from '../../../../../test/next-navigation';

import { DraftQuestions } from './questions';

test('shows the explanation and source for a question without a proposed value', () => {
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
    expect(questions.getByText('Агент не указал вариант')).toBeTruthy();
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
