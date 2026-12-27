import type { MaterialType } from '../application/material-findings';

const opening = '\n<material-findings>\n';
const closing = '\n</material-findings>';

export function materialFindingInstructions(
  types: readonly MaterialType[],
  field?: 'summary',
) {
  if (!types.length) return '';
  return `\nПосле обычной сводки${field ? ' в конце строки summary' : ''} можно добавить необязательную заметку в отдельном блоке ${opening.trim()} … ${closing.trim()}. Внутри блока помести только JSON-массив объектов {"requirementKey":"ключ вида","documentId":"ID прочитанного исходника","page":2,"fragmentId":"ID фрагмента"}. Укажи только фактически увиденный документ, даже если его реквизиты неразборчивы. Простое упоминание другого документа в тексте и значения из полей работы не отмечай. Для PDF укажи известную физическую страницу, для блока DOCX — известный fragmentId. Для фотографии достаточно самого файла, точная цитата не нужна. Укажи только известные адреса. Эта заметка не влияет на поручение. Не запрашивай чтение ради неё. Если новых наблюдений нет или заметка не помещается, опусти её целиком. Виды материалов: ${JSON.stringify(types)}.`;
}

export function splitMaterialFindingReply(text: string) {
  const reply = text.trimEnd();
  const openingIndex = reply.lastIndexOf(opening);
  if (openingIndex < 1 || !reply.endsWith(closing)) return { summary: text };

  const summary = reply.slice(0, openingIndex);
  const end = reply.length - closing.length;
  const start = openingIndex + opening.length;
  if (end < start || end - start > 12_000) return { summary };
  try {
    return {
      summary,
      materialFindings: JSON.parse(reply.slice(start, end)) as unknown,
    };
  } catch {
    return { summary };
  }
}
