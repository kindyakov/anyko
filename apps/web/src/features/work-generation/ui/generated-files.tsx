'use client';
import { Download, FileType2 } from 'lucide-react';

import { downloadGeneratedFile, type WorkView } from '@anyko/contracts/works';
import { buttonStyles, Spinner, stagger } from '@anyko/ui';

import { endpointUrl } from '@/lib/api/call';
import { useWorkspaceId } from '@/lib/api/workspace';

function fileFailureText(code: string | null) {
  switch (code) {
    case 'PACKAGE_TEMPLATE_MISMATCH':
    case 'TEMPLATE_NOT_FOUND':
      return 'Закреплённый шаблон формы отсутствует.';
    case 'TEMPLATE_READ_FAILED':
      return 'Не удалось прочитать закреплённый шаблон формы.';
    case 'TEMPLATE_ASSET_READ_FAILED':
      return 'Не удалось прочитать файл шаблона из поставки приложения.';
    case 'TEMPLATE_CHECKSUM_MISMATCH':
      return 'Контрольная сумма шаблона отличается от утверждённой.';
    case 'DOCUMENT_WRITE_FAILED':
      return 'Не удалось сохранить сформированный файл.';
    case 'GENERATION_INTERRUPTED':
      return 'Выпуск прервался до сохранения файла.';
    default:
      return 'Не удалось сформировать файл из шаблона.';
  }
}

export function GeneratedFiles({
  workId,
  generation,
  large = false,
}: {
  workId: string;
  generation: WorkView['generations'][number];
  large?: boolean;
}) {
  const workspaceId = useWorkspaceId();
  return (
    <ul
      className={`grid gap-3 ${large ? 'md:grid-cols-2 xl:grid-cols-3' : ''}`}
    >
      {generation.files.map((file, index) => (
        <li
          key={file.id}
          className={`animate-rise glass flex items-center gap-3 rounded-2xl border border-white/[0.07] p-4 ${stagger(index)}`}
        >
          <span className="relative grid size-12 shrink-0 place-items-center rounded-xl border border-sky-300/20 bg-sky-400/[0.06] text-sky-200">
            <FileType2 size={22} strokeWidth={1.5} />
            <span className="absolute -right-1.5 -bottom-1.5 rounded-md border border-white/10 bg-[#1b1b20] px-1 text-[9px] font-semibold text-zinc-300">
              DOCX
            </span>
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm leading-5 font-medium">{file.title}</p>
            {file.status === 'failed' ? (
              <p role="status" className="mt-1 text-xs text-red-300">
                {fileFailureText(file.errorCode)}
              </p>
            ) : file.status === 'queued' ? (
              <p className="text-muted mt-1 flex items-center gap-1.5 text-xs">
                <Spinner className="size-3" /> Формируется
              </p>
            ) : (
              <p className="text-muted mt-1 truncate text-xs">
                {file.filename}
              </p>
            )}
          </div>
          {file.status === 'succeeded' && (
            <a
              href={endpointUrl(downloadGeneratedFile, {
                params: {
                  workspaceId,
                  workId,
                  generationId: generation.id,
                  fileId: file.id,
                },
              })}
              className={buttonStyles({
                variant: 'secondary',
                size: 'icon-sm',
              })}
              aria-label={`Скачать DOCX: ${file.title}`}
              title="Скачать DOCX"
            >
              <Download size={16} />
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}
