import { z } from 'zod';

import type { ChatSourceReader } from '../../modules/agents';
import type { AgentEvidenceRef } from '../../modules/facts';
import { literalSourceQuote } from '../../platform/source-quote';

export const visualReadSchema = z.strictObject({
  documentId: z.uuid(),
  revision: z.number().int().positive(),
  fragmentId: z.string(),
  description: z.string(),
  neutral: z.literal(true).optional(),
});
type VisualRead = z.infer<typeof visualReadSchema>;

const fragmentKey = (documentId: string, fragmentId: string) =>
  documentId + '/' + fragmentId;

export function trackDraftEvidence(
  reader: ChatSourceReader | undefined,
  documents: readonly { id: string; revision: number }[],
  saved: readonly VisualRead[] = [],
) {
  const revisions = new Map(
    documents.map(({ id, revision }) => [id, revision]),
  );
  const repeats = new Map(
    saved
      .filter(
        ({ documentId, revision, neutral }) =>
          neutral && revisions.get(documentId) === revision,
      )
      .map((read) => [fragmentKey(read.documentId, read.fragmentId), read]),
  );
  const observedReader: ChatSourceReader | undefined = reader && {
    catalog: (documentId) => reader.catalog(documentId),
    original: (documentId, fragmentId, question, signal) =>
      reader.original(documentId, fragmentId, question, signal),
    async repeatOriginal(documentId, fragmentId, signal) {
      const result = await reader.original(
        documentId,
        fragmentId,
        'Дословно перепиши читаемый текст на изображении. Сохрани заголовки и порядок строк. Если часть нечитаема, обозначь пропуск.',
        signal,
      );
      const revision = revisions.get(documentId);
      if (result.kind === 'visual_description' && revision !== undefined)
        repeats.set(fragmentKey(documentId, fragmentId), {
          documentId,
          revision,
          fragmentId,
          description: result.description,
          neutral: true,
        });
      return result;
    },
  };
  return {
    reader: observedReader,
    visualReads: () => [...repeats.values()],
    async verifyEvidence(ref: AgentEvidenceRef, repeat: boolean) {
      const revision = revisions.get(ref.documentId);
      if (!reader || revision === undefined) return null;
      const catalog = await reader.catalog(ref.documentId);
      const fragment = catalog?.fragments.find(
        ({ id }) => id === ref.fragmentId,
      );
      if (
        catalog?.revision !== revision ||
        !fragment ||
        fragment.kind === 'gap'
      )
        return null;
      const source =
        fragment.text ??
        fragment.rows
          ?.map((row) => row.map(({ text }) => text).join(' | '))
          .join('\n');
      const repeated = literalSourceQuote(
        repeats.get(fragmentKey(ref.documentId, ref.fragmentId))?.description,
        ref.quote,
      );
      const original = literalSourceQuote(source, ref.quote);
      if (repeat && fragment.origin !== 'native' && (!original || !repeated))
        return 'SCAN_REPEAT_REQUIRED' as const;
      const quote = original ?? repeated;
      if (!quote || (fragment.origin === 'unverified' && !repeated))
        return null;
      const { page } = fragment;
      return {
        documentId: ref.documentId,
        imagePath: null,
        quote,
        fragment: { revision: catalog.revision, id: fragment.id },
        ...(page && { page }),
      };
    },
  };
}
