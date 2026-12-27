import '../../../../test/next-navigation';
import { afterEach, expect, mock, test } from 'bun:test';

import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { WorkView } from '@anyko/contracts/works';

import { workAddress, workspaceId, workView } from '../../../../test/fixtures';
import { navigation } from '../../../../test/next-navigation';

import { WorkResults } from './work-results';

afterEach(() => {
  navigation.reset();
});

type Generation = WorkView['generations'][number];

const titles = ['Заявление', 'Опись имущества', 'Список кредиторов'];

function release(
  partial: boolean,
  errorCode = 'TEMPLATE_READ_FAILED',
): Generation {
  return {
    id: crypto.randomUUID(),
    revision: partial ? 1 : 2,
    createdAt: partial ? '2026-12-27T15:00:00Z' : '2026-12-28T15:00:00Z',
    confirmed: false,
    status: partial ? 'partial' : 'succeeded',
    files: titles.map((title, index) => {
      const unavailable = partial && index === 1;
      return {
        id: crypto.randomUUID(),
        title,
        templateVersion: `template-${String(index)}`,
        filename: `form-${String(index)}.docx`,
        status: unavailable ? 'failed' : 'succeeded',
        errorCode: unavailable ? errorCode : null,
      };
    }),
  };
}

test('document results show partial output and questions separately and retain its links in history', async () => {
  navigation.params = { workspace: workspaceId };
  const partial = release(true);
  const review = mock(() => {});
  const view: WorkView = {
    ...workView,
    facts: {
      ...workView.facts,
      questions: [
        {
          id: crypto.randomUUID(),
          field: 'registrationAddress',
          runId: crypto.randomUUID(),
          explanation: 'Уточните адрес регистрации',
          evidence: [
            {
              documentId: crypto.randomUUID(),
              imagePath: null,
              quote: 'ул. Садовая',
            },
          ],
          previous: null,
          previousEvidence: [],
        },
      ],
    },
    generations: [partial],
  };
  const results = (view: WorkView) => (
    <WorkResults
      view={view}
      confirmDisabled={false}
      generateDisabled={false}
      busy={false}
      hasDraft={false}
      onConfirm={() => {}}
      onGenerate={() => {}}
      onReview={review}
    />
  );
  const { rerender } = render(results(view));
  const user = userEvent.setup();
  const reason = 'Не удалось прочитать закреплённый шаблон формы.';
  const count = 'Сформировано 2 из 3';
  const expectedLinks = [partial.files[0], partial.files[2]].map(
    (file) =>
      `${workAddress}/generations/${partial.id}/files/${file?.id ?? ''}`,
  );

  expect(screen.getByText(count)).toBeTruthy();
  expect(screen.getByText(reason)).toBeTruthy();
  await user.click(
    screen.getByRole('button', { name: 'Открытые вопросы · 1' }),
  );
  expect(review).toHaveBeenCalledTimes(1);
  expect(
    screen.getAllByRole('link').map((link) => link.getAttribute('href')),
  ).toEqual(expectedLinks);

  rerender(results({ ...view, generations: [release(false), partial] }));
  expect(screen.getByText('Сформировано 3 из 3')).toBeTruthy();
  await user.click(
    screen.getByRole('button', { name: 'Предыдущие версии · 1' }),
  );
  const previous = within(
    screen.getByRole('list', { name: 'Предыдущие выпуски' }),
  );
  expect(previous.getByText(count)).toBeTruthy();
  expect(previous.getByText(reason)).toBeTruthy();
  expect(
    previous.getAllByRole('link').map((link) => link.getAttribute('href')),
  ).toEqual(expectedLinks);
});

test('a failed local template shows its own release diagnosis', () => {
  navigation.params = { workspace: workspaceId };
  render(
    <WorkResults
      view={{
        ...workView,
        generations: [release(true, 'TEMPLATE_ASSET_READ_FAILED')],
      }}
      confirmDisabled={false}
      generateDisabled={false}
      busy={false}
      hasDraft={false}
      onConfirm={() => {}}
      onGenerate={() => {}}
      onReview={() => {}}
    />,
  );
  expect(
    screen.getByText(
      'Не удалось прочитать файл шаблона из поставки приложения.',
    ),
  ).toBeTruthy();
  expect(screen.getAllByRole('link')).toHaveLength(2);
});
