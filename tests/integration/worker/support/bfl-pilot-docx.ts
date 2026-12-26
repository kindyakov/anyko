import { strFromU8, unzipSync } from 'fflate';

export function pilotDocxFragments(bytes: Uint8Array) {
  const document = unzipSync(bytes)['word/document.xml'];
  if (!document) throw new Error('Missing document.xml in pilot fixture');
  const xml = strFromU8(document);
  const fragments = [
    ...xml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/gu),
  ].flatMap(([paragraph], index) => {
    const text = [...paragraph.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/gu)]
      .map(([, item]) => item)
      .join('');
    const block = index + 1;
    return text
      ? [
          {
            id: `b${String(block)}`,
            kind: 'text' as const,
            origin: 'native' as const,
            text,
            position: { type: 'docx' as const, block },
          },
        ]
      : [];
  });
  return {
    markdown: fragments.map(({ text }) => text).join('\n\n'),
    processorVersion: 'pilot-docx-fixture',
    images: [],
    fragmentCatalog: { version: 1 as const, truncated: false, fragments },
  };
}
