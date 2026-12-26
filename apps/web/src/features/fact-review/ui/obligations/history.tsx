import type { DocumentPackage } from '@anyko/contracts/catalog';
import type {
  BalanceEvidence,
  ObligationField,
  ObligationState,
  WorkView,
} from '@anyko/contracts/works';
import { Button, Disclosure } from '@anyko/ui';

import type { OpenSource } from '../review/source-fragments';

import { evidenceLabel } from './evidence';

type History = NonNullable<ObligationState[ObligationField]>['history'];

function HistoryEvidence({
  evidence,
  view,
  onOpen,
}: {
  evidence: BalanceEvidence | null;
  view: WorkView;
  onOpen: OpenSource;
}) {
  const file = view.documents.find(
    ({ id, readyRevision }) =>
      id === evidence?.documentId && readyRevision === evidence.revision,
  );
  return (
    <span>
      {evidenceLabel(view, evidence)}
      {evidence && file && (
        <Button
          variant="ghost"
          size="xs"
          onClick={() => {
            onOpen(file, undefined, {
              quote: '',
              revision: evidence.revision,
              fragmentId: evidence.fragmentId,
            });
          }}
        >
          Открыть фрагмент
        </Button>
      )}
    </span>
  );
}

export function ObligationHistory({
  history,
  field,
  view,
  onOpen,
}: {
  history: History;
  field: DocumentPackage['fields'][number];
  view: WorkView;
  onOpen: OpenSource;
}) {
  return (
    <Disclosure title="История обязательств">
      <ul className="grid gap-2 py-2">
        {[...history].reverse().map((entry) => {
          const {
            before,
            after,
            beforeEvidence,
            afterEvidence,
            beforePosition,
            afterPosition,
            exclusionReason,
          } = entry;
          const caption =
            after?.contractNumber ??
            before?.contractNumber ??
            after?.name ??
            before?.name ??
            'Обязательство';
          return (
            <li
              key={`${String(entry.revision)}-${entry.id}`}
              className="grid gap-1 rounded-lg border border-white/10 p-2 text-xs"
            >
              <p className="font-semibold">
                {caption} · редакция {entry.revision}
              </p>
              {exclusionReason ? (
                <p>Исключено · {exclusionReason}</p>
              ) : (
                <>
                  {beforePosition !== null &&
                    afterPosition !== null &&
                    beforePosition !== afterPosition && (
                      <p>
                        Порядок строки · {beforePosition + 1} →{' '}
                        {afterPosition + 1}
                      </p>
                    )}
                  {field.columns
                    .filter(
                      ({ key }) =>
                        key !== 'creditorRef' &&
                        (before?.[key] ?? null) !== (after?.[key] ?? null),
                    )
                    .map(({ key, label }) => (
                      <p key={key}>
                        {label} · {before?.[key] ?? 'не указано'} →{' '}
                        {after?.[key] ?? 'не указано'}
                      </p>
                    ))}
                  {before?.creditorRef !== after?.creditorRef && before && (
                    <p>Изменена связь с кредитором.</p>
                  )}
                  {JSON.stringify(beforeEvidence) !==
                    JSON.stringify(afterEvidence) && (
                    <p>
                      Основание ·{' '}
                      <HistoryEvidence
                        evidence={beforeEvidence}
                        view={view}
                        onOpen={onOpen}
                      />
                      {' → '}
                      <HistoryEvidence
                        evidence={afterEvidence}
                        view={view}
                        onOpen={onOpen}
                      />
                    </p>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </Disclosure>
  );
}
