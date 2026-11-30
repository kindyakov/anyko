import {
  GetBucketVersioningCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { z } from 'zod';

import type { RecordDeletion } from '../platform/deletion-record';

const id = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/);
const kind = z.enum(['document', 'work']);
export const deletionRecords = z.array(
  z.tuple([z.number().int().positive(), kind, id, id]),
);
export type DeletionRecord = z.infer<typeof deletionRecords>[number];

export const deletionJournalConfig = z.object({
  installation: id.refine((value) => value !== '.' && value !== '..'),
  endpoint: z.url(),
  bucket: z.string().min(1),
  accessKeyId: z.string().min(1),
  secretAccessKey: z.string().min(1),
});

const journal = z.object({
  schema: z.literal(1),
  installation: id,
  records: deletionRecords,
});

export function createDeletionJournal(
  config: z.infer<typeof deletionJournalConfig>,
) {
  const client = new S3Client({
    endpoint: config.endpoint,
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  });
  const location = {
    Bucket: config.bucket,
    Key: `anyko-recovery/${config.installation}/deletions.json`,
  };

  const record: RecordDeletion = async (type, workspaceId, targetId) => {
    id.parse(workspaceId);
    id.parse(targetId);
    const abortSignal = AbortSignal.timeout(3000);
    const versioning = await client.send(
      new GetBucketVersioningCommand({
        Bucket: config.bucket,
      }),
      { abortSignal },
    );
    if (versioning.Status !== 'Enabled')
      throw new Error('DELETION_JOURNAL_VERSIONING_REQUIRED');
    for (;;) {
      const current = await client.send(new GetObjectCommand(location), {
        abortSignal,
      });
      const state = journal.parse(
        JSON.parse((await current.Body?.transformToString()) ?? ''),
      );
      if (
        state.installation !== config.installation ||
        !current.ETag ||
        !current.VersionId ||
        current.VersionId === 'null' ||
        state.records.some(([sequence], index) => sequence !== index + 1)
      )
        throw new Error('DELETION_JOURNAL_COVERAGE_UNVERIFIED');
      if (
        state.records.some(
          ([, entryKind, workspace, target]) =>
            entryKind === type &&
            workspace === workspaceId &&
            target === targetId,
        )
      )
        return;
      state.records.push([
        state.records.length + 1,
        type,
        workspaceId,
        targetId,
      ]);
      try {
        const written = await client.send(
          new PutObjectCommand({
            ...location,
            IfMatch: current.ETag,
            Body: JSON.stringify(state),
            ContentType: 'application/json',
          }),
          { abortSignal },
        );
        if (!written.VersionId || written.VersionId === 'null')
          throw new Error('DELETION_JOURNAL_WRITE_UNVERIFIED');
        return;
      } catch (error) {
        if (
          !(error instanceof S3ServiceException) ||
          ![409, 412].includes(error.$metadata.httpStatusCode ?? 0)
        )
          throw error;
      }
    }
  };
  return { record, stop: () => client.destroy() };
}
