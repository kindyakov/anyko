import type { ChatSourceFragment } from './chat';

type SourcePart = Pick<ChatSourceFragment, 'kind' | 'origin' | 'partial'> & {
  fragmentId: string;
  position: string;
  length: number;
};

export interface SourceDelivery {
  documentId: string;
  revision: number;
  fragmentId: string;
  from: number;
  to: number;
}

export type SourceRead =
  | (SourceDelivery & { original?: never })
  | (Pick<SourceDelivery, 'documentId' | 'revision' | 'fragmentId'> & {
      original: true;
    });

export interface DraftSourceCoverage {
  prepare(input: {
    documentId: string;
    revision: number;
    incompleteCatalog: boolean;
    parts: SourcePart[];
  }): Promise<void>;
  delivered(deliveries: SourceRead[]): Promise<void>;
  process: (input: {
    documentId: string;
    fragmentIds: string[];
    note: string;
  }) => Promise<'processed' | 'not_delivered' | 'incomplete_recognition'>;
  remaining: (
    documentId: string,
    offset: number,
    limit: number,
  ) =>
    | {
        parts: {
          fragmentId: string;
          position: string;
          totalLength: number;
          received: [number, number][];
          unreadable: boolean;
          originalRead?: true;
          incomplete: boolean;
        }[];
        nextOffset: number | null;
      }
    | undefined;
  progress: () => {
    documentId: string;
    revision: number;
    pending: number;
    deliveredParts: number;
    incompleteCatalog: boolean;
    notes: { fragmentId: string; note: string }[];
  }[];
}
