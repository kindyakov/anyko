import { z } from 'zod';

import type { ChatSourceReader } from '../../modules/agents';
import type { AgentEvidenceRef } from '../../modules/facts';
import {
  literalScanQuote,
  literalSourceQuote,
} from '../../platform/source-quote';
import { factEvidenceQuoteMaxLength } from '../../profiles/candidate';
import type { scanCheckSchema } from '../../profiles/scan-check';
import {
  scanReadQuestion,
  type ScanRequisite,
  scanRequisiteSchema,
} from '../../profiles/scan-reading';

export const visualReadSchema = z.strictObject({
  documentId: z.uuid(),
  revision: z.number().int().positive(),
  fragmentId: z.string(),
  description: z.string().nullable(),
  neutral: z.literal(true).optional(),
  requisites: z.array(scanRequisiteSchema).optional(),
  costs: z.array(z.number().nonnegative().nullable()).optional(),
});
type VisualRead = z.infer<typeof visualReadSchema>;
type ScanCheck = z.infer<typeof scanCheckSchema>;

function readKey({
  documentId,
  fragmentId,
  requisites,
}: {
  documentId: string;
  fragmentId: string;
  requisites?: readonly ScanRequisite[] | undefined;
}) {
  return JSON.stringify([documentId, fragmentId, requisites ?? []]);
}

export function trackDraftEvidence(
  reader: ChatSourceReader | undefined,
  documents: readonly { id: string; revision: number }[],
  saved: readonly VisualRead[] = [],
) {
  const revisions = new Map(
    documents.map(({ id, revision }) => [id, revision]),
  );
  const reads = new Map(
    saved
      .filter(
        ({ documentId, revision, neutral }) =>
          neutral && revisions.get(documentId) === revision,
      )
      .map((read) => [readKey(read), read]),
  );
  const observedReader: ChatSourceReader | undefined = reader && {
    catalog: (documentId) => reader.catalog(documentId),
    original: (documentId, fragmentId, question, signal) =>
      reader.original(documentId, fragmentId, question, signal),
    async repeatOriginal(documentId, fragmentId, requisites, signal) {
      const revision = revisions.get(documentId);
      const key = readKey({ documentId, fragmentId, requisites });
      const previous = reads.get(key);
      if (previous?.description != null) {
        return {
          kind: 'visual_description',
          description: previous.description,
          costs: previous.costs ?? [],
        };
      }
      const result = await reader.original(
        documentId,
        fragmentId,
        scanReadQuestion(requisites),
        signal,
      );
      if (result.kind !== 'native' && revision !== undefined) {
        const read = {
          documentId,
          revision,
          fragmentId,
          requisites: [...requisites],
          description:
            result.kind === 'visual_description' ? result.description : null,
          costs: [...(previous?.costs ?? []), ...(result.costs ?? [])],
          neutral: true as const,
        };
        reads.set(readKey(read), read);
      }
      return result;
    },
  };
  return {
    reader: observedReader,
    visualReads: () => [...reads.values()],
    async verifyEvidence(ref: AgentEvidenceRef, requisite?: ScanRequisite) {
      const revision = revisions.get(ref.documentId);
      if (!reader || revision === undefined) return null;
      const catalog = await reader.catalog(ref.documentId);
      const fragment = catalog?.fragments.find(
        ({ id }) => id === ref.fragmentId,
      );
      if (catalog?.revision !== revision || !fragment) return null;
      const source =
        fragment.text ??
        fragment.rows
          ?.map((row) => row.map(({ text }) => text).join(' | '))
          .join('\n');
      const match = requisite ? literalScanQuote : literalSourceQuote;
      const original = match(source, ref.quote);
      const observations = [...reads.values()].filter(
        ({ documentId, fragmentId, requisites }) =>
          documentId === ref.documentId &&
          fragmentId === ref.fragmentId &&
          (requisite === undefined ||
            !requisites ||
            requisites.includes(requisite)),
      );
      const repeated = observations.map(({ description }) =>
        match(description ?? undefined, ref.quote),
      );
      const { page } = fragment;
      const address = {
        documentId: ref.documentId,
        imagePath: null,
        fragment: { revision, id: fragment.id },
        ...(page && { page }),
      };
      if (requisite && (fragment.raster || fragment.origin !== 'native')) {
        const comparisons = observations.filter(({ description }) =>
          description?.trim(),
        );
        let status: ScanCheck['status'];
        if (!observations.length) status = 'required';
        else if (!comparisons.length) status = 'unavailable';
        else if (!source?.trim()) status = 'missing_first';
        else if (
          !original ||
          comparisons.length !== repeated.filter(Boolean).length
        )
          status = 'different';
        else status = 'matching';
        const proof = {
          ...address,
          quote: original ?? source?.slice(0, factEvidenceQuoteMaxLength) ?? '',
          scanCheck: {
            status,
            first: fragment.origin,
            reads: observations.map(
              ({ description, costs, requisites }, index) => ({
                text:
                  repeated[index] ??
                  description?.slice(0, factEvidenceQuoteMaxLength) ??
                  null,
                costs: costs ?? [],
                ...(requisites &&
                  requisites.length > 1 && { shared: true as const }),
              }),
            ),
          },
        };
        return status === 'matching' ? proof : { missingRepeat: proof };
      }
      const visibleQuote = repeated.find(Boolean);
      const quote = original ?? visibleQuote;
      if (!quote || (fragment.origin === 'unverified' && !visibleQuote))
        return null;
      return { ...address, quote };
    },
  };
}
