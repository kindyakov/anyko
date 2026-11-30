"""Quiesced checkpoint and offline restoration for a pinned Anyko release."""
import argparse
import hashlib
import json
import os
import re
import selectors
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager, nullcontext
from datetime import datetime, timezone
from pathlib import Path
from uuid import UUID, uuid4

from delivery import atomic_json, project_lock
from process import CommandOutcomeUnknown, run_client, supervised_client
from release import (
    COMPOSE, ROLES, SETTINGS, accepted_releases, common_arguments, load_manifest, prepare_state,
    external_mutation, operator_file_settings, private_file, verify_compose, verify_images,
)

ID = re.compile(r'[A-Za-z0-9_.-]{1,128}')
JOURNAL = 'deletions.json'
INVENTORY = Path(__file__).with_name('recovery-inventory.sql')


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encode(value):
    return json.dumps(value, separators=(',', ':')).encode()


def journal_checkpoint(installation, records):
    return {'installation': installation, 'sequence': len(records), 'sha256': digest(encode(records))}


def journal_records(installation, data):
    journal = json.loads(data)
    if journal['schema'] != 1 or journal['installation'] != installation:
        raise ValueError('wrong deletion journal')
    records = journal['records']
    if not isinstance(records, list):
        raise ValueError('invalid deletion journal')
    for sequence, record in enumerate(records, 1):
        if (not isinstance(record, list) or len(record) != 4
                or type(record[0]) is not int or record[0] != sequence
                or record[1] not in ('document', 'work')
                or not all(isinstance(id_, str) and ID.fullmatch(id_) for id_ in record[2:])):
            raise ValueError('invalid deletion journal sequence or record')
    return records


def deletion_suffix(checkpoint, data):
    installation = checkpoint['installation']
    records = journal_records(installation, data)
    sequence = checkpoint['sequence']
    if (type(sequence) is not int or not 0 <= sequence <= len(records)
            or journal_checkpoint(installation, records[:sequence]) != checkpoint):
        raise ValueError('deletion journal does not cover the recovery point')
    return records[sequence:]


class Bucket:
    def __init__(self, client, name, prefix=''):
        self.client, self.name, self.prefix = client, name, prefix

    def get(self, key):
        with self.client.get_object(Bucket=self.name, Key=self.prefix + key)['Body'] as body:
            return body.read()

    def journal(self, installation):
        if self.client.get_bucket_versioning(Bucket=self.name).get('Status') != 'Enabled':
            raise ValueError('deletion journal requires archive versioning')
        key = self.prefix + JOURNAL
        versions = []
        for page in self.client.get_paginator('list_object_versions').paginate(Bucket=self.name, Prefix=key):
            if any(marker['Key'] == key for marker in page.get('DeleteMarkers', [])):
                raise ValueError('deletion journal contains a delete marker')
            versions.extend(version for version in page.get('Versions', []) if version['Key'] == key)
        latest = [version['VersionId'] for version in versions if version['IsLatest']]
        if len(latest) != 1:
            raise ValueError('deletion journal head is missing or ambiguous')

        def read(version):
            response = self.client.get_object(Bucket=self.name, Key=key, VersionId=version)
            with response['Body'] as body:
                return journal_records(installation, body.read())

        records = read(latest[0])
        for version in versions:
            if version['VersionId'] == latest[0]:
                continue
            older = read(version['VersionId'])
            if older != records[:len(older)]:
                raise ValueError('deletion journal head lost previously recorded history')
        # A write between listing and reading invalidates this coverage check.
        if self.client.head_object(Bucket=self.name, Key=key).get('VersionId') != latest[0]:
            raise ValueError('deletion journal changed during coverage verification')
        return encode({'schema': 1, 'installation': installation, 'records': records})

    def put(self, key, data):
        self.client.put_object(Bucket=self.name, Key=self.prefix + key, Body=data, IfNoneMatch='*')

    def file(self, key, path):
        self.client.download_file(self.name, self.prefix + key, str(path))

    def upload(self, key, path):
        self.client.upload_file(str(path), self.name, self.prefix + key)

    def create_working(self):
        # Some S3 implementations accept CreateBucket on an existing owned bucket.
        if any(bucket['Name'] == self.name for page in self.client.get_paginator('list_buckets').paginate()
               for bucket in page['Buckets']):
            raise ValueError('restore requires a new working bucket')
        self.client.create_bucket(Bucket=self.name)
        self.assert_working()

    def assert_working(self):
        if self.client.get_bucket_versioning(Bucket=self.name).get('Status'):
            raise ValueError('working bucket must never have been versioned')


