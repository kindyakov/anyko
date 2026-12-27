import { expect, mock, test } from 'bun:test';

import { render, screen, within } from '@testing-library/react';

import { workspaceId, workView } from '../../../../test/fixtures';

import { WorkSources } from './work-sources';

void mock.module('next/navigation', () => ({
  useParams: () => ({ workspace: workspaceId }),
}));

test('показывает охват рядом с файлом и отдельно обозначает непрочитанный хвост таблицы', () => {
  const documentId = 'c29dcf2a-dc7c-499e-babe-f699bd511e6a';
  render(
    <WorkSources
      view={{
        ...workView,
        documents: [
          {
            id: documentId,
            filename: 'Учебная таблица.pdf',
            status: 'succeeded',
            createdAt: workView.work.createdAt,
          },
        ],
        sourceCoverage: [
          {
            documentId,
            revision: 1,
            incompleteCatalog: false,
            pages: [
              { label: 'Страница 1', status: 'partially_delivered' },
              { label: 'Страница 2', status: 'processed' },
              { label: 'Страница 3', status: 'unreadable' },
            ],
            remainingTables: [
              {
                fragmentId: 'table.1',
                position: 'Страница 1',
                remainingCharacters: 400,
                incomplete: false,
              },
            ],
          },
        ],
      }}
      disabled={{
        upload: false,
        analyze: false,
        remove: false,
        attach: false,
        updateRecognition: false,
      }}
      batch={{
        uploads: [],
        fillDisabled: false,
        fill: false,
        select: () => Promise.resolve(0),
        clear: () => {},
        submit: async () => {},
        fillAccepted: () => {},
      }}
      batchBusy={false}
      retryDisabled={false}
      removing={false}
      retryingId={undefined}
      onAnalyze={() => {}}
      onAnalysisAccepted={() => {}}
      onDelete={async () => {}}
      onOpen={() => {}}
      onRetry={() => {}}
    />,
  );

  const files = within(
    screen.getByRole('list', { name: 'Прикреплённые файлы' }),
  );
  expect(files.getByText('Подготовлен')).toBeTruthy();
  expect(files.getByText('Страница 1 · передана частично')).toBeTruthy();
  expect(files.getByText('Страница 2 · результат сохранён')).toBeTruthy();
  expect(files.getByText('Страница 3 · не читается')).toBeTruthy();
  expect(
    files.getByText('Страница 1 · таблица, 400 знаков не передано'),
  ).toBeTruthy();
});
