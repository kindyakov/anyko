import { z } from 'zod';

import { Disclosure } from '@anyko/ui';

const findingSchema = z.object({
  field: z.string(),
  label: z.string(),
  explanation: z.string(),
  reviewedValue: z.string(),
  evidence: z.array(
    z.object({
      documentId: z.string(),
      imagePath: z.string().nullable(),
      filename: z.string().optional(),
      quote: z.string(),
    }),
  ),
});
const reviewSchema = z.object({
  total: z.number().int().nonnegative(),
  checked: z.number().int().nonnegative(),
  findings: z.array(findingSchema),
  unverified: z.array(z.object({ field: z.string(), label: z.string() })),
});

export function readFilledFieldReview(output: string | null) {
  if (!output) return undefined;
  try {
    return reviewSchema.safeParse(JSON.parse(output)).data;
  } catch {
    return undefined;
  }
}

export function FilledFieldReview({
  review,
}: {
  review: z.infer<typeof reviewSchema>;
}) {
  const { checked, total, findings, unverified } = review;
  return (
    <div className="grid gap-2">
      <p className="text-muted">
        Проверено полей: {checked} из {total}. Возможных расхождений:{' '}
        {findings.length}.
      </p>
      {findings.length > 0 && (
        <ul className="grid gap-3">
          {findings.map(
            ({ field, label, explanation, evidence, reviewedValue }) => (
              <li key={field} className="grid gap-1">
                <p>
                  <strong>{label}</strong> · {explanation}
                </p>
                <p className="text-muted break-words whitespace-pre-wrap">
                  Проверенное значение — {reviewedValue}
                </p>
                {evidence.map(
                  ({ documentId, imagePath, filename, quote }, index) => (
                    <blockquote
                      key={JSON.stringify([
                        documentId,
                        imagePath,
                        quote,
                        index,
                      ])}
                      className="text-muted border-l border-current pl-2"
                    >
                      {filename && (
                        <span className="block text-xs">{filename}</span>
                      )}
                      {quote}
                    </blockquote>
                  ),
                )}
              </li>
            ),
          )}
        </ul>
      )}
      {unverified.length > 0 && (
        <Disclosure title={`Осталось проверить: ${String(unverified.length)}`}>
          <ul className="text-muted list-disc pl-5">
            {unverified.map(({ field, label }) => (
              <li key={field}>{label}</li>
            ))}
          </ul>
        </Disclosure>
      )}
    </div>
  );
}