class Project:
    def __init__(self, args, manifest):
        self.source, self.images, self.manifest_digest = load_manifest(manifest)
        self.args = args
        self.operation_id = str(uuid4())
        self.env = {key: value for key, value in os.environ.items() if key not in SETTINGS
                    and key not in ('COMPOSE_ENV_FILES', 'COMPOSE_PROFILES', 'COMPOSE_PROJECT_NAME')}
        self.env.update({f'ANYKO_{role.upper()}_IMAGE': image for role, image in self.images.items()})
        self.env.update(ANYKO_RELEASE=self.source, **operator_file_settings(args))
        self.prefix = ('compose', '--project-name', args.project_name, '--file', str(COMPOSE),
                       '--env-file', str(args.env_file.resolve()), '--profile', 'operator')
        services = json.loads(self.compose('config', '--format', 'json'))['services']
        verify_compose(services, self.images)
        self.settings = services['worker']['environment']
        self.api_settings = services['api']['environment']

    def docker(self, *command, stdin=None, stdout=subprocess.PIPE, input_data=None, mutation=None):
        if input_data is not None:
            stdin = subprocess.PIPE
        with self.external(mutation) if mutation else nullcontext():
            code, data = run_client(
                [self.args.docker, *command], self.args.command_timeout, env=self.env,
                stdin=stdin, stdout=stdout, stderr=subprocess.PIPE, input_data=input_data,
                pass_fds=getattr(self.args, 'release_lock', ()),
            )
            if code:
                if mutation:
                    raise CommandOutcomeUnknown('recovery mutation requires terminal read-back')
                raise RuntimeError(f'Docker recovery command failed ({code})')
        return data

    def external(self, operation):
        return external_mutation(
            self.args, getattr(self.args, 'release_attempt', self.operation_id),
            getattr(self.args, 'release_digest', self.manifest_digest), operation,
        )

    def compose(self, *command, **kwargs):
        return self.docker(*self.prefix, *command, **kwargs)

    def sql(self, query):
        return self.compose('exec', '-T', 'postgres', 'psql', '-X', '-U', 'anyko', '-d', 'anyko',
                            '-v', 'ON_ERROR_STOP=1', '-qAt',
                            input_data=(f'SET statement_timeout = {self.args.command_timeout * 1000};\n'
                                        + query).encode())

    def require_source_release(self):
        for role in ('api', 'web', 'worker'):
            ids = self.compose('ps', '-aq', role).split()
            if len(ids) != 1:
                raise ValueError('checkpoint requires a stopped pinned release')
            info, = json.loads(self.docker('inspect', ids[0].decode()))
            if info['Config']['Image'] != self.images[role]:
                raise ValueError('stopped application containers do not match the release manifest')
            if role == 'api':
                environment = dict(value.split('=', 1) for value in info['Config']['Env'])
                for setting in ('RECOVERY_INSTALLATION', 'RECOVERY_S3_ENDPOINT', 'RECOVERY_S3_BUCKET', 'S3_BUCKET'):
                    if not environment.get(setting) or environment[setting] != self.api_settings[setting]:
                        raise ValueError('source API does not use the configured deletion journal and working storage')

    def quiesced(self, fence_pid=b'0'):
        containers = self.docker('ps', '-q', '--filter',
                                 f'label=com.docker.compose.project={self.args.project_name}').split()
        services = {}
        for container in containers:
            info, = json.loads(self.docker('inspect', container.decode()))
            role = info['Config']['Labels']['com.docker.compose.service']
            if role not in ('postgres', 'redis', 'mineru'):
                raise ValueError('checkpoint requires all writers and operator jobs stopped')
            if role in services or info['Config']['Image'] != self.images[role]:
                raise ValueError('running services do not match the release manifest')
            services[role] = info['Id']
        for role in ('api', 'web', 'worker'):
            ids = self.compose('ps', '-aq', role).split()
            for container in ids:
                info, = json.loads(self.docker('inspect', container.decode()))
                if info['Config']['Image'] != self.images[role]:
                    raise ValueError('stopped application containers do not match the release manifest')
        if 'postgres' not in services:
            raise ValueError('checkpoint requires the pinned PostgreSQL running')
        if self.sql("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() "
                    f"AND pid NOT IN (pg_backend_pid(), {int(fence_pid)});").strip() != b'0':
            raise ValueError('database has other connections')
        return services

    def prepare_target(self):
        for command in (('ps', '-aq'), ('volume', 'ls', '-q')):
            if self.docker(*command, '--filter',
                           f'label=com.docker.compose.project={self.args.project_name}').strip():
                raise ValueError('restore requires a fresh Compose project')
        self.compose('pull', '--policy', 'missing', *ROLES, mutation='recovery-pull')
        verify_images(self.docker, self.images, self.source)
        self.compose('up', '-d', '--no-deps', '--wait', '--wait-timeout', '180', '--pull', 'never',
                     'postgres', 'redis', 'mineru', mutation='recovery-dependencies')

    def fence_command(self):
        return [self.args.docker, *self.prefix, 'exec', '-T', 'postgres',
                'psql', '-X', '-U', 'anyko', '-d', 'anyko', '-v', 'ON_ERROR_STOP=1', '-qAt']

    @contextmanager
    def fence(self):
        """Hold PostgreSQL write locks while the separate dump session reads."""
        query = br"""BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
SET LOCAL idle_in_transaction_session_timeout = '20min';
SELECT format('LOCK TABLE %I.%I IN SHARE MODE;', schemaname, tablename)
FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
ORDER BY schemaname, tablename
\gexec
SELECT pg_backend_pid();
"""
        with self.external('postgres-snapshot-fence'):
            with supervised_client(
                self.fence_command(), self.args.command_timeout, env=self.env, stdin=subprocess.PIPE,
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, pass_fds=getattr(self.args, 'release_lock', ()),
            ) as process:
                process.stdin.write(query)
                process.stdin.flush()
                pid = self.fence_pid(process)
                if not pid.isdigit():
                    raise ValueError('could not acquire PostgreSQL snapshot fence')
                yield pid
                # Read through the same connection to prove its transaction survived.
                process.stdin.write(b'SELECT pg_backend_pid();\n')
                process.stdin.flush()
                if self.fence_pid(process) != pid:
                    raise ValueError('PostgreSQL snapshot fence was lost')
                process.stdin.write(b'ROLLBACK;\n\\q\n')
                process.stdin.close()
                try:
                    if process.wait(timeout=5):
                        raise CommandOutcomeUnknown('PostgreSQL snapshot fence did not close cleanly')
                except subprocess.TimeoutExpired as error:
                    raise CommandOutcomeUnknown('PostgreSQL snapshot fence close exceeded its deadline') from error

    def fence_pid(self, process):
        deadline = time.monotonic() + self.args.command_timeout
        pid = bytearray()
        with selectors.DefaultSelector() as selector:
            selector.register(process.stdout, selectors.EVENT_READ)
            while len(pid) < 16:
                remaining = deadline - time.monotonic()
                if remaining <= 0 or not selector.select(remaining):
                    raise CommandOutcomeUnknown('PostgreSQL snapshot fence exceeded its deadline')
                char = os.read(process.stdout.fileno(), 1)
                if not char or char == b'\n':
                    return bytes(pid)
                pid.extend(char)
        raise ValueError('invalid PostgreSQL snapshot fence response')

    def dump(self, path):
        with path.open('wb') as output:
            self.compose('exec', '-T', 'postgres', 'pg_dump', '-U', 'anyko', '-d', 'anyko',
                         '-Fc', '--no-owner', '--no-acl', stdout=output)

    def restore(self, path):
        with path.open('rb') as source:
            self.compose('exec', '-T', 'postgres', 'pg_restore', '-U', 'anyko', '-d', 'anyko',
                         '--exit-on-error', '--single-transaction', '--no-owner', '--no-acl', stdin=source,
                         mutation='postgres-restore')

    def inventory(self):
        return json.loads(self.sql(INVENTORY.read_text(encoding='utf-8')))


