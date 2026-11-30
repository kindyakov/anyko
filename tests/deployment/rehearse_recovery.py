"""Synthetic recovery against disposable Linux PostgreSQL, Redis and RustFS."""
import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import io
import json
import os
from pathlib import Path
import sys
import subprocess
import tempfile
import time
from types import SimpleNamespace
from zipfile import ZipFile, ZipInfo

import boto3
from botocore.config import Config

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'infra' / 'deploy'))
from recovery import Bucket, Project, checkpoint_quiesced, digest, encode, restore_point
from release import ROLES, load_manifest

WORKSPACE = 'recovery-tenant'
PDF = 'sources/recovery-tenant/01911111-1111-7111-8111-111111111111.pdf'
ERASED = 'sources/recovery-tenant/01911111-1111-7111-8111-111111111112.pdf'
PAID = 'sources/recovery-tenant/01911111-1111-7111-8111-111111111113.png'
DOCX = 'generated/recovery-tenant/work-1/prior.docx'
KEY = '10' * 32


class LinuxFixture(Project):
    def __init__(self, args, manifest, postgres):
        self.args = SimpleNamespace(docker=args.docker, command_timeout=60)
        self.source, self.images, self.manifest_digest = load_manifest(manifest)
        self.pg = postgres
        self.prefix = ('exec', '-i', postgres)
        self.env = os.environ.copy()
        self.settings = {'LLM_CONFIG_ENCRYPTION_KEY': KEY}
        self.fixture = args

    def docker(self, *command, stdin=None, stdout=subprocess.PIPE, input_data=None):
        return subprocess.run([self.args.docker, *command], stdin=stdin, stdout=stdout,
                              input=input_data, check=True, timeout=self.args.command_timeout).stdout

    def unknown(self, stage):
        raise RuntimeError(f'recovery fixture command outcome is unknown: {stage}')

    def compose(self, *command, **kwargs):
        if command[0] == 'exec':
            return self.docker(*self.prefix, *command[3:], **kwargs)
        assert command[0] == 'run'
        args = self.fixture
        return self.docker(
            'run', '--rm', '-i', '--network', args.network, '-v', f'{ROOT.as_posix()}:/recovery:ro',
            '-e', f'DATABASE_URL=postgresql://anyko:{args.password}@{self.pg}:5432/anyko',
            '-e', f'REDIS_URL=redis://{args.redis}:6379',
            '-e', f'S3_ENDPOINT=http://{args.s3}:9000', '-e', f'S3_BUCKET=recovery-{args.run_id}-restored',
            '-e', 'S3_ACCESS_KEY=anyko105demo', '-e', 'S3_SECRET_KEY=anyko105-rehearsal-only',
            '-e', f'LLM_CONFIG_ENCRYPTION_KEY={KEY}', '-e', 'MINERU_BASE_URL=http://unreachable:8020',
            args.tools, 'sh', '-ec',
            'cp -r /recovery/packages/backend/src/. /app/packages/backend/src/; '
            'cp -r /recovery/apps/worker/src/. /app/apps/worker/src/; '
            'cd /app/apps/worker; bun src/bootstrap/recover.ts', **kwargs,
        )

    def fence_command(self):
        return [self.args.docker, *self.prefix, *super().fence_command()[7:]]

    @contextmanager
    def fence(self):
        with super().fence() as pid:
            self.sql('SELECT count(*) FROM "SourceDocument";')
            try:
                self.sql("""SET lock_timeout='300ms'; UPDATE "AnykoWorkspace" SET name='raced';""")
            except subprocess.CalledProcessError:
                pass
            else:
                raise AssertionError('writer crossed the snapshot fence')
            yield pid

    def quiesced(self, fence_pid=b'0'):
        assert self.sql("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() "
                        f"AND pid NOT IN (pg_backend_pid(), {int(fence_pid)});").strip() == b'0'
        return {'postgres': self.pg}

    def prepare_target(self):
        assert self.sql("SELECT to_regclass('public.\"Run\"');").strip() == b''
        assert self.docker('exec', self.fixture.redis, 'redis-cli', 'dbsize').strip() == b'0'


