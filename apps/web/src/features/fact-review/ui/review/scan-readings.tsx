import type { WorkView } from '@anyko/contracts/works';

type ScanCheck = NonNullable<
  WorkView['facts']['candidates'][number]['evidence'][number]['scanCheck']
>;

const originalLabels = {
  ocr: 'Локальное распознавание',
  unverified: 'Данные локальной подготовки',
  unread: 'Локальное чтение недоступно',
  native: 'Текст документа',
} satisfies Record<ScanCheck['first'], string>;

const statusLabels = {
  matching: 'Два чтения совпали',
  different: 'Чтения расходятся',
  required: 'Нужно повторное чтение оригинала',
  unavailable: 'Повторное чтение недоступно',
  missing_first: 'Локальное чтение недоступно для сверки',
} satisfies Record<ScanCheck['status'], string>;

export function ScanReadings({
  check,
  quote,
}: {
  check: ScanCheck;
  quote: string;
}) {
  return (
    <div className="grid gap-2 text-sm">
      <p className="font-medium">{statusLabels[check.status]}</p>
      <div>
        <p className="text-muted text-xs">{originalLabels[check.first]}</p>
        <blockquote className="wrap-anywhere whitespace-pre-wrap">
          {quote || 'Текст недоступен'}
        </blockquote>
      </div>
      {check.reads.map(({ text, costs, shared }, index) => (
        <div key={index}>
          <p className="text-muted text-xs">Повторное чтение оригинала</p>
          <blockquote className="wrap-anywhere whitespace-pre-wrap">
            {text || 'Текст недоступен'}
          </blockquote>
          {shared && costs.length > 0 && (
            <p className="text-muted text-xs">
              Общее обращение для нескольких реквизитов
            </p>
          )}
          {(costs.length ? costs : text ? [null] : []).map((cost, call) => (
            <p key={call} className="text-muted text-xs">
              {cost === null
                ? 'Стоимость неизвестна'
                : 'Стоимость по данным провайдера · ' +
                  String(cost).replace('.', ',')}
            </p>
          ))}
        </div>
      ))}
    </div>
  );
}