def sha_file(path):
    with path.open('rb') as source:
        return hashlib.file_digest(source, 'sha256').hexdigest()


def inventory_map(rows):
    result = {}
    for workspace, key, checksum, size, kind in rows:
        path = key.split('/')
        if (len(path) < 3 or path[0] not in ('sources', 'results', 'generated')
                or path[1] != workspace or any(not ID.fullmatch(segment) or segment in ('.', '..')
                                               for segment in path)
                or key in result):
            raise ValueError('invalid or duplicate scoped object key')
        result[key] = (checksum, size, kind)
    return result


def check_object(data, checksum, size, kind=None):
    if ((checksum is not None and digest(data) != checksum)
            or (size is not None and len(data) != size)
            or (kind == 'docx' and not data.startswith(b'PK\x03\x04'))):
        raise ValueError('object does not match its database metadata')


def checkpoint_quiesced(project, working, archive, installation, key_ref, secret_ref, temp):
    """Caller holds the release lock and keeps all writers fenced until return."""
    running = project.quiesced()
    with project.fence() as fence_pid:
        return capture_point(project, working, archive, installation, key_ref, secret_ref, temp, running, fence_pid)


def capture_point(project, working, archive, installation, key_ref, secret_ref, temp, running, fence_pid):
    captured = datetime.now(timezone.utc).isoformat()
    working.assert_working()
    if project.sql('SELECT count(*) FROM "ProcessingIo";').strip() != b'0':
        raise ValueError('checkpoint requires storage write outcomes to be reconciled')
    if project.sql('SELECT (SELECT count(*) FROM "DocumentDeletion" WHERE "completedAt" IS NULL)'
                   ' + (SELECT count(*) FROM "WorkDeletion" WHERE "completedAt" IS NULL);').strip() != b'0':
        raise ValueError('checkpoint requires pending deletion intents to finish')
    journal = journal_records(installation, archive.journal(installation))
    rows = project.inventory()
    db = temp / 'database.dump'
    project.dump(db)
    point = str(uuid4())
    prefix = f'points/{point}/'
    objects = {}
    for key, metadata in inventory_map(rows).items():
        data = working.get(key)
        check_object(data, *metadata)
        archive.put(prefix + 'objects/' + key, data)
        objects[key] = {'sha256': digest(data), 'size': len(data)}
    archive.upload(prefix + 'database.dump', db)
    if project.quiesced(fence_pid) != running or project.inventory() != rows:
        raise ValueError('checkpoint fence or inventory changed')
    if journal_records(installation, archive.journal(installation)) != journal:
        raise ValueError('deletion journal changed during checkpoint')
    return {
        'schema': 1, 'point': point, 'capturedAt': captured,
        'manifestSha256': project.manifest_digest, 'sourceSha': project.source,
        'images': project.images, 'encryptionKeyRef': key_ref, 'secretsRef': secret_ref,
        'databaseSha256': sha_file(db), 'objects': objects,
        'sourceWorkingBucket': working.name,
        'encryptionKeySha256': key_fingerprint(project.settings),
        'deletionCheckpoint': journal_checkpoint(installation, journal),
    }


