import { z } from 'zod';

import { maxMaterialFindings } from '../../../profiles/material-findings';
import {
  type MaterialType,
  type ObservedMaterialFinding,
  parseMaterialFindings,
} from '../application/material-findings';

import { observeToolResponses } from './observe-tool-responses';

type Address = {
  fragmentId: string;
  page?: number | undefined;
  block?: number | undefined;
};

export function createMaterialReadProof(
  types: readonly MaterialType[],
  documents: readonly { id: string; materialRaster?: boolean }[],
  budget: Parameters<typeof observeToolResponses>[0],
) {
  const { processor, record } = observeToolResponses(budget);
  const available = new Set(types.map(({ key }) => key));
  const images = new Set(
    documents
      .filter(({ materialRaster }) => materialRaster)
      .map(({ id }) => id),
  );
  const readImages = new Set<string>();
  const addresses = new Map<string, Map<string, Address>>();
  const accepted = new Map<
    string,
    ReturnType<typeof parseMaterialFindings>[number]
  >();
  return {
    processor: types.length ? processor : budget,
    input: types.length ? { materialFindings: z.unknown().optional() } : {},
    instructions: types.length
      ? ' В уже нужном вызове можно добавить materialFindings — необязательный массив отметок вида {requirementKey, documentId, page?, fragmentId?}. ' +
        'Отмечай сам увиденный документ, даже нечёткое фото. Упоминание документа и сведения из полей работы пропускай. ' +
        'Копируй точные адреса из предыдущего чтения. Для фотографии достаточно ID прочитанного файла. ' +
        'Не делай вызов ради отметок и не включай их в итог. Виды материалов: ' +
        JSON.stringify(types) +
        '.'
      : '',
    recordRead(
      toolCallId: string | undefined,
      documentId: string,
      text: string,
      locations: readonly Address[],
      raster = false,
    ) {
      record(toolCallId, () => {
        if (text && (raster || images.has(documentId)))
          readImages.add(documentId);
        const known = addresses.get(documentId) ?? new Map<string, Address>();
        for (const location of locations)
          known.set(location.fragmentId, location);
        addresses.set(documentId, known);
      });
    },
    accept(input: unknown) {
      for (const finding of parseMaterialFindings(input)) {
        if (accepted.size >= maxMaterialFindings) break;
        const { documentId, page, fragmentId, requirementKey } = finding;
        if (!available.has(requirementKey)) continue;
        const known = addresses.get(documentId);
        const fragment = fragmentId ? known?.get(fragmentId) : undefined;
        if (
          fragmentId
            ? !fragment || (page !== undefined && fragment.page !== page)
            : page !== undefined
              ? !known ||
                !Array.from(known.values()).some((row) => row.page === page)
              : !readImages.has(documentId)
        )
          continue;
        const key = JSON.stringify([
          documentId,
          page ?? fragment?.page,
          fragmentId,
          requirementKey,
        ]);
        accepted.set(key, finding);
      }
    },
    values: () => [...accepted.values()],
    boundValues: (): ObservedMaterialFinding[] =>
      [...accepted.values()].map((finding) => {
        const { documentId, fragmentId } = finding;
        const address = fragmentId
          ? addresses.get(documentId)?.get(fragmentId)
          : undefined;
        return {
          ...finding,
          page: finding.page ?? address?.page,
          block: address?.block,
        };
      }),
  };
}
