import type { MaterialType } from '../application/material-findings';

const opening = '<material-findings>';
const closing = '</material-findings>';
const openingLine = `\n${opening}`;

export function materialFindingInstructions(
  types: readonly MaterialType[],
  field?: 'summary',
) {
  if (!types.length) return '';
  return `\nПосле обычной сводки${field ? ' внутри значения summary' : ''} можно добавить необязательную заметку. Начни её с новой строки тегом ${opening} и заверши тегом ${closing}. После закрывающего тега ничего не добавляй. Между тегами помести только JSON-массив объектов {"requirementKey":"ключ вида","documentId":"ID прочитанного исходника","page":2,"fragmentId":"ID фрагмента"}. Укажи только фактически увиденный документ, даже если его реквизиты неразборчивы. Простое упоминание другого документа в тексте и значения из полей работы не отмечай. Для PDF укажи известную физическую страницу, для блока DOCX — известный fragmentId. Для фотографии достаточно самого файла, точная цитата не нужна. Укажи только известные адреса. Эта заметка не влияет на поручение. Не запрашивай чтение ради неё. Если новых наблюдений нет или заметка не помещается, опусти её целиком. Виды материалов: ${JSON.stringify(types)}.`;
}

export function splitMaterialFindingReply(text: string) {
  const reply = text.trimEnd();
  const openingIndex = reply.lastIndexOf(openingLine);
  if (openingIndex < 0) return { summary: text };

  const start = openingIndex + openingLine.length;
  const end = reply.lastIndexOf(closing);
  const trailing = end >= start ? reply.slice(end + closing.length) : '';
  if (trailing && trailing !== '.') return { summary: text };

  // Adjacent blocks form one malformed suffix. Preserve examples followed by prose.
  let suffixIndex = openingIndex;
  let prefix = reply.slice(0, suffixIndex).trimEnd();
  while (prefix.endsWith(closing)) {
    const previousIndex = prefix.lastIndexOf(openingLine);
    if (
      previousIndex < 0 ||
      prefix.indexOf(closing, previousIndex) !== prefix.length - closing.length
    )
      break;
    suffixIndex = previousIndex;
    prefix = prefix.slice(0, previousIndex).trimEnd();
  }
  const summaryEnd =
    reply[suffixIndex - 1] === '\r' ? suffixIndex - 1 : suffixIndex;
  const summary = reply.slice(0, summaryEnd);
  if (
    suffixIndex !== openingIndex ||
    trailing ||
    end < start ||
    end - start > 12_000
  )
    return { summary };
  try {
    return {
      summary,
      materialFindings: JSON.parse(reply.slice(start, end)) as unknown,
    };
  } catch {
    return { summary };
  }
}