def key_fingerprint(settings):
    key = settings['LLM_CONFIG_ENCRYPTION_KEY']
    if not re.fullmatch(r'[a-fA-F0-9]{64}', key):
        raise ValueError('invalid encryption key')
    return digest(bytes.fromhex(key))


def publish_checkpoint(project, manifest, working, archive, installation, key_ref, secret_ref, temp):
    accepted = accepted_releases(project.args)
    if accepted['current'] is not None and manifest.decode('utf-8') not in (
        accepted['current'], accepted['previous'],
    ):
        raise ValueError('checkpoint requires an accepted release whose image pins are protected')
    project.require_source_release()
    point = checkpoint_quiesced(project, working, archive, installation, key_ref, secret_ref, temp)
    prefix = point_prefix(point['point'])
    archive.put(prefix + 'manifest.json', manifest)
    verify_point(archive, point, archive.get(prefix + 'manifest.json'), temp)
    archive.put(prefix + 'point.json', encode(point))
    return point


def point_prefix(point):
    if str(UUID(point)) != point:
        raise ValueError('invalid recovery point identifier')
    return f'points/{point}/'


def verify_point(archive, catalog, manifest, temp):
    """Verify bytes and exact image pins before changing a restore target."""
    release, images, manifest_digest = load_manifest(manifest)
    if (catalog['schema'] != 1 or catalog['manifestSha256'] != manifest_digest
            or catalog['images'] != images or catalog['sourceSha'] != release):
        raise ValueError('recovery point release mismatch')
    prefix = point_prefix(catalog['point'])
    dump = temp / 'database.dump'
    archive.file(prefix + 'database.dump', dump)
    if sha_file(dump) != catalog['databaseSha256']:
        raise ValueError('database checksum mismatch')
    for key, metadata in catalog['objects'].items():
        check_object(archive.get(prefix + 'objects/' + key), metadata['sha256'], metadata['size'])
    return dump


