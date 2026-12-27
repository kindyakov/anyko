import type { ChatSourceFragment } from './chat';

export type SourcePart = Pick<
  ChatSourceFragment,
  'kind' | 'origin' | 'partial'
> & {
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
  process(
    this: void,
    input: {
      documentId: string;
      fragmentIds: string[];
      note: string;
    },
  ): Promise<boolean>;
  remaining(
    this: void,
    documentId: string,
    offset: number,
    limit: number,
  ):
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
  progress(this: void): {
    documentId: string;
    revision: number;
    pending: number;
    deliveredParts: number;
    incompleteCatalog: boolean;
    notes: { fragmentId: string; note: string }[];
  }[];
}
