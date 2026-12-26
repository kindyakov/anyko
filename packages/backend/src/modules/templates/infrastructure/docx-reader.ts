import { DOMParser, onErrorStopParsing } from '@xmldom/xmldom';
import Docxtemplater from 'docxtemplater';
import PizZip from 'pizzip';

export function docxBindings(bytes: Uint8Array) {
  const zip = new PizZip(bytes, { checkCRC32: true });
  const parser = new DOMParser({ onError: onErrorStopParsing });
  for (const part of zip.file(/\.(?:xml|rels)$/u)) {
    try {
      parser.parseFromString(part.asText(), 'application/xml');
    } catch (error) {
      throw new Error(`Malformed XML in ${part.name}`, { cause: error });
    }
  }
  const tags = new Map<string, 'scalar' | 'loop' | 'cell'>();
  const add = (tag: string, kind: 'scalar' | 'loop' | 'cell') => {
    if (tags.has(tag) && tags.get(tag) !== kind)
      throw new Error(`Conflicting DOCX tag shape ${tag}`);
    tags.set(tag, kind);
  };
  const inspect: Docxtemplater.DXT.Module = {
    priority: 10,
    postparse(parts, options) {
      // Docxtemplater calls postparse again for the interior of each loop.
      // Its type declaration omits the options object passed at runtime.
      if ('basePart' in options) return parts;
      let row = 0;
      let nextRow = 0;
      let loop: { key: string; row: number; cells: number } | undefined;
      for (const part of parts) {
        if (part.tag === 'w:tr' && part.position === 'start') row = ++nextRow;
        if (part.tag === 'w:tr' && part.position === 'end') row = 0;
        if (part.type !== 'placeholder') continue;
        const key = part.value;
        if (!/^[a-zA-Z][a-zA-Z0-9_]*$/u.test(key))
          throw new Error(`Invalid DOCX tag ${key}`);
        if (part.module === 'loop') {
          const { location, inverted } = part as typeof part & {
            location: 'start' | 'end';
            inverted?: boolean;
          };
          if (location === 'start' && !loop && !inverted) {
            loop = { key, row, cells: 0 };
            add(key, 'loop');
          } else if (
            location === 'end' &&
            loop?.key === key &&
            loop.row === row &&
            loop.cells
          ) {
            loop = undefined;
          } else {
            throw new Error(`Invalid DOCX loop ${key}`);
          }
        } else if (part.module) {
          throw new Error(`Unsupported DOCX tag ${key}`);
        } else if (loop) {
          loop.cells++;
          add(`${loop.key}.${key}`, 'cell');
        } else {
          add(key, 'scalar');
        }
      }
      if (loop) throw new Error(`Invalid DOCX loop ${loop.key}`);
      return parts;
    },
  };
  new Docxtemplater(zip, {
    paragraphLoop: true,
    errorLogging: false,
    modules: [inspect],
  });
  return tags;
}