def clients(settings):
    import boto3
    from botocore.config import Config

    def bucket(endpoint, name, access, secret, prefix=''):
        client = boto3.client('s3', endpoint_url=endpoint, aws_access_key_id=access,
                              aws_secret_access_key=secret, region_name='us-east-1',
                              config=Config(s3={'addressing_style': 'path'}, connect_timeout=10,
                                            read_timeout=60))
        return Bucket(client, name, prefix)

    installation = settings['RECOVERY_INSTALLATION']
    if not ID.fullmatch(installation) or installation in ('.', '..'):
        raise ValueError('invalid recovery installation identifier')
    fields = ('ENDPOINT', 'BUCKET', 'ACCESS_KEY', 'SECRET_KEY')
    working = bucket(*(settings[f'S3_{field}'] for field in fields))
    archive = bucket(*(settings[f'RECOVERY_S3_{field}'] for field in fields),
                     prefix=f'anyko-recovery/{installation}/')
    if working.name == archive.name:
        raise ValueError('working and recovery buckets must differ')
    return working, archive, installation


def restore_point(project, working, archive, catalog, manifest, installation, temp):
    if working.name == catalog['sourceWorkingBucket']:
        raise ValueError('restore requires a different working bucket from the source')
    if key_fingerprint(project.settings) != catalog['encryptionKeySha256']:
        raise ValueError('restore encryption key differs')
    db = verify_point(archive, catalog, manifest, temp)
    checkpoint = catalog['deletionCheckpoint']
    if checkpoint['installation'] != installation:
        raise ValueError('recovery installation mismatch')
    journal = archive.journal(installation)
    deletion_suffix(checkpoint, journal)
    deletions = journal_records(installation, journal)
    project.prepare_target()
    working.create_working()
    project.restore(db)
    rows = inventory_map(project.inventory())
    if rows.keys() != catalog['objects'].keys():
        raise ValueError('database and backup object inventories differ')
    prefix = point_prefix(catalog['point'])
    for key, metadata in rows.items():
        data = archive.get(prefix + 'objects/' + key)
        archived = catalog['objects'][key]
        check_object(data, archived['sha256'], archived['size'])
        check_object(data, *metadata)
        working.put(key, data)
        check_object(working.get(key), archived['sha256'], archived['size'])
    summary = project.compose('run', '-T', '--rm', '--no-deps', '--pull', 'never', 'worker',
                              'bun', 'src/bootstrap/recover.ts', input_data=encode(deletions),
                              mutation='recovery-replay')
    if journal_records(installation, archive.journal(installation)) != deletions:
        raise ValueError('deletion journal advanced during restore; keep ingress closed')
    project.quiesced()
    return json.loads(summary), journal_checkpoint(installation, deletions)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    common_arguments(parser)
    parser.add_argument('--manifest', type=Path, required=True)
    parser.add_argument('--operator-storage-file', type=Path, required=True)
    commands = parser.add_subparsers(dest='action', required=True)
    commands.add_parser('init-journal')
    checkpoint = commands.add_parser('checkpoint-quiesced')
    restore = commands.add_parser('restore-offline')
    restore.add_argument('point')
    activate = commands.add_parser('start-verified')
    activate.add_argument('point')
    activate.add_argument('--ingress-fenced', action='store_true', required=True)
    for command in (checkpoint, restore):
        command.add_argument('--encryption-key-ref', required=True)
        command.add_argument('--secrets-ref', required=True)
    args = parser.parse_args()
    prepare_state(args)
    for path in (args.env_file, args.operator_storage_file):
        private_file(path)
    manifest = args.manifest.read_bytes()
    with project_lock(args.state_dir) as lock, tempfile.TemporaryDirectory(dir=args.state_dir) as directory:
        args.release_lock = (lock,) if os.name == 'posix' else ()
        project = Project(args, manifest)
        credentials = json.loads(args.operator_storage_file.read_text(encoding='utf-8'))
        if set(credentials) != {'S3_ACCESS_KEY', 'S3_SECRET_KEY', 'RECOVERY_S3_ACCESS_KEY', 'RECOVERY_S3_SECRET_KEY'}:
            raise ValueError('invalid operator storage credential fields')
        working, archive, installation = clients({**project.settings, **credentials})
        temp = Path(directory)
        if args.action == 'init-journal':
            if archive.client.get_bucket_versioning(Bucket=archive.name).get('Status') != 'Enabled':
                raise ValueError('deletion journal requires archive versioning')
            with project.external('recovery-init-journal'):
                archive.put(JOURNAL, encode({'schema': 1, 'installation': installation, 'records': []}))
        elif args.action == 'checkpoint-quiesced':
            point = publish_checkpoint(project, manifest, working, archive, installation,
                                       args.encryption_key_ref, args.secrets_ref, temp)
            print(json.dumps({key: value for key, value in point.items() if key != 'objects'}))
        elif args.action == 'restore-offline':
            prefix = point_prefix(args.point)
            point = json.loads(archive.get(prefix + 'point.json'))
            original = archive.get(prefix + 'manifest.json')
            if original != manifest or point['point'] != args.point or (args.encryption_key_ref, args.secrets_ref) != (
                    point['encryptionKeyRef'], point['secretsRef']):
                raise ValueError('restore manifest, point or secret references differ')
            gate = args.state_dir / 'recovery.json'
            atomic_json(gate, {'project': args.project_name, 'point': args.point, 'outcome': 'pending'})
            result, coverage = restore_point(project, working, archive, point, original, installation, temp)
            receipt = {'project': args.project_name, 'point': args.point, 'result': result,
                       'manifestSha256': project.manifest_digest, 'outcome': 'verified', 'ingress': 'closed',
                       'workingBucket': working.name, 'deletionCoverage': coverage,
                       'endpointSha256': digest(project.settings['S3_ENDPOINT'].encode()),
                       'encryptionKeySha256': key_fingerprint(project.settings)}
            atomic_json(gate, receipt)
            print(json.dumps(receipt))
        else:
            gate = args.state_dir / 'recovery.json'
            receipt = json.loads(gate.read_text(encoding='utf-8'))
            if (receipt['project'], receipt['point'], receipt['manifestSha256'], receipt['outcome'],
                    receipt['workingBucket']) != (
                    args.project_name, args.point, project.manifest_digest, 'verified', working.name):
                raise ValueError('activation requires a matching verified recovery receipt')
            if (receipt['endpointSha256'], receipt['encryptionKeySha256']) != (
                    digest(project.settings['S3_ENDPOINT'].encode()), key_fingerprint(project.settings)):
                raise ValueError('restore configuration changed after verification')
            records = journal_records(installation, archive.journal(installation))
            if journal_checkpoint(installation, records) != receipt['deletionCoverage']:
                raise ValueError('deletion journal advanced after restore; keep ingress closed')
            project.quiesced()
            working.assert_working()
            for services in (('worker',), ('api', 'web')):
                project.compose('up', '-d', '--no-deps', '--wait', '--wait-timeout', '180',
                                '--pull', 'never', *services, mutation='recovery-start-writers')
            receipt['outcome'] = 'activated'
            atomic_json(gate, receipt)
            print(json.dumps(receipt))


if __name__ == '__main__':
    from botocore.exceptions import BotoCoreError, ClientError

    try:
        main()
    except (BotoCoreError, ClientError, KeyError, ValueError, RuntimeError, OSError) as error:
        print(str(error) if type(error) in (ValueError, RuntimeError) else type(error).__name__, file=sys.stderr)
        sys.exit(1)
