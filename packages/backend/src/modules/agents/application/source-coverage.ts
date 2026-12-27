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

export interface DraftSourceCoverage {
  prepare(input: {
    documentId: string;
    revision: number;
    incompleteCatalog: boolean;
    parts: SourcePart[];
  }): Promise<void>;
  delivered(deliveries: SourceDelivery[]): Promise<void>;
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