def fixture_objects():
    pdf = (ROOT / 'tests/e2e/fixtures/source.pdf').read_bytes()
    with io.BytesIO() as buf:
        with ZipFile(buf, 'w') as archive:
            archive.writestr(ZipInfo('[Content_Types].xml'), '<Types/>')
            archive.writestr(ZipInfo('word/document.xml'), '<document>Anyko recovery</document>')
        docx = buf.getvalue()
    return {PDF: pdf, ERASED: pdf, PAID: b'synthetic image; provider must not run', DOCX: docx}


def seed(project, working, files):
    project.sql("""
INSERT INTO "AnykoWorkspace" (id,name) VALUES ('recovery-tenant','Recovery'),('other-tenant','Other') ON CONFLICT DO NOTHING;
INSERT INTO "Work" (id,"workspaceId","packageVersion",title,"createdBy","updatedAt")
VALUES ('work-1','recovery-tenant','technical-document-v1','Synthetic','actor',now()) ON CONFLICT DO NOTHING;
INSERT INTO "WorkUploadGroup" (id,"workspaceId","workId","actorId")
VALUES (1,'recovery-tenant','work-1','actor') ON CONFLICT DO NOTHING;
INSERT INTO "WorkGeneration" (id,"workspaceId","workId",revision,confirmed,values,"packageVersion",status)
VALUES ('generation-prior','recovery-tenant','work-1',0,false,'{}','technical-document-v1','succeeded'),
       ('generation-queued','recovery-tenant','work-1',0,false,'{}','technical-document-v1','queued') ON CONFLICT DO NOTHING;
""")
    for key, content in files.items():
        working.put(key, content)
        if key == DOCX:
            project.sql(f"""
INSERT INTO "WorkGenerationFile" (id,"workspaceId","workId","generationId","packageVersion","templateVersion",
  title,filename,status,key,checksum)
SELECT 'prior-file','recovery-tenant','work-1','generation-prior',"packageVersion","templateVersion",
       'Prior','prior.docx','succeeded','{key}','{digest(content)}'
FROM "PackageDocument" WHERE "packageVersion"='technical-document-v1' LIMIT 1 ON CONFLICT (id) DO UPDATE SET checksum=EXCLUDED.checksum;
""")
        else:
            doc_id = Path(key).stem
            project.sql(f"""
INSERT INTO "SourceDocument" (id,"workspaceId",filename,"sourceKey","sourceChecksum","requestKey",size,"createdBy")
VALUES ('{doc_id}','{WORKSPACE}','{Path(key).name}','{key}','{digest(content)}','{doc_id}',{len(content)},'actor') ON CONFLICT DO NOTHING;
""")
    project.sql(f"""
INSERT INTO "Run" (id,"workspaceId","documentId",revision,"workId",kind,status,"inputRevision","generationId",
                  "initiatedBy","correlationId","updatedAt","documentIds","modelSnapshot") VALUES
 ('pdf','{WORKSPACE}','{Path(PDF).stem}',1,NULL,'document.ocr','queued',NULL,NULL,'actor','pdf',now(),NULL,NULL),
 ('paid','{WORKSPACE}','{Path(PAID).stem}',1,NULL,'document.ocr','queued',NULL,NULL,'actor','paid',now(),NULL,NULL),
 ('docx','{WORKSPACE}',NULL,NULL,'work-1','work.generation','queued',0,'generation-queued','actor','docx',now(),'[]',jsonb_build_object('vision','','extraction','')) ON CONFLICT DO NOTHING;
INSERT INTO "RunOutbox" (id,"workspaceId","runId","deliveredAt","leaseUntil","leaseToken")
SELECT id,"workspaceId",id,now(),NULL,NULL FROM "Run" ON CONFLICT DO NOTHING;
""")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('docker', 'network', 'source', 'target', 'redis', 's3', 's3-port', 'tools', 'password', 'run-id'):
        parser.add_argument('--' + name, required=True)
    args = parser.parse_args()
    manifest = encode({'sourceSha': 'a' * 40, 'images': {role: f'{role}@sha256:' + 'b' * 64 for role in ROLES}})
    source = LinuxFixture(args, manifest, args.source)
    target = LinuxFixture(args, manifest, args.target)
    s3 = boto3.client('s3', endpoint_url=f'http://127.0.0.1:{args.s3_port}',
                      aws_access_key_id='anyko105demo', aws_secret_access_key='anyko105-rehearsal-only',
                      config=Config(s3={'addressing_style': 'path'}), region_name='us-east-1')
    working, archive, restored = (Bucket(s3, f'recovery-{args.run_id}-{name}') for name in ('working', 'archive', 'restored'))
    working.create_working()
    archive.create_working()
    s3.put_bucket_versioning(Bucket=archive.name, VersioningConfiguration={'Status': 'Enabled'})
    initial = {'schema': 1, 'installation': 'fixture', 'records': []}
    archive.put('deletions.json', encode(initial))
    files = fixture_objects()
    source.sql("""DELETE FROM "AnykoWorkspace" WHERE id='lost-after-point';""")
    seed(source, working, files)
    with tempfile.TemporaryDirectory() as temp:
        temp = Path(temp)
        captured = checkpoint_quiesced(source, working, archive, 'fixture', 'key-v1', 'secrets-v1', temp)
        # Simulate confirmed physical deletion after the snapshot, followed by loss of the source host.
        record = [1, 'document', WORKSPACE, Path(ERASED).stem]
        initial['records'].append(record)
        etag = s3.head_object(Bucket=archive.name, Key='deletions.json')['ETag']
        s3.put_object(Bucket=archive.name, Key='deletions.json', Body=encode(initial), IfMatch=etag)
        # A contiguous but shorter head must fail with version history still present.
        published = s3.head_object(Bucket=archive.name, Key='deletions.json')['ETag']
        truncated = {'schema': 1, 'installation': 'fixture', 'records': []}
        s3.put_object(Bucket=archive.name, Key='deletions.json', Body=encode(truncated), IfMatch=published)
        try:
            archive.journal('fixture')
        except ValueError as error:
            assert 'lost previously recorded history' in str(error)
        else:
            raise AssertionError('truncated deletion history was accepted')
        etag = s3.head_object(Bucket=archive.name, Key='deletions.json')['ETag']
        s3.put_object(Bucket=archive.name, Key='deletions.json', Body=encode(initial), IfMatch=etag)
        s3.delete_object(Bucket=working.name, Key=ERASED)
        source.sql("""INSERT INTO "AnykoWorkspace" (id,name) VALUES ('lost-after-point','Lost') ON CONFLICT DO NOTHING;""")
        loss = datetime.now(timezone.utc)
        started = time.monotonic()
        outcome, _ = restore_point(target, restored, archive, captured, manifest, 'fixture', temp)
        assert outcome['queued'] == 2, outcome
        assert outcome['heldUploadGroups'] == [
            {'groupId': '1', 'workspaceId': WORKSPACE, 'workId': 'work-1'},
        ]
        assert outcome['held'] == [{'workspaceId': WORKSPACE, 'runId': 'paid', 'kind': 'document.ocr'}]
        assert target.sql("""SELECT count(*) FROM "RunOutbox" WHERE "deliveredAt" IS NOT NULL;""").strip() == b'2'
        assert target.sql("""SELECT "errorCode" FROM "Run" WHERE id='paid';""").strip() == b'RESTORE_OUTCOME_UNCERTAIN'
        assert target.sql("""SELECT count(*) FROM "AnykoWorkspace" WHERE id='lost-after-point';""").strip() == b'0'
        assert target.sql(f"""SELECT count(*) FROM "SourceDocument" WHERE id='{Path(ERASED).stem}';""").strip() == b'0'
        assert restored.get(PDF) == files[PDF]
        assert restored.get(DOCX) == files[DOCX]
        assert target.docker('exec', args.redis, 'redis-cli', 'llen', 'bull:ocr:wait').strip() == b'1'
        assert target.docker('exec', args.redis, 'redis-cli', 'llen', 'bull:render:wait').strip() == b'1'
        assert s3.list_objects_v2(Bucket=restored.name, Prefix=ERASED)['KeyCount'] == 0
        print(json.dumps({
            'checkpointAgeAtLossSeconds': (loss - datetime.fromisoformat(captured['capturedAt'])).total_seconds(),
            'offlineRestoreAndVerificationSeconds': round(time.monotonic() - started, 3),
            'postCheckpointWritesLost': 1,
            'objectsRead': 2, 'outcome': outcome,
        }))


if __name__ == '__main__':
    main()
