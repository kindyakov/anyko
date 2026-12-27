import { expect, mock, test } from 'bun:test';

import { render, screen, within } from '@testing-library/react';

import { workspaceId, workView } from '../../../../test/fixtures';

import { SourceChanges } from './source-changes';
import { WorkSources } from './work-sources';

void mock.module('next/navigation', () => ({
  useParams: () => ({ workspace: workspaceId }),
}));

test.each([
  {
    counters: { processed: 1 },
    expected: 'Обработан 1 файл, ещё 1 файл не учтён',
  },
  {
    counters: { processed: 0, delivered: 1 },
    expected: 'Передан агенту 1 файл, ещё 1 файл не учтён',
  },
  { counters: { processed: 0 }, expected: 'Ещё 1 файл не учтён' },
])('согласует число файлов в сводке «$expected»', ({ counters, expected }) => {
  render(
    <SourceChanges
      changes={{
        ...counters,
        added: ['c29dcf2a-dc7c-499e-babe-f699bd511e6a'],
        recognitionUpdated: [],
      }}
    />,
  );
  expect(screen.getByText(expected)).toBeTruthy();
});

test.each([
  { counters: { processed: 5 }, expected: 'Обработано 5, ещё 2 не учтены' },
  {
    counters: { processed: 0, delivered: 5 },
    expected: 'Передано агенту 5, ещё 2 не учтены',
  },
  {
    counters: { processed: 2, delivered: 3 },
    expected: 'Обработано 2, передано агенту 3, ещё 2 не учтены',
  },
])(
  'показывает «$expected» и непрочитанный хвост таблицы',
  ({ counters, expected }) => {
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
          sourceChanges: {
            ...counters,
            added: [documentId, '1790c966-3679-485c-a629-e37e4885dfbf'],
            recognitionUpdated: [
              {
                documentId: '4af9ac9f-a495-4740-b333-c6c51890b97c',
                previousRevision: 1,
              },
            ],
          },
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

    expect(screen.getByText(expected)).toBeTruthy();
    expect(
      screen.getByText(
        'Обновлено распознавание у файлов: 1. Проверьте основания.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Учесть новые' })).toBeTruthy();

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
  },
);
