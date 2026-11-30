import { addAbortSignal, Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';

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
  casAttempts: z.number().int().min(1).max(10).default(5),
  deadlineMs: z.number().int().min(100).max(10_000).default(3000),
});

const journal = z.object({
  schema: z.literal(1),
  installation: id,
  records: deletionRecords,
});

export function createDeletionJournal(
  input: z.input<typeof deletionJournalConfig>,
) {
  const config = deletionJournalConfig.parse(input);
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

  const verifyVersioning = async (abortSignal: AbortSignal) => {
    const versioning = await client.send(
      new GetBucketVersioningCommand({
        Bucket: config.bucket,
      }),
      { abortSignal },
    );
    if (versioning.Status !== 'Enabled')
      throw new Error('DELETION_JOURNAL_VERSIONING_REQUIRED');
  };
  const read = async (abortSignal: AbortSignal) => {
    const current = await client.send(new GetObjectCommand(location), {
      abortSignal,
    });
    const body = current.Body;
    if (body instanceof Readable) addAbortSignal(abortSignal, body);
    const state = journal.parse(
      JSON.parse((await body?.transformToString()) ?? ''),
    );
    abortSignal.throwIfAborted();
    if (
      state.installation !== config.installation ||
      !current.ETag ||
      !current.VersionId ||
      current.VersionId === 'null' ||
      state.records.some(([sequence], index) => sequence !== index + 1)
    )
      throw new Error('DELETION_JOURNAL_COVERAGE_UNVERIFIED');
    return { state, etag: current.ETag };
  };
  const record: RecordDeletion = async (type, workspaceId, targetId) => {
    id.parse(workspaceId);
    id.parse(targetId);
    const abortSignal = AbortSignal.timeout(config.deadlineMs);
    await verifyVersioning(abortSignal);
    for (let attempt = 1; attempt <= config.casAttempts; attempt++) {
      abortSignal.throwIfAborted();
      const { state, etag } = await read(abortSignal);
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
            IfMatch: etag,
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
        if (attempt === config.casAttempts)
          throw new Error('DELETION_JOURNAL_CONTENTION', { cause: error });
        await delay(25 * 2 ** (attempt - 1), undefined, {
          signal: abortSignal,
        });
      }
    }
  };
  return {
    record,
    async ready() {
      const signal = AbortSignal.timeout(config.deadlineMs);
      await verifyVersioning(signal);
      await read(signal);
    },
    stop: () => {
      client.destroy();
    },
  };
}
