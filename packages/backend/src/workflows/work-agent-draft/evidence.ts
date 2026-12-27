import type { ChatSourceReader } from '../../modules/agents';
import type { AgentEvidenceRef } from '../../modules/facts';
import { literalSourceQuote } from '../../platform/source-quote';

export function trackDraftEvidence(
  reader: ChatSourceReader | undefined,
  documents: readonly { id: string }[],
) {
  const repeats = new Map<string, string>();
  const observedReader: ChatSourceReader | undefined = reader && {
    catalog: (documentId) => reader.catalog(documentId),
    async original(documentId, fragmentId, question, signal) {
      const result = await reader.original(
        documentId,
        fragmentId,
        question,
        signal,
      );
      if (result.kind === 'visual_description')
        repeats.set(documentId + '/' + fragmentId, result.description);
      return result;
    },
  };
  return {
    reader: observedReader,
    async verifyEvidence(ref: AgentEvidenceRef, repeat: boolean) {
      if (!reader || !documents.some(({ id }) => id === ref.documentId))
        return null;
      const catalog = await reader.catalog(ref.documentId);
      const fragment = catalog?.fragments.find(
        ({ id }) => id === ref.fragmentId,
      );
      if (!catalog || !fragment || fragment.kind === 'gap') return null;
      const source =
        fragment.text ??
        fragment.rows
          ?.map((row) => row.map(({ text }) => text).join(' | '))
          .join('\n');
      const repeated = literalSourceQuote(
        repeats.get(ref.documentId + '/' + ref.fragmentId),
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
