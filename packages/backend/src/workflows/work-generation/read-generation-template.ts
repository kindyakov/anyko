import { DiagnosticError } from '@anyko/logger';

import {
  checksum,
  type SourceStorage,
  StorageWriteOutcomeUnknown,
} from '../../modules/documents';
import type { WorkPackage } from '../work-package';

const DOCX =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export async function readGenerationTemplate(
  storage: SourceStorage,
  pack: WorkPackage,
  version: string,
  signal: AbortSignal,
) {
  const operation = 'work.generation.readTemplate';
  const template = pack.description.documents.find(
    (entry) => entry.version === version,
  );
  if (!template)
    throw new DiagnosticError({
      code: 'PACKAGE_TEMPLATE_MISMATCH',
      message: 'Шаблон формируемого файла отсутствует в пакете документов.',
      operation,
    });

  const key = `templates/${template.version}/${template.checksum}.docx`;
  let source: Uint8Array;
  try {
    if (!(await storage.exists(key)))
      await storage.put(key, pack.templateBytes(version), DOCX, signal);
    source = await storage.get(key, signal);
  } catch (error) {
    if (
      error instanceof StorageWriteOutcomeUnknown ||
      error instanceof DiagnosticError
    )
      throw error;
    throw new DiagnosticError(
      {
        code: 'TEMPLATE_READ_FAILED',
        message: 'Не удалось прочитать закреплённый шаблон формы.',
        operation,
      },
      { cause: error },
    );
  }
  if ((await checksum(source)) !== template.checksum)
    throw new DiagnosticError({
      code: 'TEMPLATE_CHECKSUM_MISMATCH',
      message: 'Контрольная сумма шаблона отличается от утверждённой.',
      operation,
    });
  return { template, source };
}
