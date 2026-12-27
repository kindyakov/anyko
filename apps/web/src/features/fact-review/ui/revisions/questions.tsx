import type { WorkView } from '@anyko/contracts/works';
import { Button, Notice } from '@anyko/ui';

import { useDraftAction } from '../../api/draft-revisions';
import {
  draftActionError,
  proposalRejectionText,
} from '../../model/draft-revision-errors';
import { type OpenSource, SourceFragments } from '../review/source-fragments';
import { CandidateValue } from '../work-fields';

type Question = NonNullable<WorkView['facts']['questions']>[number];

export function DraftQuestions({
  questions,
  view,
  busy,
  allowApply,
  onOpen,
}: {
  questions: readonly Question[];
  view: WorkView;
  busy: boolean;
  allowApply: boolean;
  onOpen: OpenSource;
}) {
  const decision = useDraftAction(view.work);
  const immutable =
    busy ||
    (!view.availability.confirm.available &&
      view.availability.confirm.reason === 'FORBIDDEN');
  return (
    <section className="mt-4 grid gap-2" aria-label="Открытые вопросы">
      {questions.map(
        ({
          id,
          explanation,
          evidence,
          previous,
          previousEvidence,
          proposed,
          proposalRejection,
        }) => (
          <div
            key={id}
            className="grid gap-3 rounded-xl border border-amber-400/20 bg-amber-400/5 p-3"
          >
            <div className="grid gap-1">
              <p className="text-xs font-semibold text-amber-200">
                Вопрос Anyko
              </p>
              <p className="text-sm">{explanation}</p>
            </div>
            <div className="grid gap-3 text-sm sm:grid-cols-2">
              <div>
                <p className="text-muted text-xs">Прежнее значение</p>
                {previous === null ? (
                  <p>Пропуск</p>
                ) : (
                  <CandidateValue value={previous} />
                )}
                {previousEvidence.length > 0 && (
                  <SourceFragments
                    evidence={previousEvidence}
                    documents={view.documents}
                    onOpen={onOpen}
                    title="Прежние источники"
                  />
                )}
              </div>
              <div>
                <p className="text-muted text-xs">Спорный вариант</p>
                {proposed === undefined ? (
                  <p>
                    {proposalRejection
                      ? proposalRejectionText[proposalRejection]
                      : 'Агент не указал вариант'}
                  </p>
                ) : (
                  <CandidateValue value={proposed} />
                )}
              </div>
            </div>
            <SourceFragments
              evidence={evidence}
              documents={view.documents}
              onOpen={onOpen}
              title="Основание вопроса"
            />
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="secondary"
                disabled={immutable || decision.isPending}
                onClick={() => {
                  decision.mutate({
                    kind: 'question',
                    questionId: id,
                    action: 'keep',
                  });
                }}
              >
                Оставить сохранённое значение
              </Button>
              {allowApply && typeof proposed === 'string' && (
                <Button
                  size="sm"
                  disabled={immutable || decision.isPending}
                  onClick={() => {
                    decision.mutate({
                      kind: 'question',
                      questionId: id,
                      action: 'apply',
                    });
                  }}
                >
                  Принять вариант
                </Button>
              )}
            </div>
          </div>
        ),
      )}
      {decision.isError && (
        <Notice tone="warning" role="alert">
          {draftActionError(decision.error)}
        </Notice>
      )}
    </section>
  );
}
