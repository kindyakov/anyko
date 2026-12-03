import './markdown-modules';

export function instructionText(markdown: string): string {
  return markdown.replaceAll('\r\n', '\n').trim();
}

export function instructionSections(markdown: string): (key: string) => string {
  const sections = new Map<string, string>();
  for (const section of instructionText(markdown).split(/^## /m).slice(1)) {
    const headingEnd = section.indexOf('\n');
    const key = section.slice(0, headingEnd);
    const text = section.slice(headingEnd + 1).trim();
    if (headingEnd < 0 || !text || sections.has(key)) {
      throw new Error(`Invalid instruction section: ${key}`);
    }
    sections.set(key, text);
  }
  return (key) => {
    const text = sections.get(key);
    if (text === undefined)
      throw new Error(`Missing instruction section: ${key}`);
    return text;
  };
}

export function renderInstruction(
  template: string,
  values: Readonly<Record<string, string>>,
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    const value = values[key];
    if (value === undefined || !Object.hasOwn(values, key)) {
      throw new Error(`Missing instruction value: ${key}`);
    }
    return value;
  });
}
