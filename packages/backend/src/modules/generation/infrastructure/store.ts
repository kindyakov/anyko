import { z } from 'zod';

import type { Database } from '@anyko/database';

import type { GenerationStore } from '..';
import { transactionHandle, type Tx } from '../../../platform/transactions';
import { storedFieldValuesSchema } from '../../../profiles/fields';
import { generationFileSchema, generationSchema } from '../schemas';

export function createGenerationStore(
  db: Pick<Database, 'workGeneration' | 'workGenerationFile' | 'workArtifact'>,
): GenerationStore {
  return {
    async create(input) {
      const { files, ...record } = input;
      await db.workGeneration.create({ data: record });
      await db.workGenerationFile.createMany({
        data: files.map((file) => ({
          ...file,
          workspaceId: input.workspaceId,
          workId: input.workId,
          generationId: input.id,
          packageVersion: input.packageVersion,
        })),
      });
    },
    async get(workspaceId, workId, id) {
      const row = await db.workGeneration.findFirst({
        where: { workspaceId, workId, id },
        include: { files: { orderBy: { filename: 'asc' } } },
      });
      return row
        ? {
            ...row,
            values: storedFieldValuesSchema.parse(row.values),
            files: row.files.map((file) =>
              generationFileSchema
                .extend({
                  key: z.string().nullable(),
                  checksum: z.string().nullable(),
                })
                .parse(file),
            ),
          }
        : null;
    },
    async file(workspaceId, workId, generationId, fileId) {
      const row = await db.workGenerationFile.findFirst({
        where: {
          workspaceId,
          workId,
          generationId,
          ...(fileId && { id: fileId }),
        },
        orderBy: { filename: 'asc' },
        select: {
          filename: true,
          status: true,
          key: true,
          checksum: true,
          generation: { select: { confirmed: true, referenceDate: true } },
        },
      });
      return row
        ? {
            ...row,
            status: generationFileSchema.shape.status.parse(row.status),
          }
        : null;
    },
    async readDefaultDocumentDate(workspaceId, workId) {
      const first = await db.workGeneration.findFirst({
        where: { workspaceId, workId, defaultDocumentDate: { not: null } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { defaultDocumentDate: true },
      });
      return first?.defaultDocumentDate ?? null;
    },
    async list(workspaceId, workId) {
      return (
        await db.workGeneration.findMany({
          where: { workspaceId, workId },
          orderBy: { createdAt: 'desc' },
          take: 30,
          include: { files: { orderBy: { filename: 'asc' } } },
        })
      ).map((row) =>
        generationSchema.parse({
          ...row,
          createdAt: row.createdAt.toISOString(),
        }),
      );
    },
    async publish(input) {
      await db.workGenerationFile.updateMany({
        where: {
          workspaceId: input.workspaceId,
          workId: input.workId,
          generationId: input.id,
          id: input.fileId,
          status: 'queued',
        },
        data: { status: 'succeeded', key: input.key, checksum: input.checksum },
      });
    },
    async failFile(workspaceId, generationId, fileId, errorCode) {
      await db.workGenerationFile.updateMany({
        where: { workspaceId, generationId, id: fileId, status: 'queued' },
        data: { status: 'failed', errorCode },
      });
    },
    finish: (workspaceId, id) => finishGeneration(db, workspaceId, id),
    async fail(workspaceId, id) {
      await db.workGenerationFile.updateMany({
        where: { workspaceId, generationId: id, status: 'queued' },
        data: { status: 'failed', errorCode: 'GENERATION_INTERRUPTED' },
      });
      await finishGeneration(db, workspaceId, id);
    },
    async stage(workspaceId, workId, key) {
      await db.workArtifact.create({ data: { workspaceId, workId, key } });
    },
    async keys(workspaceId, workId) {
      const [artifacts, published] = await Promise.all([
        db.workArtifact.findMany({
          where: { workspaceId, workId },
          select: { key: true },
        }),
        db.workGenerationFile.findMany({
          where: { workspaceId, workId, key: { not: null } },
          select: { key: true },
        }),
      ]);
      return [
        ...new Set(
          [...artifacts, ...published].flatMap(({ key }) => (key ? [key] : [])),
        ),
      ];
    },
    async erase(workspaceId, workId) {
      await db.workGeneration.deleteMany({ where: { workspaceId, workId } });
      await db.workArtifact.deleteMany({ where: { workspaceId, workId } });
    },
  };
}

async function finishGeneration(
  db: Pick<Database, 'workGeneration' | 'workGenerationFile'>,
  workspaceId: string,
  id: string,
) {
  const files = await db.workGenerationFile.findMany({
    where: { workspaceId, generationId: id },
    select: { status: true },
  });
  const ready = files.filter(({ status }) => status === 'succeeded').length;
  const status =
    ready === 0 ? 'failed' : ready === files.length ? 'succeeded' : 'partial';
  await db.workGeneration.updateMany({
    where: { workspaceId, id },
    data: { status },
  });
  return status;
}

// Результаты генерации внутри транзакции действия: токен превращается в клиент транзакции драйвера.
export function generationStoreFor(tx: Tx): GenerationStore {
  return createGenerationStore(
    transactionHandle<
      Pick<Database, 'workGeneration' | 'workGenerationFile' | 'workArtifact'>
    >(tx),
  );
}
