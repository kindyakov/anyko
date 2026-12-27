import { FileSearch, ShieldCheck } from 'lucide-react';

import { Button, StatusPill } from '@anyko/ui';

export function ConfirmFactsCard({
  confirmed,
  busy,
  disabled,
  onConfirm,
  onReview,
}: {
  confirmed: boolean;
  busy: boolean;
  disabled: boolean;
  onConfirm: () => void;
  onReview: () => void;
}) {
  return (
    <li
      className={`relative overflow-hidden rounded-3xl border p-6 ${confirmed ? 'glass border-emerald-400/25 bg-emerald-400/[0.04]' : 'glass border-white/[0.08]'}`}
    >
      <span className="font-heading text-brand-hot text-xs font-bold">01</span>
      <div className="mt-2 flex items-start justify-between gap-3">
        <h2 className="font-heading text-xl font-bold">Подтвердите сведения</h2>
        {confirmed && <StatusPill tone="success">Подтверждено</StatusPill>}
      </div>
      <p className="text-muted mt-2 text-sm leading-6">
        Подтверждение фиксирует текущую версию сведений: документы будут
        сформированы как итоговые, а не черновые.
      </p>
      <div className="mt-5 flex flex-wrap gap-3">
        {confirmed ? (
          <Button variant="secondary" onClick={onReview}>
            Вернуться к сведениям
          </Button>
        ) : (
          <>
            <Button loading={busy} disabled={disabled} onClick={onConfirm}>
              <ShieldCheck size={17} />
              Подтвердить сведения
            </Button>
            <Button variant="secondary" onClick={onReview}>
              <FileSearch size={16} aria-hidden />
              Проверить ещё раз
            </Button>
          </>
        )}
      </div>
    </li>
  );
}
