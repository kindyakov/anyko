'use client';

import { useState } from 'react';

import type { PackageComparison } from '@anyko/contracts/works';
import { Button, Disclosure } from '@anyko/ui';

import { PackagePreview } from './package-preview';

const changeText = {
  added: 'Добавлено',
  removed: 'Удалено',
  changed: 'Изменено',
};

const roleNames: Readonly<Record<string, string>> = {
  debtor: 'должник',
  court: 'суд',
  sro: 'СРО',
  representative: 'представитель',
};

function roleLabel(field: { label: string; role: string | null } | null) {
  if (!field) return '';
  const role = field.role && (roleNames[field.role] ?? field.role);
  return role ? `${field.label} (${role})` : field.label;
}

export function PackageComparisonDetails({
  comparison,
}: {
  comparison: PackageComparison;
}) {
  const [side, setSide] = useState<'before' | 'after'>('after');
  const rendering = comparison.renderings[side];
  const incompatible = comparison.roles.filter(
    ({ transfer }) => transfer === 'review',
  );
  const retained = comparison.roles.filter(
    ({ transfer, hasDecision }) => transfer === 'keep' && hasDecision,
  );
  const needsReview = new Set(comparison.renderings.after.needsReview);
  const added = comparison.roles.filter(({ transfer }) => transfer === 'new');
  return (
    <div className="space-y-4">
      <div className="grid gap-3 md:grid-cols-2">
        <section>
          <h3 className="font-heading font-bold">Формы</h3>
          {comparison.forms.length ? (
            <ul className="text-muted mt-2 space-y-1 text-sm">
              {comparison.forms.map(({ id, change, before, after }) => (
                <li key={id}>
                  {changeText[change]} · {after?.title ?? before?.title}
                  <div className="text-xs">
                    {before?.version}
                    {before && after && ' → '}
                    {after?.version}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted text-sm">Формы совпадают</p>
          )}
        </section>
        <section>
          <h3 className="font-heading font-bold">Требования</h3>
          {comparison.requirements.length ? (
            <ul className="text-muted mt-2 space-y-1 text-sm">
              {comparison.requirements.map(({ key, change, before, after }) => (
                <li key={key}>
                  {changeText[change]} · {before}
                  {before && after && ' → '}
                  {after}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted text-sm">Требования совпадают</p>
          )}
        </section>
      </div>
      {(incompatible.length > 0 || added.length > 0 || retained.length > 0) && (
        <Disclosure
          title="Перенос сведений"
          className="rounded-xl border border-white/10 px-4"
        >
          <ul className="text-muted mb-3 space-y-1 text-sm">
            {incompatible.map(({ key, before, after, hasDecision }) => (
              <li key={key}>
                {roleLabel(before)}
                {after ? ` → ${roleLabel(after)}` : ''}
                {hasDecision
                  ? ' · значение останется в прежней редакции'
                  : ' · поле не переносится'}
              </li>
            ))}
            {added.map(({ key, after }) => (
              <li key={key}>{roleLabel(after)} · новое поле</li>
            ))}
            {retained.map(({ key, after }) => (
              <li key={key}>
                {roleLabel(after)}
                {needsReview.has(key)
                  ? ' · сохранится, нужна сверка'
                  : ' · сохранится'}
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
      <section>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h3 className="font-heading mr-2 font-bold">Результат заполнения</h3>
          <Button
            size="sm"
            variant="secondary"
            aria-pressed={side === 'before'}
            onClick={() => {
              setSide('before');
            }}
          >
            Текущая версия
          </Button>
          <Button
            size="sm"
            variant="secondary"
            aria-pressed={side === 'after'}
            onClick={() => {
              setSide('after');
            }}
          >
            Выбранная версия
          </Button>
        </div>
        <PackagePreview
          key={side}
          pack={rendering.package}
          context={rendering.context}
          values={rendering.values}
          needsReview={rendering.needsReview}
          readOnly
          disabled
          onChange={() => undefined}
        />
      </section>
    </div>
  );
}
